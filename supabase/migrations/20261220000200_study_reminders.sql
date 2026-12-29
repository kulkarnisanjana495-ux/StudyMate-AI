begin;
create table public.study_reminder_preferences (
  user_id uuid not null default auth.uid(),
  timetable_id uuid not null,
  settings jsonb not null,
  primary key(user_id,timetable_id),
  foreign key(timetable_id,user_id) references public.exam_timetable_documents(id,user_id) on delete cascade,
  check (settings ?& array['enabled','timezone','morning','evening'] and jsonb_typeof(settings->'enabled')='boolean'
    and (settings->>'morning') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    and (settings->>'evening') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    and settings->>'morning' < settings->>'evening' and pg_column_size(settings)<4096)
);
create table public.study_push_devices (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id uuid not null, endpoint text not null unique, keys jsonb not null,
  active boolean not null default true, primary key(user_id,id),
  check (length(endpoint)<=2048 and endpoint like 'https://%' and keys ?& array['auth','p256dh'] and pg_column_size(keys)<2048)
);
create table public.study_reminder_history (
  user_id uuid not null, timetable_id uuid not null, device_id uuid not null,
  event_key text not null, state text not null default 'claimed',
  claimed_at timestamptz not null default now(), attempts integer not null default 1,
  primary key(user_id,timetable_id,device_id,event_key),
  check (state in ('claimed','accepted','retry','expired','failed'))
);
alter table public.study_reminder_preferences enable row level security;
alter table public.study_push_devices enable row level security;
alter table public.study_reminder_history enable row level security;
revoke all on public.study_reminder_preferences,public.study_push_devices,public.study_reminder_history from anon,authenticated;
grant select,insert,update on public.study_reminder_preferences,public.study_push_devices to authenticated;
grant select on public.study_reminder_history to authenticated;
grant select,insert,update on public.study_reminder_preferences,public.study_push_devices,public.study_reminder_history to service_role;
create policy own_reminders on public.study_reminder_preferences for all to authenticated
 using(user_id=auth.uid()) with check(user_id=auth.uid());
create policy own_devices on public.study_push_devices for all to authenticated
 using(user_id=auth.uid()) with check(user_id=auth.uid());
create policy own_delivery_history on public.study_reminder_history for select to authenticated using(user_id=auth.uid());

-- Filter by local delivery windows before loading each student's latest saved snapshot.
create function public.due_study_devices() returns table(
  user_id uuid,timetable_id uuid,device_id uuid,endpoint text,keys jsonb,settings jsonb,exams jsonb
) language sql stable security invoker set search_path='' as $$
  select p.user_id,p.timetable_id,d.id,d.endpoint,d.keys,p.settings,
    (select jsonb_agg(jsonb_build_object('id',e.id,'date',e.exam_date,'subject',e.subject,
       'difficulty',e.difficulty,'preparationLevel',e.preparation_level,'tasks',e.study_plan) order by e.exam_date,e.id)
     from public.exam_timetable_exams e where e.user_id=p.user_id and e.timetable_id=p.timetable_id)
  from public.study_reminder_preferences p
  join public.study_push_devices d on d.user_id=p.user_id and d.active
  join public.exam_timetable_documents doc on doc.id=p.timetable_id and doc.user_id=p.user_id
  join pg_catalog.pg_timezone_names z on z.name=p.settings->>'timezone'
  where doc.confirmation_status='confirmed' and doc.deletion_requested_at is null and doc.storage_delete_completed_at is null
    and p.settings->>'enabled'='true'
    and exists(select 1 from (values (p.settings->>'morning'),(p.settings->>'evening')) slots(slot)
      where (now() at time zone z.name)::time-slot::time >= interval '0'
        and (now() at time zone z.name)::time-slot::time < interval '15 minutes')
  order by p.user_id,p.timetable_id,d.id
$$;

create function public.claim_study_event(u uuid,t uuid,d uuid,k text,device_endpoint text)
returns boolean language sql security invoker set search_path='' as $$
 with claimed as (
  insert into public.study_reminder_history as h(user_id,timetable_id,device_id,event_key)
  select u,t,d,k where exists(
    select 1 from public.study_push_devices dev join public.study_reminder_preferences pref on pref.user_id=dev.user_id
    where dev.user_id=u and dev.id=d and dev.active and dev.endpoint=device_endpoint
      and pref.timetable_id=t and pref.settings->>'enabled'='true')
  on conflict(user_id,timetable_id,device_id,event_key) do update
    set state='claimed', claimed_at=now(), attempts=h.attempts+1
    where h.attempts<3 and (h.state='retry' or (h.state='claimed' and h.claimed_at<now()-interval '3 minutes'))
  returning 1
 ) select exists(select 1 from claimed)
$$;
revoke execute on function public.due_study_devices(),public.claim_study_event(uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.due_study_devices(),public.claim_study_event(uuid,uuid,uuid,text,text) to service_role;
commit;
