-- Only independent appends may cross version changes. Any replacement,
-- permission change, rotation or revocation invalidates older reservations.
-- Run in one transaction. Fail before changing the schema if a legacy
-- reservation could still publish. Failed jobs age out after three minutes.
do $gate$
begin
  lock table public.pdf_answer_shares, public.pdf_collaboration_jobs in access exclusive mode nowait;
  if exists(select from public.pdf_collaboration_jobs where committed_at is null
    and link_id is not null and created_at>clock_timestamp()-interval '3 minutes')
    then raise exception 'Wait for PDF reservations to drain before upgrading'; end if;
end $gate$;

alter table public.pdf_answer_shares add column append_floor int not null default 1;
update public.pdf_answer_shares set append_floor=version where version>1;
alter table public.pdf_collaboration_jobs add column request_hash bytea, add column submission_id uuid;
create unique index pdf_submission_once on public.pdf_collaboration_jobs(actor,link_id,submission_id)
 where submission_id is not null;
create index pdf_job_replay on public.pdf_collaboration_jobs(link_id,actor,link_version,request_hash);

create function public.pdf_append_boundary() returns trigger
language plpgsql set search_path='' as $$
begin
  new.append_floor:=old.append_floor;
  if new is not distinct from old then return new; end if;
  -- Includes permission-only writes and paths that omit the version field.
  new.version:=greatest(old.version+1,new.version);
  if (to_jsonb(new)-'snapshot'-'version') is distinct from (to_jsonb(old)-'snapshot'-'version')
     or jsonb_array_length(new.snapshot)<>jsonb_array_length(old.snapshot)+1
     or (new.snapshot - (-1)) is distinct from old.snapshot then
    new.append_floor:=new.version;
  end if;
  return new;
end $$;
create trigger pdf_append_boundary before update on public.pdf_answer_shares
for each row execute function public.pdf_append_boundary();

-- Called only inside the existing per-actor transaction lock.
create function public.pdf_job_hash(l uuid,u uuid,v int,q text,i int,submission uuid) returns bytea
language plpgsql set search_path='' as $$
declare fingerprint bytea:=sha256(convert_to(coalesce(i::text,'append')||':'||trim(q),'UTF8'));
begin
  if exists(select from public.pdf_collaboration_jobs where link_id=l and actor=u
    and ((submission is not null and submission_id=submission)
      or ((submission is null or submission_id is null) and link_version=v and request_hash=fingerprint
        and (committed_at is not null or created_at>now()-interval '3 minutes'))))
    then raise exception 'Conflict'; end if;
  return fingerprint;
end $$;
revoke all on function public.pdf_job_hash(uuid,uuid,int,text,int,uuid) from public,anon,authenticated;

create function public.pdf_contributor(u uuid,owner_uid uuid,l uuid) returns text
language sql stable set search_path='' as $$
  select (case when u=owner_uid then 'Owner' else 'Contributor' end)||' · '||
    coalesce((select trim(name) from public.profiles where id=u and
      trim(name) ~ '^[[:alpha:] .''-]{1,64}$' and trim(name)<>''),
      'Reader '||substr(encode(sha256(convert_to(u::text||l::text,'UTF8')),'hex'),1,8))
$$;
revoke all on function public.pdf_contributor(uuid,uuid,uuid) from public,anon,authenticated;


create or replace function public.begin_pdf_followup(p_token text,p_version integer,p_question text,p_submission uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  uid uuid:=auth.uid();
  link public.pdf_answer_shares;
  job uuid;
  h public.pdf_question_history;
begin
  if uid is null or p_token is null or p_token !~ '^[a-f0-9]{64}$'
    or p_question is null or length(trim(p_question)) not between 1 and 2000 then
    raise exception 'Denied';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(uid::text,0));
  select * into link from public.pdf_answer_shares
    where token_hash=sha256(convert_to(p_token,'UTF8')) and access_mode='edit'
      and revoked_at is null and (expires_at is null or expires_at>clock_timestamp()) for share;
  if not found then raise exception 'Denied'; end if;
  if link.version is distinct from p_version then raise exception 'Conflict'; end if;
  if (select count(*) from public.pdf_collaboration_jobs where actor=uid and created_at>now()-interval '1 minute')>=5
    or (select count(*) from public.pdf_collaboration_jobs where actor=uid and created_at>now()-interval '24 hours')>=50
    then raise exception 'Quota'; end if;
  h.user_id:=uid;
  p_question:=public.pdf_share_text(trim(p_question),h);
  insert into public.pdf_collaboration_jobs(actor,link_id,link_version,submission_id,request_hash)
    values(uid,link.id,p_version,p_submission,public.pdf_job_hash(link.id,uid,p_version,p_question,null,p_submission)) returning id into job;
  return jsonb_build_object('id',job,'question',p_question,'messages',link.snapshot);
