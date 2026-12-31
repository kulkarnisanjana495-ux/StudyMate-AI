-- Retain the original UUIDs as restricted historical data until the quiz is
-- permanently removed. They are pseudonymous, not anonymous. Never copy email
-- addresses or credentials here. Keep the quiz FK and its ON DELETE CASCADE.
do $migration$
declare
  item record;
  n integer := 0;
  definition text;
begin
  -- Match by relation/column, never by guessed constraint names.
  for item in
    select c.conrelid::regclass as rel, c.conname, a.attname
    from pg_constraint c join pg_attribute a
      on a.attrelid=c.conrelid and c.conkey=array[a.attnum]
    where c.contype='f' and (
      (c.conrelid='public.live_quiz_security_audit_logs'::regclass and
       a.attname in ('student_id','actor_id','attempt_id','participant_id','incident_id','college_id'))
      or (c.conrelid='public.live_quiz_result_history'::regclass and
       a.attname in ('result_id','participant_id','attempt_id')))
  loop
    execute format('alter table %s drop constraint %I', item.rel, item.conname);
    n := n+1;
  end loop;
  if n<>9 or (select count(*) from pg_constraint where contype='f'
    and conrelid in ('public.live_quiz_security_audit_logs'::regclass,'public.live_quiz_result_history'::regclass)
    and confrelid='public.live_quizzes'::regclass and confdeltype='c')<>2 then
    raise exception 'Unexpected history schema. Review before release.';
  end if;

  -- Keep the deployed service-only deletion routine and its other guards.
  -- Only parent deletion should remove history, never a session flag.
  definition := pg_get_functiondef('public.permanently_delete_live_quiz(uuid)'::regprocedure);
  if position('''live_quiz_security_audit_logs'',' in definition)=0 or
     position('''live_quiz_result_history'',' in definition)=0 then
    raise exception 'Unexpected permanent deletion routine';
  end if;
  execute replace(replace(definition,'''live_quiz_security_audit_logs'',',''),'''live_quiz_result_history'',','');

  -- The participant/attempt cascades remove this student's incidents. Check
  -- their remaining user reference only after those cascades have completed.
  for item in select c.conname from pg_constraint c join pg_attribute a
    on a.attrelid=c.conrelid and c.conkey=array[a.attnum]
    where c.contype='f' and c.conrelid='public.live_quiz_fullscreen_incidents'::regclass
      and c.confrelid='auth.users'::regclass and a.attname='student_id' and c.confdeltype='a'
  loop
    execute format('alter table public.live_quiz_fullscreen_incidents alter constraint %I deferrable initially deferred', item.conname);
  end loop;

  -- Preserve other students' permissions and optional administrative references.
  -- Leave mandatory ownership (quiz creator, issued invitations, extensions)
  -- restricted until resolved by an authorized operator.
  for item in
    select c.conrelid::regclass rel,c.conname,a.attname
    from pg_constraint c join pg_attribute a on a.attrelid=c.conrelid and c.conkey=array[a.attnum]
    where c.contype='f' and c.confrelid='auth.users'::regclass and not a.attnotnull and
      ((c.conrelid='public.live_quiz_fullscreen_incidents'::regclass and a.attname='admin_id')
       or (c.conrelid='public.live_quiz_reopen_permissions'::regclass and a.attname='granted_by_admin_id')
       or (c.conrelid='public.live_quizzes'::regclass and a.attname='archived_by')
       or (c.conrelid='public.live_quiz_admin_colleges'::regclass and a.attname in ('invited_by','approved_by'))
      )
  loop
    execute format('alter table %s drop constraint %I, add constraint %I foreign key (%I) references auth.users(id) on delete set null',
      item.rel,item.conname,item.conname,item.attname);
  end loop;
end $migration$;

revoke all on function public.permanently_delete_live_quiz(uuid) from public,anon,authenticated;
grant execute on function public.permanently_delete_live_quiz(uuid) to service_role;

create or replace function public.prevent_live_quiz_security_audit_log_modification()
returns trigger language plpgsql security definer set search_path='' as $guard$
begin
  if tg_op='DELETE' and pg_trigger_depth()>1 then
    if not exists (select from public.live_quizzes where id=old.quiz_id) then
      return old;
    end if;
  end if;
  raise exception 'Security audit logs are append-only.' using errcode='42501';
end $guard$;

create or replace function public.prevent_live_quiz_result_history_modification()
returns trigger language plpgsql security definer set search_path='' as $guard$
begin
  if tg_op='DELETE' and pg_trigger_depth()>1 then
    if not exists (select from public.live_quizzes where id=old.quiz_id) then
      return old;
    end if;
  end if;
  raise exception 'Result history records are append-only.' using errcode='42501';
end $guard$;
