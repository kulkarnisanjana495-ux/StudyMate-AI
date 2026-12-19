-- Persist server-generated aptitude questions as private, attempt-owned rows.
-- Apply after 20261118130000_seed_aptitude_questions_and_workflows.sql.
begin;

alter table public.aptitude_questions
  add column if not exists generated_by uuid references auth.users(id) on delete cascade,
  add column if not exists generated_for_attempt uuid;

alter table public.aptitude_questions
  drop constraint if exists aptitude_questions_generated_metadata_check;
alter table public.aptitude_questions
  add constraint aptitude_questions_generated_metadata_check
  check ((generated_by is null) = (generated_for_attempt is null));

create index if not exists aptitude_questions_generated_owner_idx
  on public.aptitude_questions (generated_by, generated_for_attempt)
  where generated_by is not null;

create or replace function public.get_aptitude_question_candidates(
  p_request_id uuid,
  p_topic_ids text[],
  p_difficulty text,
  p_question_count integer,
  p_retry_question_ids uuid[] default null
) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_attempt public.aptitude_attempts%rowtype;
  v_questions jsonb;
begin
  if v_user is null then raise exception 'Authentication required'; end if;
  if p_request_id is null then raise exception 'A request id is required'; end if;
  if p_difficulty not in ('easy','medium','hard','mixed') then raise exception 'Invalid difficulty'; end if;
  if p_question_count not between 1 and 60 then raise exception 'Choose from 1 to 60 questions'; end if;
  if coalesce(cardinality(p_topic_ids),0)=0 or cardinality(p_topic_ids)>60 then raise exception 'Choose at least one topic'; end if;
  if exists (select 1 from unnest(p_topic_ids) x where not exists
      (select 1 from public.aptitude_topics t where t.id=x and t.active)) then raise exception 'Invalid topic selection'; end if;
  if p_retry_question_ids is not null and
      (coalesce(cardinality(p_retry_question_ids),0)<>p_question_count or
       cardinality(p_retry_question_ids)<>(select count(distinct x) from unnest(p_retry_question_ids) x)) then
    raise exception 'The retry question set does not match the requested count';
  end if;

  select * into v_attempt from public.aptitude_attempts
   where user_id=v_user and client_request_id=p_request_id;
  if found then
    if v_attempt.topic_ids<>p_topic_ids or v_attempt.difficulty<>p_difficulty or
       v_attempt.question_count<>p_question_count or
       (p_retry_question_ids is not null and v_attempt.question_ids<>p_retry_question_ids) then
      raise exception 'This request id was already used for a different aptitude selection';
    end if;
    return jsonb_build_object('attempt',public.get_aptitude_attempt(v_attempt.id),'questions','[]'::jsonb);
  end if;

  if p_retry_question_ids is not null then
    if exists (
      select 1 from unnest(p_retry_question_ids) requested(id)
      left join public.aptitude_questions q on q.id=requested.id
      where q.id is null or not (q.topic_id=any(p_topic_ids))
        or not (
          q.active or exists (
            select 1 from public.aptitude_user_answers ua
            join public.aptitude_attempts a on a.id=ua.attempt_id and a.user_id=v_user
            where ua.question_id=q.id and ua.user_id=v_user
          ) or exists (
            select 1 from public.aptitude_bookmarks b where b.question_id=q.id and b.user_id=v_user
          )
        )
    ) then raise exception 'One or more retry questions are unavailable for this account'; end if;

    select coalesce(jsonb_agg(jsonb_build_object(
      'id',q.id,'topicId',q.topic_id,'categoryId',q.category_id,'difficulty',q.difficulty,
      'question',q.question_text,'options',q.options,'hint',q.hint
    ) order by requested.ordinality),'[]'::jsonb)
      into v_questions
      from unnest(p_retry_question_ids) with ordinality requested(id,ordinality)
      join public.aptitude_questions q on q.id=requested.id;
  else
    with recent as (
      select distinct unnest(a.question_ids) question_id
      from public.aptitude_attempts a
      where a.user_id=v_user and a.status='submitted' and a.created_at>now()-interval '30 days'
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',q.id,'topicId',q.topic_id,'categoryId',q.category_id,'difficulty',q.difficulty,
      'question',q.question_text,'options',q.options,'hint',q.hint
    ) order by q.topic_id,q.difficulty,(r.question_id is not null),md5(p_request_id::text||q.id::text)),'[]'::jsonb)
      into v_questions
      from public.aptitude_questions q
      left join recent r on r.question_id=q.id
      where q.active and q.topic_id=any(p_topic_ids)
        and (p_difficulty='mixed' or q.difficulty=p_difficulty);
  end if;
  return jsonb_build_object('attempt',null,'questions',v_questions);
