-- Use the same session, lockout and secret proof as the admin portal.
create function public.paper_access() returns text
language sql security definer set search_path='' as $$
 select case when u.raw_app_meta_data->>'account_role'='admin' then
   (select nullif(trim(a.college_name),'') from public.admin_accounts a
    where a.user_id=u.id and public.live_quiz_admin_authorized_for_college(u.id,a.college_id)
      and exists(select from auth.sessions s where s.user_id=u.id
        and s.id::text=auth.jwt()->>'session_id'
        and (s.not_after is null or s.not_after>clock_timestamp())))
   when coalesce(u.raw_app_meta_data->>'account_role','student')='student'
     and not exists(select from public.admin_accounts a where a.user_id=u.id) then '' end
 from auth.users u where u.id=auth.uid()
$$;
revoke all on function public.paper_access() from public,anon;
grant execute on function public.paper_access() to authenticated;

-- Empty string denotes the existing student path. NULL denies access.
create policy paper_session on public.question_papers as restrictive for all to authenticated
 using ((select public.paper_access()) is not null)
 with check ((select public.paper_access()) is not null and
   ((select public.paper_access())='' or college_name=(select public.paper_access())));
create policy paper_admin_insert on public.question_papers for insert to authenticated
 with check (uploader_id=auth.uid() and (select public.paper_access())<>''
   and college_name=(select public.paper_access()));
create policy paper_object_session on storage.objects as restrictive for all to authenticated
 using (bucket_id<>'question-papers' or (select public.paper_access()) is not null)
 with check (bucket_id<>'question-papers' or (select public.paper_access()) is not null);

-- Keep private source tables inaccessible. The public lookup below runs
-- with the caller's RLS, including any future restrictions on papers.
create schema paper_private;
revoke all on schema paper_private from public,anon,authenticated;
create view paper_private.labels with (security_barrier=true) as
 select u.id,case when trim(n.label) ~ '^[[:alpha:] .''-]{1,64}$' then trim(n.label) end as display_name,
   case when u.raw_app_meta_data->>'account_role'='admin' and a.user_id is not null then 'admin'
        when coalesce(u.raw_app_meta_data->>'account_role','student')='student' then 'student' end as account_role
 from auth.users u left join public.admin_accounts a on a.user_id=u.id
 left join public.profiles p on p.id=u.id
 cross join lateral (select coalesce(a.full_name,p.name) label) n
 where exists(select from public.question_papers q where q.uploader_id=u.id);
revoke all on paper_private.labels from public,anon,authenticated;
grant select on paper_private.labels to authenticated;

-- SQL-standard bodies bind the private view at creation. Clients have
-- no schema USAGE for direct lookups. Bound inputs before joining labels.
create function public.paper_uploaders(ids uuid[])
returns table(id uuid,display_name text,account_role text)
language sql security invoker set search_path=''
begin atomic
  with visible as materialized (
    select distinct q.uploader_id from public.question_papers q
    where cardinality(ids) between 1 and 500 and q.uploader_id=any(ids)
  )
  select l.id,l.display_name,l.account_role from visible v
  join paper_private.labels l on l.id=v.uploader_id;
end;
revoke all on function public.paper_uploaders(uuid[]) from public,anon;
grant execute on function public.paper_uploaders(uuid[]) to authenticated;
