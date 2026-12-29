-- Only Edge Functions can claim work or publish verified metadata.
create table public.ai_tutor_diagram_cache (
  cache_key text primary key check (cache_key ~ '^[0-9a-f]{64}$'),
  assets jsonb not null default '[]' check (jsonb_typeof(assets)='array' and jsonb_array_length(assets)<=4),
  lease_id uuid,
  lease_until timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.ai_tutor_diagram_cache enable row level security;
revoke all on public.ai_tutor_diagram_cache from public, anon, authenticated;
grant select,insert,update,delete on public.ai_tutor_diagram_cache to service_role;

-- One atomic claim across isolates. Expired owners cannot publish over a successor.
create function public.claim_tutor_diagram(p_key text,p_lease uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  insert into public.ai_tutor_diagram_cache as c(cache_key,lease_id,lease_until)
  values(p_key,p_lease,clock_timestamp()+interval '105 seconds')
  on conflict(cache_key) do update set lease_id=excluded.lease_id, lease_until=excluded.lease_until
  where c.lease_until is null or c.lease_until < clock_timestamp()
  returning c.assets;
$$;
revoke all on function public.claim_tutor_diagram(text,uuid) from public, anon, authenticated;
grant execute on function public.claim_tutor_diagram(text,uuid) to service_role;

-- The service owns this prefix. A student can sign only an object already
-- attached to their own message, even after eviction from the discovery index.
create policy "Tutor read linked shared diagrams" on storage.objects
for select to authenticated using (
  bucket_id='ai-tutor-pdfs' and name ~ '^shared-diagrams/[0-9a-f]{64}\.(png|jpg|webp)$'
  and exists (select 1 from public.ai_tutor_messages m
    where m.user_id=(select auth.uid()) and m.role='assistant'
    and m.structured_diagram->>'imagePath'=storage.objects.name)
);