end;
$$;

create or replace function public.start_aptitude_attempt_with_questions(
  p_request_id uuid,
  p_mode text,
  p_practice_mode text,
  p_test_type text,
  p_topic_ids text[],
  p_difficulty text,
  p_question_count integer,
  p_duration_seconds integer,
  p_question_ids uuid[],
  p_generated_questions jsonb,
  p_retry_question_ids uuid[] default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_attempt_id uuid;
  v_generated_count integer;
begin
  if v_user is null then raise exception 'Authentication required'; end if;
  if p_request_id is null then raise exception 'A request id is required'; end if;
  if p_mode not in ('practice','mock') or p_practice_mode not in ('learning','practice','timed') then raise exception 'Invalid practice mode'; end if;
  if p_test_type not in ('custom','general','tcs','infosys','wipro','accenture','campus') then raise exception 'Invalid test type'; end if;
  if p_difficulty not in ('easy','medium','hard','mixed') then raise exception 'Invalid difficulty'; end if;
  if p_question_count not between 1 and 60 then raise exception 'Choose from 1 to 60 questions'; end if;
  if p_duration_seconds not between 0 and 10800 then raise exception 'Invalid duration'; end if;
  if coalesce(cardinality(p_topic_ids),0)=0 or cardinality(p_topic_ids)>60 then raise exception 'Choose at least one topic'; end if;
  if cardinality(p_topic_ids)<>(select count(distinct x) from unnest(p_topic_ids) x) then raise exception 'Invalid topic selection'; end if;
  if coalesce(cardinality(p_question_ids),0)<>p_question_count or
      cardinality(p_question_ids)<>(select count(distinct x) from unnest(p_question_ids) x) then
    raise exception 'The complete question set does not match the requested count';
  end if;
  if exists (select 1 from unnest(p_topic_ids) x where not exists
      (select 1 from public.aptitude_topics t where t.id=x and t.active)) then raise exception 'Invalid topic selection'; end if;

  select id into v_attempt_id from public.aptitude_attempts
   where user_id=v_user and client_request_id=p_request_id for update;
  if v_attempt_id is not null then
    if not exists (
      select 1 from public.aptitude_attempts a
      where a.id=v_attempt_id and a.mode=p_mode and a.practice_mode=p_practice_mode
        and a.test_type=p_test_type and a.topic_ids=p_topic_ids and a.difficulty=p_difficulty
        and a.question_count=p_question_count and a.duration_seconds=p_duration_seconds
        and (p_retry_question_ids is null or a.question_ids=p_retry_question_ids)
    ) then raise exception 'This request id was already used for a different aptitude selection'; end if;
    return public.get_aptitude_attempt(v_attempt_id);
  end if;

  if p_retry_question_ids is not null then
    if p_retry_question_ids<>p_question_ids or coalesce(cardinality(p_retry_question_ids),0)<>p_question_count then
      raise exception 'The retry question set does not match the requested count';
    end if;
    if jsonb_typeof(coalesce(p_generated_questions,'[]'::jsonb))<>'array' or
       jsonb_array_length(coalesce(p_generated_questions,'[]'::jsonb))<>0 then
      raise exception 'Retry attempts cannot include generated question payloads';
    end if;
    if exists (
      select 1 from unnest(p_retry_question_ids) requested(id)
      left join public.aptitude_questions q on q.id=requested.id
      where q.id is null or not (q.topic_id=any(p_topic_ids))
        or not (
          q.active or exists (
            select 1 from public.aptitude_user_answers ua
            join public.aptitude_attempts a on a.id=ua.attempt_id and a.user_id=v_user
            where ua.question_id=q.id and ua.user_id=v_user
          ) or exists (
            select 1 from public.aptitude_bookmarks b where b.question_id=q.id and b.user_id=v_user
          )
        )
    ) then raise exception 'One or more retry questions are unavailable for this account'; end if;
  else
    if jsonb_typeof(coalesce(p_generated_questions,'[]'::jsonb))<>'array' then
      raise exception 'The generated question payload is invalid';
    end if;
    v_generated_count:=jsonb_array_length(coalesce(p_generated_questions,'[]'::jsonb));
    if v_generated_count>p_question_count then
      raise exception 'The generated question payload is invalid';
    end if;
    if exists (
      select 1 from jsonb_array_elements(coalesce(p_generated_questions,'[]'::jsonb)) item
      where coalesce(item->>'id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        or coalesce(item->>'topicId','') not in (select unnest(p_topic_ids))
        or coalesce(item->>'difficulty','') not in ('easy','medium','hard')
        or (p_difficulty<>'mixed' and item->>'difficulty'<>p_difficulty)
        or jsonb_typeof(item->'options') is distinct from 'array'
        or case when jsonb_typeof(item->'options')='array' then jsonb_array_length(item->'options')<>4 else true end
        or case when jsonb_typeof(item->'options')='array' then exists (
          select 1 from jsonb_array_elements(item->'options') opt(value)
          where jsonb_typeof(value)<>'string' or btrim(value#>>'{}')=''
        ) else true end
        or case when jsonb_typeof(item->'options')='array' then (
          select count(distinct lower(value#>>'{}')) from jsonb_array_elements(item->'options') opt(value)
        )<>4 else true end
        or coalesce(item->>'correctOption','') !~ '^[0-3]$'
        or length(btrim(coalesce(item->>'question','')))<8
        or length(coalesce(item->>'question',''))>2000
        or length(btrim(coalesce(item->>'explanation','')))<30
        or length(coalesce(item->>'explanation',''))>1500
        or length(btrim(coalesce(item->>'hint','')))<5
        or length(coalesce(item->>'hint',''))>500
        or not exists (
          select 1 from public.aptitude_topics t
          where t.id=item->>'topicId' and t.category_id=item->>'categoryId' and t.active
        )
    ) then raise exception 'A generated question does not match the selected topics or question format'; end if;
    if (select count(distinct item->>'id') from jsonb_array_elements(coalesce(p_generated_questions,'[]'::jsonb)) item)<>v_generated_count then
      raise exception 'The generated question payload contains duplicate ids';
    end if;
    if exists (
      select 1 from unnest(p_question_ids) requested(id)
      where not exists (
        select 1 from public.aptitude_questions q
        where q.id=requested.id and q.active and q.topic_id=any(p_topic_ids)
          and (p_difficulty='mixed' or q.difficulty=p_difficulty)
      ) and not exists (
        select 1 from jsonb_array_elements(coalesce(p_generated_questions,'[]'::jsonb)) item
        where item->>'id'=requested.id::text
      )
    ) then raise exception 'The complete question set contains an unavailable question'; end if;
    if exists (
      select 1 from jsonb_array_elements(coalesce(p_generated_questions,'[]'::jsonb)) item
      where not ((item->>'id')::uuid=any(p_question_ids))
    ) then raise exception 'A generated question is not part of this attempt'; end if;
  end if;

  insert into public.aptitude_attempts
    (user_id,mode,topic_ids,difficulty,question_count,correct_count,incorrect_count,
     unanswered_count,score,accuracy,time_taken_seconds,questions,responses,practice_mode,
     test_type,status,question_ids,duration_seconds,expires_at,client_request_id)
  values (v_user,p_mode,p_topic_ids,p_difficulty,p_question_count,0,0,p_question_count,0,0,0,
    '[]'::jsonb,'[]'::jsonb,p_practice_mode,p_test_type,'in_progress',p_question_ids,
    p_duration_seconds,case when p_duration_seconds>0 then now()+make_interval(secs=>p_duration_seconds) end,p_request_id)
  on conflict (user_id,client_request_id) where client_request_id is not null do nothing
  returning id into v_attempt_id;
  if v_attempt_id is null then
    select id into v_attempt_id from public.aptitude_attempts
     where user_id=v_user and client_request_id=p_request_id;
    if not exists (
      select 1 from public.aptitude_attempts a
      where a.id=v_attempt_id and a.mode=p_mode and a.practice_mode=p_practice_mode
        and a.test_type=p_test_type and a.topic_ids=p_topic_ids and a.difficulty=p_difficulty
        and a.question_count=p_question_count and a.duration_seconds=p_duration_seconds
        and (p_retry_question_ids is null or a.question_ids=p_retry_question_ids)
    ) then raise exception 'This request id was already used for a different aptitude selection'; end if;
    return public.get_aptitude_attempt(v_attempt_id);
  end if;

  if p_retry_question_ids is null then
    insert into public.aptitude_questions
      (id,category_id,topic_id,difficulty,question_text,options,correct_option,explanation,hint,
       question_type,active,generated_by,generated_for_attempt)
    select (item->>'id')::uuid,item->>'categoryId',item->>'topicId',item->>'difficulty',
      item->>'question',item->'options',(item->>'correctOption')::smallint,item->>'explanation',
      item->>'hint','mcq',false,v_user,v_attempt_id
    from jsonb_array_elements(coalesce(p_generated_questions,'[]'::jsonb)) item;
  end if;

  insert into public.aptitude_user_answers(attempt_id,question_id,user_id)
  select v_attempt_id,x,v_user from unnest(p_question_ids) x;
  return public.get_aptitude_attempt(v_attempt_id);
end;
$$;

create or replace function public.list_aptitude_bookmarks()
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'topicId',q.topic_id,
    'categoryId',q.category_id,'difficulty',q.difficulty,'question',q.question_text,'options',q.options)
    order by b.created_at desc),'[]'::jsonb)
  from public.aptitude_bookmarks b
  join public.aptitude_questions q on q.id=b.question_id
  where b.user_id=auth.uid()
    and (q.active or exists (
      select 1 from public.aptitude_user_answers ua
      join public.aptitude_attempts a on a.id=ua.attempt_id and a.user_id=auth.uid()
      where ua.question_id=q.id and ua.user_id=auth.uid()
    ));
$$;

create or replace function public.set_aptitude_bookmark(p_question_id uuid,p_saved boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if not exists (
    select 1 from public.aptitude_questions q
    where q.id=p_question_id and (
      q.active or exists (
        select 1 from public.aptitude_user_answers ua
        join public.aptitude_attempts a on a.id=ua.attempt_id and a.user_id=auth.uid()
        where ua.question_id=q.id and ua.user_id=auth.uid()
      )
    )
  ) then raise exception 'Question is unavailable for this account'; end if;
  if p_saved then
    insert into public.aptitude_bookmarks(user_id,question_id)
    values(auth.uid(),p_question_id) on conflict(user_id,question_id) do nothing;
  else
    delete from public.aptitude_bookmarks where user_id=auth.uid() and question_id=p_question_id;
  end if;
  return jsonb_build_object('saved',p_saved);
end;
$$;

revoke insert,delete on public.aptitude_bookmarks from authenticated;

revoke all on function public.get_aptitude_question_candidates(uuid,text[],text,integer,uuid[]),
  public.start_aptitude_attempt_with_questions(uuid,text,text,text,text[],text,integer,integer,uuid[],jsonb,uuid[]),
  public.set_aptitude_bookmark(uuid,boolean)
  from public, anon;
grant execute on function public.get_aptitude_question_candidates(uuid,text[],text,integer,uuid[]),
  public.start_aptitude_attempt_with_questions(uuid,text,text,text,text[],text,integer,integer,uuid[],jsonb,uuid[]),
  public.set_aptitude_bookmark(uuid,boolean)
  to authenticated;

commit;
