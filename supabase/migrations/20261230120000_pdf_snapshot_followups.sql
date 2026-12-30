-- A NULL document identifies a conversation-only reservation. Existing PDF edits
-- still require a matching owned document and an answered private history row.
alter table public.pdf_collaboration_jobs alter column document_id drop not null;

create function public.begin_pdf_followup(p_token text,p_version integer,p_question text)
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
      and revoked_at is null and (expires_at is null or expires_at>now()) for share;
  if not found then raise exception 'Denied'; end if;
  if link.version is distinct from p_version then raise exception 'Conflict'; end if;
  if (select count(*) from public.pdf_collaboration_jobs where actor=uid and created_at>now()-interval '1 minute')>=5
    or (select count(*) from public.pdf_collaboration_jobs where actor=uid and created_at>now()-interval '24 hours')>=50
    then raise exception 'Quota'; end if;
  h.user_id:=uid;
  p_question:=public.pdf_share_text(trim(p_question),h);
  insert into public.pdf_collaboration_jobs(actor,link_id,link_version)
    values(uid,link.id,p_version) returning id into job;
  return jsonb_build_object('id',job,'question',p_question,'messages',link.snapshot);
end $$;

-- Only the verified Edge handler can publish a generated answer. Bind the
-- reservation to the same identity, link, version and unexpired permission.
create function public.finish_pdf_followup(p_token text,p_actor uuid,p_job uuid,p_question text,p_marks int,p_answer text)
returns void language plpgsql security definer set search_path='' as $$
declare
  link public.pdf_answer_shares;
  job public.pdf_collaboration_jobs;
  h public.pdf_question_history;
  who text;
begin
  select * into job from public.pdf_collaboration_jobs where id=p_job and actor=p_actor
    and document_id is null and edit_index is null and committed_at is null
    and created_at>now()-interval '2 minutes' for update;
  if not found then raise exception 'Denied'; end if;
  select * into link from public.pdf_answer_shares where id=job.link_id
    and token_hash=sha256(convert_to(p_token,'UTF8')) and access_mode='edit'
    and revoked_at is null and (expires_at is null or expires_at>now()) for update;
  if not found then raise exception 'Denied'; end if;
  if link.version<>job.link_version then raise exception 'Conflict'; end if;
  if coalesce(length(trim(p_answer)),0) not between 1 and 60000 or p_marks is null or p_marks<1
    or coalesce(length(trim(p_question)),0) not between 1 and 2000 then raise exception 'Denied'; end if;
  h.user_id:=p_actor;
  who:=case when p_actor=link.owner_id then 'Owner' else 'Contributor '||
    substr(encode(sha256(convert_to(p_actor::text||link.id::text,'UTF8')),'hex'),1,8) end;
  update public.pdf_answer_shares set snapshot=snapshot||jsonb_build_array(jsonb_build_object(
    'question',public.pdf_share_text(p_question,h),'answer',public.pdf_share_text(p_answer,h),
    'author',who,'created',now(),'marks',p_marks,'pages','[]'::jsonb,'conversationOnly',true)),
    version=version+1 where id=link.id;
  update public.pdf_collaboration_jobs set committed_at=now() where id=p_job;
end $$;
revoke all on function public.begin_pdf_followup(text,int,text) from public,anon,authenticated;
grant execute on function public.begin_pdf_followup(text,int,text) to authenticated;
revoke all on function public.finish_pdf_followup(text,uuid,uuid,text,int,text) from public,anon,authenticated;
grant execute on function public.finish_pdf_followup(text,uuid,uuid,text,int,text) to service_role;