end $$;

create or replace function public.finish_pdf_followup(p_token text,p_actor uuid,p_job uuid,p_question text,p_marks int,p_answer text)
returns void language plpgsql security definer set search_path='' as $$
declare
  link public.pdf_answer_shares;
  job public.pdf_collaboration_jobs;
  h public.pdf_question_history;
  who text;
begin
  select * into job from public.pdf_collaboration_jobs where id=p_job and actor=p_actor
    and document_id is null and edit_index is null and request_hash is not null and committed_at is null
    and created_at>clock_timestamp()-interval '2 minutes' for update;
  if not found then raise exception 'Denied'; end if;
  select * into link from public.pdf_answer_shares where id=job.link_id
    and token_hash=sha256(convert_to(p_token,'UTF8')) and access_mode='edit'
    and revoked_at is null and (expires_at is null or expires_at>clock_timestamp()) for update;
  if not found then raise exception 'Denied'; end if;
  if job.link_version<link.append_floor or (job.edit_index is not null and link.version<>job.link_version) then raise exception 'Conflict'; end if;
  if coalesce(length(trim(p_answer)),0) not between 1 and 60000 or p_marks is null or p_marks<1
    or coalesce(length(trim(p_question)),0) not between 1 and 2000 then raise exception 'Denied'; end if;
  h.user_id:=p_actor;
  who:=public.pdf_contributor(job.actor,link.owner_id,link.id);
  update public.pdf_answer_shares set snapshot=snapshot||jsonb_build_array(jsonb_build_object(
    'question',public.pdf_share_text(p_question,h),'answer',public.pdf_share_text(p_answer,h),
    'author',who,'created',now(),'marks',p_marks,'pages','[]'::jsonb,'conversationOnly',true)),
    version=version+1 where id=link.id and (expires_at is null or expires_at>clock_timestamp());
  if not found then raise exception 'Denied'; end if;
  update public.pdf_collaboration_jobs set committed_at=now() where id=p_job;
end $$;

