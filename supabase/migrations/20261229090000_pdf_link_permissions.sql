-- Requires 20261228120000_pdf_conversations. Private history stays owner-only.
alter table public.pdf_answer_shares
  add column access_mode text not null default 'read' check(access_mode in ('read','edit')),
  add column version integer not null default 1,
  add column revoked_at timestamptz,
  add column expires_at timestamptz,
  add column owner_token text;
-- Existing hash-only links can be rotated, never recovered by guessing.
grant select(access_mode,version,revoked_at,expires_at,owner_token) on public.pdf_answer_shares to authenticated;

alter table public.pdf_question_history add column collaboration_job boolean not null default false;
create table public.pdf_collaboration_jobs(
 id uuid primary key default gen_random_uuid(),
 actor uuid not null references auth.users(id) on delete cascade,
 link_id uuid references public.pdf_answer_shares(id) on delete set null,
 link_version int not null,
 edit_index int,
 document_id uuid not null,
 created_at timestamptz not null default now(),
 committed_at timestamptz
);
create index pdf_collab_rate on public.pdf_collaboration_jobs(actor,created_at);
alter table public.pdf_collaboration_jobs enable row level security;
revoke all on public.pdf_collaboration_jobs from public,anon,authenticated;

-- The asset table is never exposed to clients. Only current snapshot references work.
create table public.pdf_link_assets(
 id uuid primary key default gen_random_uuid(),
 link_id uuid not null references public.pdf_answer_shares(id) on delete cascade,
 png bytea not null check(octet_length(png) between 32 and 4194304 and substring(png from 1 for 8)=decode('89504e470d0a1a0a','hex'))
);
create index pdf_link_asset_link on public.pdf_link_assets(link_id);
alter table public.pdf_link_assets enable row level security;
revoke all on public.pdf_link_assets from public,anon,authenticated;

create function public.read_pdf_figure(p_token text,p_asset uuid,p_version int)
returns text language sql stable security definer set search_path='' as $$
 select replace(encode(a.png,'base64'),chr(10),'') from public.pdf_link_assets a
 join public.pdf_answer_shares l on l.id=a.link_id
 where a.id=p_asset and length(p_token)=64 and l.token_hash=sha256(convert_to(p_token,'UTF8'))
 and l.version=p_version and l.revoked_at is null and (l.expires_at is null or l.expires_at>now())
 and (l.access_mode='read' or auth.uid() is not null)
 and exists(select 1 from jsonb_array_elements(l.snapshot) m,jsonb_array_elements(m->'pages') p where p->>'asset'=a.id::text)
$$;
revoke all on function public.read_pdf_figure(text,uuid,int) from public;
grant execute on function public.read_pdf_figure(text,uuid,int) to anon,authenticated;

create function public.store_pdf_figure(link uuid,image text) returns uuid
language plpgsql volatile set search_path='' as $$
declare ref uuid;
begin
 if image is null then return null; end if;
 insert into public.pdf_link_assets(link_id,png) values(link,decode(image,'base64')) returning id into ref;
 return ref;
end $$;
revoke all on function public.store_pdf_figure(uuid,text) from public,anon,authenticated;

