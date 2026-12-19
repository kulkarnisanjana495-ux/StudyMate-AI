-- Persist each authenticated learner's completed topic practice and mock-test attempts.
begin;

create table if not exists public.aptitude_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  mode text not null check (mode in ('practice', 'mock')),
  topic_ids text[] not null check (cardinality(topic_ids) > 0),
  difficulty text not null check (difficulty in ('easy', 'medium', 'hard', 'mixed')),
  question_count integer not null check (question_count between 1 and 50),
  correct_count integer not null check (correct_count >= 0),
  incorrect_count integer not null check (incorrect_count >= 0),
  unanswered_count integer not null check (unanswered_count >= 0),
  score integer not null check (score >= 0),
  accuracy numeric(5,2) not null check (accuracy between 0 and 100),
  time_taken_seconds integer not null check (time_taken_seconds >= 0),
  questions jsonb not null check (jsonb_typeof(questions) = 'array'),
  responses jsonb not null check (jsonb_typeof(responses) = 'array'),
  created_at timestamptz not null default now(),
  constraint aptitude_attempts_counts_match check (
    correct_count + incorrect_count + unanswered_count = question_count
  )
);

create index if not exists aptitude_attempts_user_recent_idx
  on public.aptitude_attempts (user_id, created_at desc);

alter table public.aptitude_attempts enable row level security;
drop policy if exists "Users manage own aptitude attempts" on public.aptitude_attempts;
create policy "Users manage own aptitude attempts"
  on public.aptitude_attempts for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

revoke all on public.aptitude_attempts from public, anon;
grant select, insert, update on public.aptitude_attempts to authenticated;

commit;
