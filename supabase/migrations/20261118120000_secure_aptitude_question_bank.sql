-- Secure, provider-independent aptitude question bank and exam workflow.
-- Requires 20261117120000_create_aptitude_attempts.sql to be applied first.
begin;

create table if not exists public.aptitude_categories (
  id text primary key,
  name text not null,
  description text not null,
  active boolean not null default true
);

create table if not exists public.aptitude_topics (
  id text primary key,
  category_id text not null references public.aptitude_categories(id) on delete restrict,
  name text not null,
  active boolean not null default true,
  unique (category_id, name),
  unique (id, category_id)
);

create table if not exists public.aptitude_learning_resources (
  id uuid primary key default gen_random_uuid(),
  category_id text not null references public.aptitude_categories(id) on delete cascade,
  topic_id text references public.aptitude_topics(id) on delete cascade,
  website_name text not null,
  url text not null check (url ~ '^https://'),
  description text not null,
  active boolean not null default true
);

create table if not exists public.aptitude_questions (
  id uuid primary key default gen_random_uuid(),
  category_id text not null references public.aptitude_categories(id) on delete restrict,
  topic_id text not null references public.aptitude_topics(id) on delete restrict,
  difficulty text not null check (difficulty in ('easy', 'medium', 'hard')),
  question_text text not null unique,
  options jsonb not null check (jsonb_typeof(options) = 'array' and jsonb_array_length(options) = 4),
  correct_option smallint not null check (correct_option between 0 and 3),
  explanation text not null,
  hint text not null,
  question_type text not null default 'mcq' check (question_type = 'mcq'),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint aptitude_questions_topic_category_fk
    foreign key (topic_id,category_id) references public.aptitude_topics(id,category_id) on delete restrict
);

create index if not exists aptitude_questions_filter_idx
  on public.aptitude_questions (category_id, topic_id, difficulty) where active;

insert into public.aptitude_categories (id, name, description) values
  ('quantitative', 'Quantitative Aptitude', 'Build accuracy and speed with arithmetic, algebra and quantitative reasoning.'),
  ('reasoning', 'Logical Reasoning', 'Practice pattern recognition, deduction and structured problem solving.'),
  ('verbal', 'Verbal Ability', 'Improve reading, grammar, vocabulary and verbal logic.'),
  ('data-interpretation', 'Data Interpretation', 'Read tables and charts carefully, then compare values and trends.')
on conflict (id) do update set name = excluded.name, description = excluded.description;

