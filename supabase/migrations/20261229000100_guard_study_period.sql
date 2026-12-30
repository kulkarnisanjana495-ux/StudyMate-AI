-- Selective migration only. Install with the updated client that sends Prefer: timezone.
begin;
create or replace function public.guard_study_period()
returns trigger language plpgsql security invoker set search_path='' as $$
declare
  zone_name text;
  first_day date;
  local_day date;
  uploaded timestamptz;
  prefs boolean := tg_table_name='study_reminder_preferences';
  headers jsonb := coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb;
begin
  if prefs then
    if not coalesce((new.settings->>'enabled')::boolean,false) then return new; end if;
    zone_name := new.settings->>'timezone';
  else
    zone_name := substring(headers->>'prefer' from '(?:^|,)[[:space:]]*timezone=([^, ]+)');
  end if;
  if tg_table_name='exam_timetable_exams' then
    if new.study_plan is null or new.study_plan='[]'::jsonb then return new; end if;
    if tg_op='UPDATE' and old.study_plan is not distinct from new.study_plan then return new; end if;
  elsif tg_table_name='exam_study_tasks' then
    if not new.is_scheduled or new.completion_status<>'pending' then return new; end if;
  elsif tg_table_name='exam_study_plans' then
    if tg_op='UPDATE' and new.generated_at is not distinct from old.generated_at then return new; end if;
  end if;

  if zone_name is null or not exists(select 1 from pg_catalog.pg_timezone_names where name=zone_name) then
    raise exception 'A valid planner timezone is required';
  end if;
  local_day := (statement_timestamp() at time zone zone_name)::date;
  select min(e.exam_date),max(d.uploaded_at) into first_day,uploaded
    from public.exam_timetable_exams e
    join public.exam_timetable_documents d on d.id=e.timetable_id and d.user_id=e.user_id
    where e.timetable_id=new.timetable_id and e.user_id=new.user_id;
  if first_day is null or uploaded is null or (uploaded at time zone zone_name)::date>=first_day then
    raise exception 'No valid preparation period for this timetable';
  end if;
  if prefs then
    -- An existing opt-in can change timing during exams. New opt-ins must precede them.
    if tg_op='UPDATE' and old.settings->>'enabled'='true' and old.timetable_id=new.timetable_id
      and old.user_id=new.user_id then return new; end if;
  end if;
  if local_day>=first_day then
    raise exception 'Study planning is closed from the first examination date';
  end if;
  if tg_table_name='exam_study_tasks' then
    if new.scheduled_date<local_day or new.scheduled_date>=first_day then
      raise exception 'Assignment outside the preparation window';
    end if;
  elsif tg_table_name='exam_timetable_exams' then
    if exists(select 1 from jsonb_array_elements(new.study_plan) task
      where task->>'status'='pending' and coalesce((task->>'scheduled')::boolean,true)
        and ((task->>'date')::date>=first_day or task->>'date' is null
          or ((task->>'date')::date<local_day and not exists (
            select 1 from jsonb_array_elements(old.study_plan) prior where prior=task)))) then
      raise exception 'Assignment outside the preparation window';
    end if;
  end if;
  return new;
end;
$$;

-- AFTER triggers see the complete statement and the final INSERT/UPDATE outcome of upserts.
create trigger study_period_json after insert or update of study_plan on public.exam_timetable_exams
  for each row execute function public.guard_study_period();
create trigger study_period_plans after insert or update of generated_at on public.exam_study_plans
  for each row execute function public.guard_study_period();
create trigger study_period_tasks after insert or update on public.exam_study_tasks
  for each row execute function public.guard_study_period();
create trigger study_period_preferences after insert or update on public.study_reminder_preferences
  for each row execute function public.guard_study_period();
commit;
