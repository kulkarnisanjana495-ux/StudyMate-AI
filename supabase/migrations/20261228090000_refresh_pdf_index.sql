-- Replace only the caller's derived index, atomically under existing RLS.
create or replace function public.refresh_pdf_index(p_document_id uuid,p_chunks jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.pdf_documents
    where id=p_document_id and user_id=auth.uid() and processing_status='ready' for update;
  if not found or coalesce(jsonb_array_length(p_chunks),0)=0 then
    raise exception 'No ready document or empty index';
  end if;
  delete from public.pdf_document_chunks where document_id=p_document_id and user_id=auth.uid();
  insert into public.pdf_document_chunks(document_id,user_id,page_number,chunk_index,content)
    select p_document_id,auth.uid(),page_number,chunk_index,content
    from jsonb_to_recordset(p_chunks) as rows(page_number integer,chunk_index integer,content text);
end;
$$;
revoke all on function public.refresh_pdf_index(uuid,jsonb) from public,anon;
grant execute on function public.refresh_pdf_index(uuid,jsonb) to authenticated;
