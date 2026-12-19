-- Keep existing history values while allowing any positive custom mark total.
begin;

alter table public.pdf_question_history
  alter column marks type integer using marks::integer;

alter table public.pdf_question_history
  drop constraint if exists pdf_question_history_marks_check;

alter table public.pdf_question_history
  drop constraint if exists pdf_question_history_marks_positive_check;

alter table public.pdf_question_history
  add constraint pdf_question_history_marks_positive_check check (marks > 0);

commit;
