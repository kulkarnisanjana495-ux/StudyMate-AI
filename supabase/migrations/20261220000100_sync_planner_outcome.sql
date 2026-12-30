-- Apply after review. Mirror assessment changes in the same transaction as
-- the existing exam-row snapshot. RLS and caller permissions remain in force.
begin;
create or replace function public.sync_planner_outcome()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if jsonb_typeof(new.study_plan) <> 'array' or jsonb_typeof(old.study_plan) <> 'array' then return new; end if;
  update public.exam_study_tasks t
     set completion_status = item->>'status',
         completed_at = case when item->>'status'='completed' then (item->>'completedAt')::timestamptz end
    from jsonb_array_elements(new.study_plan) item
    join jsonb_array_elements(old.study_plan) prior on prior->>'id'=item->>'id'
   where t.id=item->>'id' and t.exam_id=new.id and t.user_id=new.user_id
     and t.timetable_id=new.timetable_id and t.user_id=auth.uid()
     and item->>'status' in ('completed','missed')
     and prior->>'status' is distinct from item->>'status'
     and t.completion_status <> 'completed';
  return new;
end $$;
create or replace trigger sync_planner_outcome
after update of study_plan on public.exam_timetable_exams
for each row when (old.study_plan is distinct from new.study_plan)
execute function public.sync_planner_outcome();
commit;