insert into public.aptitude_topics (id, category_id, name) values
  ('number-system','quantitative','Number System'),('hcf-lcm','quantitative','HCF and LCM'),
  ('simplification','quantitative','Simplification'),('percentages','quantitative','Percentages'),
  ('profit-loss','quantitative','Profit and Loss'),('simple-interest','quantitative','Simple Interest'),
  ('compound-interest','quantitative','Compound Interest'),('ratio-proportion','quantitative','Ratio and Proportion'),
  ('partnership','quantitative','Partnership'),('average','quantitative','Average'),
  ('ages','quantitative','Problems on Ages'),('time-work','quantitative','Time and Work'),
  ('pipes-cisterns','quantitative','Pipes and Cisterns'),('speed-distance','quantitative','Time, Speed and Distance'),
  ('trains','quantitative','Trains'),('boats-streams','quantitative','Boats and Streams'),
  ('mixtures-alligation','quantitative','Mixtures and Alligations'),('permutations-combinations','quantitative','Permutations and Combinations'),
  ('probability','quantitative','Probability'),('progressions','quantitative','Progressions'),
  ('geometry-mensuration','quantitative','Geometry and Mensuration'),('algebra','quantitative','Algebra'),
  ('number-series','reasoning','Number Series'),('alphabet-series','reasoning','Alphabet Series'),
  ('coding-decoding','reasoning','Coding and Decoding'),('blood-relations','reasoning','Blood Relations'),
  ('direction-sense','reasoning','Direction Sense'),('seating-arrangements','reasoning','Seating Arrangements'),
  ('logical-puzzles','reasoning','Logical Puzzles'),('syllogisms','reasoning','Syllogisms'),
  ('analogy','reasoning','Analogies'),('classification','reasoning','Classification'),
  ('ranking-ordering','reasoning','Ranking and Ordering'),('statement-conclusions','reasoning','Statement and Conclusion'),
  ('statement-assumptions','reasoning','Statement and Assumption'),('clock','reasoning','Clocks'),
  ('calendar','reasoning','Calendars'),('data-sufficiency','reasoning','Data Sufficiency'),
  ('non-verbal-reasoning','reasoning','Non-verbal Reasoning'),
  ('reading-comprehension','verbal','Reading Comprehension'),('synonyms-antonyms','verbal','Synonyms and Antonyms'),
  ('sentence-correction','verbal','Sentence Correction'),('error-spotting','verbal','Error Detection'),
  ('fill-blanks','verbal','Fill in the Blanks'),('para-jumbles','verbal','Para Jumbles'),
  ('sentence-completion','verbal','Sentence Completion'),('vocabulary','verbal','Vocabulary'),
  ('active-passive','verbal','Active and Passive Voice'),('direct-indirect','verbal','Direct and Indirect Speech'),
  ('one-word-substitution','verbal','One-word Substitution'),('idioms-phrases','verbal','Idioms and Phrases'),
  ('subject-verb-agreement','verbal','Subject-Verb Agreement'),('tenses','verbal','Tenses'),
  ('tables','data-interpretation','Tables'),('bar-graphs','data-interpretation','Bar Graphs'),
  ('line-graphs','data-interpretation','Line Graphs'),('pie-charts','data-interpretation','Pie Charts'),
  ('mixed-graphs','data-interpretation','Mixed Graphs'),('caselets','data-interpretation','Caselet-based Data Interpretation'),
  ('data-comparison','data-interpretation','Data Comparison')
on conflict (id) do update set category_id = excluded.category_id, name = excluded.name, active = true;

insert into public.aptitude_learning_resources (category_id, website_name, url, description)
values
  ('quantitative','IndiaBIX','https://www.indiabix.com/aptitude/questions-and-answers/','Quantitative aptitude exercises, worked solutions and shortcuts.'),
  ('reasoning','IndiaBIX','https://www.indiabix.com/logical-reasoning/questions-and-answers/','Logical reasoning practice with answers and explanations.'),
  ('verbal','IndiaBIX','https://www.indiabix.com/verbal-ability/questions-and-answers/','Verbal ability exercises with answers and explanations.'),
  ('data-interpretation','IndiaBIX','https://www.indiabix.com/data-interpretation/questions-and-answers/','Data interpretation practice with worked answers.')
on conflict do nothing;

-- Seed data and authenticated workflow RPCs are added by the next migration.

alter table public.aptitude_attempts
  add column if not exists practice_mode text not null default 'practice',
  add column if not exists test_type text not null default 'custom',
  add column if not exists status text not null default 'submitted',
  add column if not exists question_ids uuid[] not null default '{}',
  add column if not exists duration_seconds integer not null default 0,
  add column if not exists expires_at timestamptz,
  add column if not exists client_request_id uuid,
  add column if not exists updated_at timestamptz not null default now();

alter table public.aptitude_attempts drop constraint if exists aptitude_attempts_question_count_check;
alter table public.aptitude_attempts add constraint aptitude_attempts_question_count_check check (question_count between 1 and 60);
alter table public.aptitude_attempts drop constraint if exists aptitude_attempts_practice_mode_check;
alter table public.aptitude_attempts add constraint aptitude_attempts_practice_mode_check check (practice_mode in ('learning','practice','timed'));
alter table public.aptitude_attempts drop constraint if exists aptitude_attempts_test_type_check;
alter table public.aptitude_attempts add constraint aptitude_attempts_test_type_check check (test_type in ('custom','general','tcs','infosys','wipro','accenture','campus'));
alter table public.aptitude_attempts drop constraint if exists aptitude_attempts_status_check;
alter table public.aptitude_attempts add constraint aptitude_attempts_status_check check (status in ('in_progress','submitted'));
create unique index if not exists aptitude_attempts_idempotency_idx
  on public.aptitude_attempts (user_id, client_request_id) where client_request_id is not null;

