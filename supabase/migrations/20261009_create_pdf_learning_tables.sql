-- PDF Learning milestone: private, user-owned subjects and PDF documents.
-- Apply with the Supabase CLI or SQL editor after reviewing the shared project.

create table if not exists public.pdf_subjects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pdf_subjects_id_user_id_key unique (id, user_id)
);

create unique index if not exists pdf_subjects_user_name_unique
  on public.pdf_subjects (user_id, lower(trim(name)));
create index if not exists pdf_subjects_user_created_idx
  on public.pdf_subjects (user_id, created_at desc);

create table if not exists public.pdf_documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  subject_id uuid not null,
  filename text not null check (char_length(trim(filename)) between 1 and 255),
  storage_path text not null unique,
  file_size bigint not null check (file_size > 0 and file_size <= 26214400),
  content_type text not null default 'application/pdf' check (content_type = 'application/pdf'),
  processing_status text not null default 'uploading'
    check (processing_status in ('uploading', 'uploaded', 'processing', 'ready', 'failed')),
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pdf_documents_id_user_id_key unique (id, user_id),
  constraint pdf_documents_subject_owner_fkey
    foreign key (subject_id, user_id) references public.pdf_subjects(id, user_id) on delete cascade
);

create index if not exists pdf_documents_user_subject_created_idx
  on public.pdf_documents (user_id, subject_id, created_at desc);

-- Keep timestamps current without changing unrelated tables or shared triggers.
create or replace function public.set_pdf_learning_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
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

alter table public.pdf_subjects enable row level security;
alter table public.pdf_documents enable row level security;

drop policy if exists "Users manage own PDF subjects" on public.pdf_subjects;
create policy "Users manage own PDF subjects"
  on public.pdf_subjects for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "Users manage own PDF documents" on public.pdf_documents;
create policy "Users manage own PDF documents"
  on public.pdf_documents for all to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.pdf_subjects s
      where s.id = subject_id and s.user_id = (select auth.uid())
    )
  );

-- Create a private bucket. File access also requires a matching owned document row,
-- which prevents users from inventing another user's storage paths.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('pdf-learning', 'pdf-learning', false, 26214400, array['application/pdf'])
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Users read own PDF objects" on storage.objects;
create policy "Users read own PDF objects"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'pdf-learning'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and exists (
      select 1 from public.pdf_documents d
      where d.storage_path = name and d.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users upload own PDF objects" on storage.objects;
create policy "Users upload own PDF objects"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'pdf-learning'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and exists (
      select 1 from public.pdf_documents d
      where d.storage_path = name and d.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users delete own PDF objects" on storage.objects;
create policy "Users delete own PDF objects"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'pdf-learning'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and exists (
      select 1 from public.pdf_documents d
      where d.storage_path = name and d.user_id = (select auth.uid())
    )
  );
