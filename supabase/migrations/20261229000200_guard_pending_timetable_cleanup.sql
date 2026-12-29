-- Install separately. The existing confirmation and deletion RPCs already lock
-- the document. Serialize related writes with the pending deletion transition.
begin;
create or replace function public.guard_pending_timetable_cleanup()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if new.timetable_id is null then return new; end if;
  if tg_table_name='study_reminder_preferences' then
    if not coalesce((new.settings->>'enabled')::boolean,false) then return new; end if;
  end if;
  perform 1 from public.exam_timetable_documents d
    where d.id=new.timetable_id and d.user_id=new.user_id
      and d.deletion_requested_at is null and d.storage_delete_completed_at is null
    for share;
  if not found then
    raise exception 'Timetable is unavailable or pending deletion' using errcode='55000';
  end if;
  return new;
end;
$$;
do $$
declare target text;
begin
  foreach target in array array['exam_timetable_exams','exam_study_plans','exam_study_tasks','study_reminder_preferences']
  loop
    execute format('drop trigger if exists guard_pending_cleanup on public.%I',target);
    execute format('create trigger guard_pending_cleanup before insert or update on public.%I
      for each row execute function public.guard_pending_timetable_cleanup()',target);
  end loop;
end;
$$;
commit;
