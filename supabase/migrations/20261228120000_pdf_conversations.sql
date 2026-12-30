-- Preserve existing owner RLS and every archived turn. A row stores one question/answer pair.
alter table public.pdf_question_history
  add column if not exists conversation_id uuid,
  add column if not exists parent_id uuid,
  add column if not exists revision_of uuid,
  add column if not exists marks_allocation jsonb;
update public.pdf_question_history set conversation_id=id where conversation_id is null;
alter table public.pdf_question_history alter column conversation_id set not null;
create index if not exists pdf_history_threads on public.pdf_question_history(user_id,subject_id,conversation_id,created_at desc);

create or replace function public.pdf_turn_scope() returns trigger
language plpgsql security invoker set search_path='' as $$
declare prev public.pdf_question_history;
begin
  -- Null remains valid for legacy writers. New answers carry the validated allocation.
  if new.status='answered' and new.marks_allocation is not null then
    if jsonb_typeof(new.marks_allocation)<>'array' or
       exists(select 1 from jsonb_array_elements(new.marks_allocation) x
         where jsonb_typeof(x->'point') is distinct from 'string' or btrim(x->>'point')=''
           or jsonb_typeof(x->'marks') is distinct from 'number' or (x->>'marks') !~ '^[1-9][0-9]*$') or
       (select sum((x->>'marks')::numeric) from jsonb_array_elements(new.marks_allocation) x) is distinct from new.marks::numeric then
      raise exception 'Invalid exam marks allocation';
    end if;
  end if;
  if tg_op='UPDATE' then
    if new.document_id is not null and old.document_id is distinct from new.document_id then
      raise exception 'Immutable document scope';
    end if;
    if (old.user_id,old.subject_id,old.conversation_id,old.parent_id,old.revision_of,old.id)
      is distinct from (new.user_id,new.subject_id,new.conversation_id,new.parent_id,new.revision_of,new.id)
      then raise exception 'Immutable turn scope'; end if;
    return new;
  end if;
  if new.parent_id is null and new.revision_of is null then
    new.conversation_id:=new.id;
  else
    select * into strict prev from public.pdf_question_history
     where id=coalesce(new.revision_of,new.parent_id) and user_id=new.user_id
     and subject_id=new.subject_id and document_id=new.document_id and status='answered';
    new.conversation_id:=prev.conversation_id;
    if new.revision_of is not null then new.parent_id:=prev.parent_id; end if;
  end if;
  return new;
end $$;
create trigger pdf_history_turn_scope before insert or update on public.pdf_question_history
for each row execute function public.pdf_turn_scope();

create table public.pdf_answer_shares(
 id uuid primary key default gen_random_uuid(),
 owner_id uuid not null references auth.users(id) on delete cascade,
 conversation_id uuid not null,
 turn_id uuid not null references public.pdf_question_history(id) on delete cascade,
 whole_chat boolean not null,
 token_hash bytea unique not null,
 snapshot jsonb not null,
 created_at timestamptz not null default now()
);
alter table public.pdf_answer_shares enable row level security;
revoke all on public.pdf_answer_shares from public,anon,authenticated;
grant select(id,conversation_id,turn_id,whole_chat,created_at),delete on public.pdf_answer_shares to authenticated;
create policy pdf_links_owner on public.pdf_answer_shares for all to authenticated
using(owner_id=auth.uid()) with check(owner_id=auth.uid());

-- Scrub individual public text fields. Preserve ordinary URLs and example UUIDs.
create function public.pdf_share_text(t text,h public.pdf_question_history)
returns text language plpgsql stable set search_path='' as $$
declare private_id text; source_path text;
begin
 if t is null then return null; end if;
 select to_jsonb(d)->>'storage_path' into source_path from public.pdf_documents d
 where d.id=h.document_id and d.user_id=h.user_id;
 if nullif(source_path,'') is not null then t:=replace(t,source_path,'[private attachment]'); end if;
 t:=regexp_replace(t,'[[:xdigit:]]{8}-[[:xdigit:]-]{27,}/[^[:space:]()]+\.pdf[^[:space:]()]*','[private attachment]','gi');
 foreach private_id in array array[h.user_id::text,h.document_id::text,h.subject_id::text,h.id::text,h.parent_id::text,h.conversation_id::text,h.revision_of::text] loop
   if private_id is not null then t:=regexp_replace(t,private_id,'[private]','gi'); end if;
 end loop;
 t:=regexp_replace(t,'(blob:|data:[^[:space:]()]*;base64,|[^[:space:]()]*(/storage/v1/|pdf-learning/|/pdf-share/|[?&](token|signature|access_token|apikey|api_key|x-amz-signature|key)=))[^[:space:]()]*','[private attachment]','gi');
 t:=regexp_replace(t,'[[:alnum:]._%+-]+@[[:alnum:].-]+\.[a-z]{2,}','[private contact]','gi');
 if t ~* '(bearer[[:space:]]+[^[:space:]]+|eyJ[A-Za-z0-9_-]{10,}\.|gsk_[[:alnum:]]+|nvapi-[[:alnum:]]+|AIza[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9_-]{16,}|sb_(secret|publishable)_|((api[_-]?key|service_role|access_token|refresh_token|password)["''[:space:]]*[:=][[:space:]]*["'']?[^[:space:]]{8,}))'
 then raise exception 'Private content'; end if;
 return t;
end $$;
revoke all on function public.pdf_share_text(text,public.pdf_question_history) from public,anon,authenticated;

create or replace function public.share_pdf_turn(p_turn uuid,p_whole boolean)
returns text language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid(); cid uuid; doc uuid; data jsonb;
  token text:=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
begin
  select conversation_id,document_id into strict cid,doc from public.pdf_question_history
    where id=p_turn and user_id=uid and status='answered';
  with recursive branch as (
    select h.*,0 as depth from public.pdf_question_history h where h.id=p_turn and h.user_id=uid
    union all
    select h.*,b.depth+1 from branch b join public.pdf_question_history h on h.id=b.parent_id
      where p_whole and h.user_id=uid and h.conversation_id=cid and h.document_id is not distinct from doc and h.status='answered'
  )
  select jsonb_agg(jsonb_build_object('question',public.pdf_share_text(question,row_data),'marks',marks,'answer',public.pdf_share_text(answer,row_data),
    'pages',coalesce((select jsonb_agg(jsonb_build_object('page',(s->>'page')::integer,
        'figure',s ? 'diagram')) from jsonb_array_elements(source_pages) s
        where s->>'page' ~ '^[0-9]{1,8}$'),'[]'::jsonb)) order by depth desc)
  into data from branch join lateral (select x as row_data from public.pdf_question_history x where x.id=branch.id) r on true;
  if data is null then raise exception 'No answered messages'; end if;
  insert into public.pdf_answer_shares(owner_id,conversation_id,turn_id,whole_chat,token_hash,snapshot)
    values(uid,cid,p_turn,p_whole,sha256(convert_to(token,'UTF8')),data);
  return token;
end $$;
create or replace function public.read_pdf_share(p_token text) returns jsonb
language sql stable security definer set search_path='' as $$
  select snapshot from public.pdf_answer_shares
  where length(p_token)=64 and token_hash=sha256(convert_to(p_token,'UTF8'))
$$;
revoke all on function public.share_pdf_turn(uuid,boolean) from public,anon;
grant execute on function public.share_pdf_turn(uuid,boolean) to authenticated;
revoke all on function public.read_pdf_share(text) from public;
grant execute on function public.read_pdf_share(text) to anon,authenticated;