create or replace function public.begin_pdf_edit(p_token text,p_version integer,p_index integer,p_question text,p_marks integer,p_submission uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare link public.pdf_answer_shares; uid uuid:=auth.uid(); job uuid; doc public.pdf_documents;
begin
 if uid is null or p_question is null or length(trim(p_question)) not between 1 and 2000 or p_marks is null or p_marks<1 then raise exception 'Denied'; end if;
 perform pg_advisory_xact_lock(hashtextextended(uid::text,0));
 select * into link from public.pdf_answer_shares where length(p_token)=64 and token_hash=sha256(convert_to(p_token,'UTF8'))
   and access_mode='edit' and revoked_at is null and (expires_at is null or expires_at>clock_timestamp()) for share;
 if not found then raise exception 'Denied'; end if;
 if link.version is distinct from p_version then raise exception 'Conflict'; end if;
 if p_index is not null and (p_index<0 or p_index>=jsonb_array_length(link.snapshot)) then raise exception 'Denied'; end if;
 if (select count(*) from public.pdf_collaboration_jobs where actor=uid and created_at>now()-interval '1 minute')>=5
 or (select count(*) from public.pdf_collaboration_jobs where actor=uid and created_at>now()-interval '24 hours')>=50
 then raise exception 'Quota'; end if;
 select * into doc from public.pdf_documents where id=public.pdf_link_document(link) and user_id=uid;
 if not found then raise exception 'Document unavailable'; end if;
 insert into public.pdf_collaboration_jobs(actor,link_id,link_version,submission_id,request_hash,edit_index,document_id)
 values(uid,link.id,p_version,p_submission,public.pdf_job_hash(link.id,uid,p_version,p_question,p_index,p_submission),p_index,doc.id) returning id into job;
 insert into public.pdf_question_history(id,user_id,subject_id,document_id,document_name,question,marks,status,collaboration_job)
 values(job,uid,doc.subject_id,doc.id,doc.filename,p_question,p_marks,'pending',true);
 return jsonb_build_object('id',job,'document',doc.id,'subject',doc.subject_id,'messages',link.snapshot);
end $$;

create or replace function public.finish_pdf_edit(p_job uuid,p_images jsonb default '{}') returns void
language plpgsql security definer set search_path='' as $$
declare job public.pdf_collaboration_jobs; link public.pdf_answer_shares; h public.pdf_question_history;
 msg jsonb; prior jsonb; who text;
begin
 if octet_length(p_images::text)>33554432 then raise exception 'Image limit'; end if;
 select * into strict job from public.pdf_collaboration_jobs where id=p_job and document_id is not null and actor=auth.uid()
   and request_hash is not null and committed_at is null and created_at>clock_timestamp()-interval '3 minutes' for update;
 select * into link from public.pdf_answer_shares where id=job.link_id and access_mode='edit' and revoked_at is null
   and (expires_at is null or expires_at>clock_timestamp()) for update;
 if not found then raise exception 'Denied'; end if;
 if job.link_version<link.append_floor or (job.edit_index is not null and link.version<>job.link_version) then raise exception 'Conflict'; end if;
 if public.pdf_link_document(link) is distinct from job.document_id then raise exception 'Document unavailable'; end if;
 select * into strict h from public.pdf_question_history where id=job.id and user_id=auth.uid()
   and collaboration_job and document_id=job.document_id and status='answered' and answer is not null;
 who:=public.pdf_contributor(job.actor,link.owner_id,link.id);
 msg:=public.pdf_shared_message(h,who,link.id,p_images);

 if job.edit_index is null then
   link.snapshot:=link.snapshot||jsonb_build_array(msg);
 else
   prior:=link.snapshot->job.edit_index;
   msg:=msg||jsonb_build_object('created',coalesce(prior->>'created',h.created_at::text),
     'author',coalesce(prior->>'author','Owner'),'editor',who,'edited',now());
   link.snapshot:=jsonb_set(link.snapshot,array[job.edit_index::text],msg,false);
 end if;
 update public.pdf_answer_shares set snapshot=link.snapshot,version=version+1 where id=link.id and (expires_at is null or expires_at>clock_timestamp());
 if not found then raise exception 'Denied'; end if;
 update public.pdf_collaboration_jobs set committed_at=now() where id=job.id;
end $$;

-- Old PostgREST calls still resolve by the exact set of argument names.
-- They cannot distinguish a retyped question from a retry across versions.
create or replace function public.begin_pdf_followup(p_token text,p_version integer,p_question text)
returns jsonb language sql security invoker set search_path='' as $$
  select public.begin_pdf_followup(p_token,p_version,p_question,null::uuid)
$$;
create or replace function public.begin_pdf_edit(p_token text,p_version integer,p_index integer,p_question text,p_marks integer)
returns jsonb language sql security invoker set search_path='' as $$
  select public.begin_pdf_edit(p_token,p_version,p_index,p_question,p_marks,null::uuid)
$$;
revoke all on function public.begin_pdf_followup(text,int,text,uuid),
  public.begin_pdf_edit(text,int,int,text,int,uuid) from public,anon,authenticated;
grant execute on function public.begin_pdf_followup(text,int,text,uuid),
  public.begin_pdf_edit(text,int,int,text,int,uuid) to authenticated;

-- Preserve client access to scoped edits. Only the Edge service may
-- publish conversation-only answers.
revoke all on function public.begin_pdf_edit(text,int,int,text,int),
  public.finish_pdf_edit(uuid,jsonb),public.begin_pdf_followup(text,int,text),
  public.finish_pdf_followup(text,uuid,uuid,text,int,text) from public,anon,authenticated;
grant execute on function public.begin_pdf_edit(text,int,int,text,int),
  public.finish_pdf_edit(uuid,jsonb),public.begin_pdf_followup(text,int,text) to authenticated;
grant execute on function public.finish_pdf_followup(text,uuid,uuid,text,int,text) to service_role;
