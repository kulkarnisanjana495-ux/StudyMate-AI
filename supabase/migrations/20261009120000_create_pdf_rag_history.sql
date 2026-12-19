-- Page-aware extracted text, scoped retrieval, and durable subject question history.
-- Uses PostgreSQL full-text search; no vector extension is required.

alter table public.pdf_documents
  add column if not exists processing_started_at timestamptz;

-- Ensure the already-created PDF tables retain accurate update timestamps even
-- when the earlier migration was applied before its timestamp triggers existed.
create or replace function public.set_pdf_learning_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = pg_catalog.now();
  return new;
end;
$$;

drop trigger if exists pdf_subjects_set_updated_at on public.pdf_subjects;
create trigger pdf_subjects_set_updated_at
  before update on public.pdf_subjects
  for each row execute function public.set_pdf_learning_updated_at();

drop trigger if exists pdf_documents_set_updated_at on public.pdf_documents;
create trigger pdf_documents_set_updated_at
  before update on public.pdf_documents
  for each row execute function public.set_pdf_learning_updated_at();

create table if not exists public.pdf_document_chunks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  document_id uuid not null,
  page_number integer not null check (page_number > 0),
  chunk_index integer not null check (chunk_index >= 0),
  content text not null check (char_length(trim(content)) > 0),
  search_vector tsvector generated always as (to_tsvector('english', content)) stored,
  created_at timestamptz not null default now(),
  constraint pdf_document_chunks_document_owner_fkey
    foreign key (document_id, user_id)
    references public.pdf_documents(id, user_id) on delete cascade,
  constraint pdf_document_chunks_position_key unique (document_id, page_number, chunk_index)
);

create index if not exists pdf_document_chunks_document_page_idx
  on public.pdf_document_chunks (user_id, document_id, page_number, chunk_index);
create index if not exists pdf_document_chunks_search_idx
  on public.pdf_document_chunks using gin (search_vector);

alter table public.pdf_document_chunks enable row level security;
drop policy if exists "Users manage own PDF chunks" on public.pdf_document_chunks;
create policy "Users manage own PDF chunks"
  on public.pdf_document_chunks for all to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.pdf_documents d
      where d.id = document_id and d.user_id = (select auth.uid())
    )
  );
revoke all on public.pdf_document_chunks from public, anon;
grant select, insert, update, delete on public.pdf_document_chunks to authenticated;

-- Atomically claim an uploaded, failed, or stale processing job for this user.
create or replace function public.claim_pdf_document_processing(
  p_document_id uuid,
  p_stale_before timestamptz
)
returns setof public.pdf_documents
language sql
security invoker
set search_path = ''
as $$
  update public.pdf_documents d
  set processing_status = 'processing',
      processing_started_at = pg_catalog.now(),
      error_message = null
  where d.id = p_document_id
    and d.user_id = (select auth.uid())
    and (
      d.processing_status in ('uploaded', 'failed')
      or (d.processing_status = 'processing' and d.processing_started_at < p_stale_before)
    )
  returning d.*;
$$;
revoke all on function public.claim_pdf_document_processing(uuid, timestamptz) from public, anon;
grant execute on function public.claim_pdf_document_processing(uuid, timestamptz) to authenticated;

-- Search never accepts a user id and cannot return rows outside auth.uid() or the requested document.
create or replace function public.search_pdf_document_chunks(
  p_document_id uuid,
  p_query text,
  p_limit integer default 8
)
returns table (page_number integer, chunk_index integer, content text, score real)
language sql
stable
security invoker
set search_path = ''
as $$
  select c.page_number,
         c.chunk_index,
         c.content,
         pg_catalog.ts_rank_cd(c.search_vector, pg_catalog.websearch_to_tsquery('english', p_query)) as score
  from public.pdf_document_chunks c
  join public.pdf_documents d on d.id = c.document_id and d.user_id = c.user_id
  where c.user_id = (select auth.uid())
    and d.user_id = (select auth.uid())
    and d.id = p_document_id
    and d.processing_status = 'ready'
    and c.search_vector @@ pg_catalog.websearch_to_tsquery('english', p_query)
  order by score desc, c.page_number, c.chunk_index
  limit case
    when p_limit is null then 8
    when p_limit < 1 then 1
    when p_limit > 12 then 12
    else p_limit
  end;
$$;
revoke all on function public.search_pdf_document_chunks(uuid, text, integer) from public, anon;
grant execute on function public.search_pdf_document_chunks(uuid, text, integer) to authenticated;

create table if not exists public.pdf_question_history (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  subject_id uuid not null,
  document_id uuid references public.pdf_documents(id) on delete set null,
  document_name text not null,
  question text not null check (char_length(trim(question)) between 1 and 2000),
  marks smallint not null check (marks in (2, 5, 10)),
  answer text,
  source_pages jsonb not null default '[]'::jsonb check (jsonb_typeof(source_pages) = 'array'),
  status text not null default 'pending'
    check (status in ('pending', 'answered', 'unsupported', 'failed')),
  error_message text,
  created_at timestamptz not null default now(),
  constraint pdf_question_history_subject_owner_fkey
    foreign key (subject_id, user_id)
    references public.pdf_subjects(id, user_id) on delete cascade
);

comment on column public.pdf_question_history.document_id is
  'Set null when its PDF is deleted; retain document_name and source_pages as archival, non-clickable history.';
comment on column public.pdf_question_history.source_pages is
  'Snapshots of actual retrieved page excerpts; display as plain text rather than links to deleted PDFs.';

create index if not exists pdf_question_history_subject_recent_idx
  on public.pdf_question_history (user_id, subject_id, created_at desc);
create index if not exists pdf_question_history_document_idx
  on public.pdf_question_history (user_id, document_id, created_at desc);

alter table public.pdf_question_history enable row level security;
drop policy if exists "Users manage own PDF question history" on public.pdf_question_history;
create policy "Users manage own PDF question history"
  on public.pdf_question_history for all to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.pdf_subjects s
      where s.id = subject_id and s.user_id = (select auth.uid())
    )
    and (
      document_id is null
      or exists (
        select 1 from public.pdf_documents d
        where d.id = document_id
          and d.user_id = (select auth.uid())
          and d.subject_id = subject_id
      )
    )
  );
revoke all on public.pdf_question_history from public, anon;
grant select, insert, update, delete on public.pdf_question_history to authenticated;