-- Never return document text, private names, storage paths, author IDs or excerpts.
create function public.pdf_shared_message(h public.pdf_question_history, author text,link uuid,images jsonb)
returns jsonb language sql volatile set search_path='' as $$
 select jsonb_build_object('question',public.pdf_share_text(h.question,h),'answer',public.pdf_share_text(h.answer,h),'marks',h.marks,
   'author',author,'created',h.created_at,'pages',coalesce((
    select jsonb_agg(jsonb_build_object('page',(s->>'page')::integer,
      'figure',jsonb_typeof(s->'diagram')='object',
      'caption',public.pdf_share_text(left(s#>>'{diagram,caption}',300),h),
      'asset',case when s#>>'{diagram,box}' is not null then public.store_pdf_figure(link,images->>(h.id::text||':'||(s->>'page'))) end,
      'box',case when s#>>'{diagram,box}' ~ '^[0-9]{1,4}(,[0-9]{1,4}){3}$' then s#>>'{diagram,box}' end,
      'label',case when s#>>'{diagram,figure}' ~ '^[0-9A-Za-z.() -]{1,30}$' then s#>>'{diagram,figure}' end,
      'printed',case when s->>'printedPage' ~ '^[0-9ivxlcdmIVXLCDM]{1,10}$' then s->>'printedPage' end))
    from jsonb_array_elements(h.source_pages) s where s->>'page' ~ '^[0-9]{1,8}$'
   ),'[]'::jsonb))
$$;
revoke all on function public.pdf_shared_message(public.pdf_question_history,text,uuid,jsonb) from public,anon,authenticated;

create function public.create_pdf_link(p_turn uuid,p_whole boolean,p_mode text,p_days integer default null,p_images jsonb default '{}')
returns text language plpgsql security definer set search_path='' as $$
declare link_id uuid; tok text; messages jsonb; root public.pdf_question_history;
begin
 if octet_length(p_images::text)>33554432 then raise exception 'Image limit'; end if;
 if auth.uid() is null or p_mode not in ('read','edit') or p_days not between 1 and 365 then raise exception 'Invalid request'; end if;
 select * into strict root from public.pdf_question_history where id=p_turn and user_id=auth.uid() and status='answered' and not collaboration_job;
 tok:=public.share_pdf_turn(p_turn,p_whole);
 select id into strict link_id from public.pdf_answer_shares where owner_id=auth.uid() and token_hash=sha256(convert_to(tok,'UTF8'));
 with recursive chain as (
   select h as item,0 as depth from public.pdf_question_history h where h.id=root.id
   union all
   select h,c.depth+1 from chain c join public.pdf_question_history h on h.id=(c.item).parent_id
    where p_whole and h.user_id=auth.uid() and h.conversation_id=root.conversation_id
    and h.document_id is not distinct from root.document_id and h.status='answered' and not h.collaboration_job
 )
 select jsonb_agg(public.pdf_shared_message(item,'Owner',link_id,p_images) order by depth desc) into messages from chain;

 update public.pdf_answer_shares set snapshot=messages,access_mode=p_mode,owner_token=tok,
   expires_at=now()+make_interval(days=>p_days)
   where owner_id=auth.uid() and token_hash=sha256(convert_to(tok,'UTF8'));
 return tok;
end $$;

create function public.manage_pdf_link(p_id uuid,p_action text)
returns void language plpgsql security definer set search_path='' as $$
declare tok text:=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
begin
 if auth.uid() is null or p_action is null or p_action not in ('read','edit','revoke','revoke_all','rotate') then raise exception 'Invalid action'; end if;
 update public.pdf_answer_shares set
   version=version+1,
   access_mode=case when p_action in ('read','edit') then p_action else access_mode end,
   revoked_at=case when p_action in ('revoke','revoke_all') then now() end,
   owner_token=case when p_action='rotate' then tok when p_action like 'revoke%' then null else owner_token end,
   token_hash=case when p_action='rotate' then sha256(convert_to(tok,'UTF8')) else token_hash end
 where owner_id=auth.uid() and revoked_at is null
   and case when p_action='revoke_all' then conversation_id=p_id else id=p_id end;
 if not found then raise exception 'No active link'; end if;
end $$;

-- Close the previous anonymous read path on downgrade, revocation and expiry.
create or replace function public.read_pdf_share(p_token text) returns jsonb
language sql stable security definer set search_path='' as $$
 select snapshot from public.pdf_answer_shares where length(p_token)=64 and token_hash=sha256(convert_to(p_token,'UTF8'))
   and revoked_at is null and (expires_at is null or expires_at>now())
   and (access_mode='read' or auth.uid() is not null)
$$;

-- Authorize only a document already owned by this caller. An identical page/chunk
-- index and file size permit their own copy. Never delegate owner storage access.
create function public.pdf_link_document(link public.pdf_answer_shares) returns uuid
language sql stable security definer set search_path='' as $$
 select d.id from public.pdf_question_history h
 join public.pdf_documents original on original.id=h.document_id and original.user_id=link.owner_id
 join public.pdf_documents d on d.user_id=auth.uid() and d.processing_status='ready' and d.file_size=original.file_size
 where h.id=link.turn_id and h.user_id=link.owner_id and original.processing_status='ready'
 and (d.id=original.id or (
   exists(select 1 from public.pdf_document_chunks where document_id=original.id)
   and not exists(
     (select page_number,chunk_index,content from public.pdf_document_chunks where document_id=original.id
      except select page_number,chunk_index,content from public.pdf_document_chunks where document_id=d.id)
     union all
     (select page_number,chunk_index,content from public.pdf_document_chunks where document_id=d.id
      except select page_number,chunk_index,content from public.pdf_document_chunks where document_id=original.id)
   )
 )) order by (d.id=original.id) desc,d.id limit 1
$$;
revoke all on function public.pdf_link_document(public.pdf_answer_shares) from public,anon,authenticated;

create function public.open_pdf_link(p_token text,p_version int default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare link public.pdf_answer_shares; own_doc uuid;
begin
 select * into link from public.pdf_answer_shares where length(p_token)=64 and token_hash=sha256(convert_to(p_token,'UTF8'))
   and revoked_at is null and (expires_at is null or expires_at>now());
 if not found then return null; end if;
 if link.access_mode='edit' and auth.uid() is null then return '{"login":true}'::jsonb; end if;
 if link.version=p_version then return jsonb_build_object('unchanged',true); end if;
 if auth.uid() is not null then own_doc:=public.pdf_link_document(link); end if;
 return jsonb_build_object('mode',link.access_mode,'whole',link.whole_chat,'version',link.version,
    'messages',link.snapshot,'document',own_doc);
end $$;

create function public.begin_pdf_edit(p_token text,p_version integer,p_index integer,p_question text,p_marks integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare link public.pdf_answer_shares; uid uuid:=auth.uid(); job uuid; doc public.pdf_documents;
begin
 if uid is null or p_question is null or length(trim(p_question)) not between 1 and 2000 or p_marks is null or p_marks<1 then raise exception 'Denied'; end if;
 perform pg_advisory_xact_lock(hashtextextended(uid::text,0));
 select * into link from public.pdf_answer_shares where length(p_token)=64 and token_hash=sha256(convert_to(p_token,'UTF8'))
   and access_mode='edit' and revoked_at is null and (expires_at is null or expires_at>now()) for share;
 if not found then raise exception 'Denied'; end if;
 if link.version is distinct from p_version then raise exception 'Conflict'; end if;
 if p_index is not null and (p_index<0 or p_index>=jsonb_array_length(link.snapshot)) then raise exception 'Denied'; end if;
 if (select count(*) from public.pdf_collaboration_jobs where actor=uid and created_at>now()-interval '1 minute')>=5
 or (select count(*) from public.pdf_collaboration_jobs where actor=uid and created_at>now()-interval '24 hours')>=50
 then raise exception 'Quota'; end if;
 select * into doc from public.pdf_documents where id=public.pdf_link_document(link) and user_id=uid;
 if not found then raise exception 'Document unavailable'; end if;
 insert into public.pdf_collaboration_jobs(actor,link_id,link_version,edit_index,document_id)
 values(uid,link.id,p_version,p_index,doc.id) returning id into job;
 insert into public.pdf_question_history(id,user_id,subject_id,document_id,document_name,question,marks,status,collaboration_job)
 values(job,uid,doc.subject_id,doc.id,doc.filename,p_question,p_marks,'pending',true);
 return jsonb_build_object('id',job,'document',doc.id,'subject',doc.subject_id,'messages',link.snapshot);
end $$;

create function public.finish_pdf_edit(p_job uuid,p_images jsonb default '{}') returns void
language plpgsql security definer set search_path='' as $$
declare job public.pdf_collaboration_jobs; link public.pdf_answer_shares; h public.pdf_question_history;
 msg jsonb; prior jsonb; who text;
begin
 if octet_length(p_images::text)>33554432 then raise exception 'Image limit'; end if;
 select * into strict job from public.pdf_collaboration_jobs where id=p_job and actor=auth.uid()
   and committed_at is null and created_at>now()-interval '3 minutes' for update;
 select * into link from public.pdf_answer_shares where id=job.link_id and access_mode='edit' and revoked_at is null
   and (expires_at is null or expires_at>now()) for update;
 if not found then raise exception 'Denied'; end if;
 if link.version<>job.link_version then raise exception 'Conflict'; end if;
 if public.pdf_link_document(link) is distinct from job.document_id then raise exception 'Document unavailable'; end if;
 select * into strict h from public.pdf_question_history where id=job.id and user_id=auth.uid()
   and collaboration_job and document_id=job.document_id and status='answered' and answer is not null;
 who:=case when job.actor=link.owner_id then 'Owner' else 'Contributor '||substr(encode(sha256(convert_to(job.actor::text||link.id::text,'UTF8')),'hex'),1,8) end;
 msg:=public.pdf_shared_message(h,who,link.id,p_images);

 if job.edit_index is null then
   link.snapshot:=link.snapshot||jsonb_build_array(msg);
 else
   prior:=link.snapshot->job.edit_index;
   msg:=msg||jsonb_build_object('created',coalesce(prior->>'created',h.created_at::text),
     'author',coalesce(prior->>'author','Owner'),'editor',who,'edited',now());
   link.snapshot:=jsonb_set(link.snapshot,array[job.edit_index::text],msg,false);
 end if;
 update public.pdf_answer_shares set snapshot=link.snapshot,version=version+1 where id=link.id;
 update public.pdf_collaboration_jobs set committed_at=now() where id=job.id;
end $$;

revoke all on function public.create_pdf_link(uuid,boolean,text,int,jsonb),public.manage_pdf_link(uuid,text),
 public.open_pdf_link(text,int),public.begin_pdf_edit(text,int,int,text,int),public.finish_pdf_edit(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.create_pdf_link(uuid,boolean,text,int,jsonb),public.manage_pdf_link(uuid,text),
 public.begin_pdf_edit(text,int,int,text,int),public.finish_pdf_edit(uuid,jsonb) to authenticated;
grant execute on function public.open_pdf_link(text,int) to anon,authenticated;
