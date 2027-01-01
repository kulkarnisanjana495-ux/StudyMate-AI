-- Keep session identifiers out of student-visible attempt and history rows.
create table public.restricted_attempt_sessions (
  mock_id uuid unique references public.quiz_mock_sessions(id) on delete cascade,
  arena_id uuid unique references public.live_quiz_attempts(id) on delete cascade,
  auth_session uuid not null references auth.sessions(id) on delete cascade,
  check (num_nonnulls(mock_id,arena_id)=1)
);
create index restricted_attempt_auth on public.restricted_attempt_sessions(auth_session);
alter table public.restricted_attempt_sessions enable row level security;
revoke all on public.restricted_attempt_sessions from public,anon,authenticated,service_role;

-- Only handlers that have verified both the bearer and its session may claim.
create function public.bind_restricted_attempt(p_kind text,p_attempt uuid,p_user uuid,p_session uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare active boolean; bound uuid;
begin
  if not exists(select from auth.sessions where id=p_session and user_id=p_user
    and (not_after is null or not_after>now())) then return false; end if;
  if p_kind='mock' then
    select session_type='mock' and status in ('ready','in_progress') into active
      from public.quiz_mock_sessions where id=p_attempt and user_id=p_user for update;
  elsif p_kind='arena' then
    select a.status='in_progress' into active from public.live_quiz_attempts a
      join public.live_quiz_participants p on p.id=a.participant_id
      where a.id=p_attempt and p.user_id=p_user for update of a;
  else return false;
  end if;
  if active is null then return false; end if;
  if not active then return true; end if;
  select auth_session into bound from public.restricted_attempt_sessions
    where (p_kind='mock' and mock_id=p_attempt) or (p_kind='arena' and arena_id=p_attempt);
  if bound=p_session then return true; end if;
  if bound is not null then
    if exists(select from auth.sessions where id=bound and (not_after is null or not_after>now())) then return false; end if;
    delete from public.restricted_attempt_sessions
where auth_session=bound
  and (
    (p_kind='mock' and mock_id=p_attempt)
    or
    (p_kind='arena' and arena_id=p_attempt)
  );
  end if;
  insert into public.restricted_attempt_sessions(mock_id,arena_id,auth_session)
    values(case when p_kind='mock' then p_attempt end,case when p_kind='arena' then p_attempt end,p_session);
  return true;
end $$;
revoke all on function public.bind_restricted_attempt(text,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.bind_restricted_attempt(text,uuid,uuid,uuid) to service_role;

-- A completed or security-closed attempt releases the device. Reopening still
-- goes through the existing approval, deadline and attempt-count checks.
create function public.release_restricted_attempt() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_table_name='live_quiz_attempts' then
    delete from public.restricted_attempt_sessions where arena_id=old.id;
  else
    delete from public.restricted_attempt_sessions where mock_id=old.id;
  end if;
  return new;
end $$;
revoke all on function public.release_restricted_attempt() from public,anon,authenticated;
create trigger release_arena_session after update of status on public.live_quiz_attempts
  for each row when (old.status='in_progress' and new.status<>'in_progress') execute function public.release_restricted_attempt();
create trigger release_mock_session after update of status on public.quiz_mock_sessions
  for each row when (old.status='in_progress' and new.status<>'in_progress') execute function public.release_restricted_attempt();

create function public.may_read_mock_attempt(p_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select from public.quiz_mock_sessions m
    where m.id=p_id and m.user_id=auth.uid() and
      (m.session_type='practice' or m.status not in ('ready','in_progress') or
       (m.status='in_progress' and exists(select from public.restricted_attempt_sessions r
         join auth.sessions s on s.id=r.auth_session
         where r.mock_id=m.id and s.user_id=m.user_id and s.id::text=auth.jwt()->>'session_id'
         and (s.not_after is null or s.not_after>now())))))
$$;
revoke all on function public.may_read_mock_attempt(uuid) from public,anon;
grant execute on function public.may_read_mock_attempt(uuid) to authenticated;
create policy restricted_mock_questions on public.quiz_mock_questions as restrictive for select to authenticated
  using (public.may_read_mock_attempt(session_id));
create policy restricted_mock_responses on public.quiz_mock_responses as restrictive for select to authenticated
  using (public.may_read_mock_attempt(session_id));