create table if not exists public.aptitude_user_answers (
  attempt_id uuid not null references public.aptitude_attempts(id) on delete cascade,
  question_id uuid not null references public.aptitude_questions(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete cascade,
  selected_option smallint check (selected_option between 0 and 3),
  flagged boolean not null default false,
  time_spent_seconds integer not null default 0 check (time_spent_seconds between 0 and 86400),
  updated_at timestamptz not null default now(),
  primary key (attempt_id, question_id)
);

create table if not exists public.aptitude_bookmarks (
  user_id uuid not null references auth.users(id) on delete cascade,
  question_id uuid not null references public.aptitude_questions(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, question_id)
);

create table if not exists public.aptitude_daily_challenges (
  challenge_date date primary key,
  question_id uuid not null references public.aptitude_questions(id) on delete restrict
);

create table if not exists public.aptitude_daily_attempts (
  user_id uuid not null references auth.users(id) on delete cascade,
  challenge_date date not null references public.aptitude_daily_challenges(challenge_date) on delete cascade,
  selected_option smallint check (selected_option between 0 and 3),
  is_correct boolean not null,
  attempted_at timestamptz not null default now(),
  primary key (user_id, challenge_date)
);

alter table public.aptitude_categories enable row level security;
alter table public.aptitude_topics enable row level security;
alter table public.aptitude_learning_resources enable row level security;
alter table public.aptitude_questions enable row level security;
alter table public.aptitude_attempts enable row level security;
alter table public.aptitude_user_answers enable row level security;
alter table public.aptitude_bookmarks enable row level security;
alter table public.aptitude_daily_challenges enable row level security;
alter table public.aptitude_daily_attempts enable row level security;

drop policy if exists "Users manage own aptitude attempts" on public.aptitude_attempts;
drop policy if exists "Users read own aptitude attempts" on public.aptitude_attempts;
create policy "Users read own aptitude attempts" on public.aptitude_attempts
  for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "Users read own aptitude responses" on public.aptitude_user_answers;
create policy "Users read own aptitude responses" on public.aptitude_user_answers
  for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "Users read own aptitude bookmarks" on public.aptitude_bookmarks;
create policy "Users read own aptitude bookmarks" on public.aptitude_bookmarks
  for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "Users add own aptitude bookmarks" on public.aptitude_bookmarks;
create policy "Users add own aptitude bookmarks" on public.aptitude_bookmarks
  for insert to authenticated with check (user_id = (select auth.uid()));
drop policy if exists "Users remove own aptitude bookmarks" on public.aptitude_bookmarks;
create policy "Users remove own aptitude bookmarks" on public.aptitude_bookmarks
  for delete to authenticated using (user_id = (select auth.uid()));
drop policy if exists "Authenticated read aptitude categories" on public.aptitude_categories;
create policy "Authenticated read aptitude categories" on public.aptitude_categories for select to authenticated using (active);
drop policy if exists "Authenticated read aptitude topics" on public.aptitude_topics;
create policy "Authenticated read aptitude topics" on public.aptitude_topics for select to authenticated using (active);
drop policy if exists "Authenticated read aptitude resources" on public.aptitude_learning_resources;
create policy "Authenticated read aptitude resources" on public.aptitude_learning_resources for select to authenticated using (active);

revoke all on public.aptitude_categories, public.aptitude_topics, public.aptitude_learning_resources,
  public.aptitude_questions, public.aptitude_attempts, public.aptitude_user_answers,
  public.aptitude_bookmarks, public.aptitude_daily_challenges, public.aptitude_daily_attempts
  from public, anon;
revoke insert, update, delete, truncate, references, trigger on public.aptitude_attempts from authenticated;
revoke all on public.aptitude_questions, public.aptitude_user_answers,
  public.aptitude_daily_challenges, public.aptitude_daily_attempts from authenticated;
grant select on public.aptitude_categories, public.aptitude_topics, public.aptitude_learning_resources to authenticated;
grant select on public.aptitude_attempts, public.aptitude_user_answers, public.aptitude_bookmarks to authenticated;
grant insert, delete on public.aptitude_bookmarks to authenticated;

commit;
