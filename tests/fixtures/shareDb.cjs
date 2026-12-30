const {PGlite}=require('@electric-sql/pglite');

const sql=name=>require('fs').readFileSync('supabase/migrations/'+name+'.sql','utf8');
module.exports=async()=>{
 const db=new PGlite();
 const uid=crypto.randomUUID(),other=crypto.randomUUID(),doc=crypto.randomUUID(),subject=crypto.randomUUID();
 const base=sql('20261009120000_create_pdf_rag_history');
 await db.exec(`create role authenticated; create role anon;create schema auth;
 create table auth.users(id uuid primary key);
 insert into auth.users values ('${uid}'),('${other}');
 create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.uid'),'')::uuid$$;
 grant usage on schema auth to authenticated,anon;
 create table pdf_subjects(id uuid,user_id uuid,unique(id,user_id));
 create table pdf_documents(id uuid primary key,user_id uuid,subject_id uuid);
 grant select on pdf_subjects,pdf_documents to authenticated;
 insert into pdf_subjects values ('${subject}','${uid}');
 insert into pdf_documents values ('${doc}','${uid}','${subject}');`+base.slice(base.indexOf('create table if not exists public.pdf_question_history')));
 const turn=async(q,parent=null,revision=null)=> (await db.query(`insert into pdf_question_history
 (user_id,subject_id,document_id,document_name,question,marks,answer,status,source_pages,parent_id,revision_of)
 values($1,$2,$3,'secret_file.pdf',$4,5,'Formatted **answer**','answered','[{"page":7,"excerpt":"private passage","diagram":{"box":"0,0,1000,1000"}}]',$5,$6) returning *`,[uid,subject,doc,q,parent,revision])).rows[0];
 await db.exec(`insert into pdf_question_history(user_id,subject_id,document_id,document_name,question,marks) values('${uid}','${subject}','${doc}','archive','Legacy',5)`);
 const migration=sql('20261228120000_pdf_conversations')+
 "alter table pdf_documents add filename text default 'book',add file_size int default 3,add processing_status text default 'ready';create table pdf_document_chunks(document_id uuid,page_number int,chunk_index int,content text);"+
 sql('20261229090000_pdf_link_permissions');
 await db.exec('begin;'+migration+'rollback;');
 await db.exec(migration+`set role authenticated; set test.uid='${uid}';`);
 return {db,uid,other,doc,subject,turn};
};
