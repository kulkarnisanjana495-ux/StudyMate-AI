const assert=require('node:assert/strict');
module.exports=async function browserSharing(pdf,actual,answer){
 const {db,uid,other,doc,turn}=await require('./shareDb.cjs')();
 const {createShare}=await import('../../server/pdfLearning/shareFigures.ts');
 const a=await turn('Saved diagram'),b=await turn('How do they connect?',a.id);
 const sample=crypto.randomUUID();
 const pages=[{page:2,diagram:actual,excerpt:'Never publish this'}];
 await db.query('update pdf_question_history set answer=$1,source_pages=$2 where id=$3',[answer,JSON.stringify(pages),a.id]);
 await db.query("update pdf_question_history set answer=$1,source_pages='[]' where id=$2",
   ['See https://example.edu/reference '+sample+' '+uid+' ![diagram](https://example.test/storage/v1/object/sign/book?token=secret)',b.id]);
 const own=crypto.randomUUID(),sub=crypto.randomUUID();
 await db.exec("reset role;insert into pdf_subjects values ('"+sub+"','"+other+"');insert into pdf_documents(id,user_id,subject_id) values ('"+own+"','"+other+"','"+sub+"');insert into pdf_document_chunks values ('"+doc+"',1,1,'same'),('"+own+"',1,1,'same');set role authenticated;");
 const rpc=async(name,...args)=>(await db.query('select '+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as v',args)).rows[0].v;
 const actor=async user=>db.exec("set role "+(user?'authenticated':'anon')+";set test.uid='"+user+"'");
 const client={
   from(table){
     const filters={};
     return {select(){return this},eq(k,v){filters[k]=v;return this},
       async single(){assert.equal(filters.user_id,uid);assert.equal(filters.id,doc);return {data:{storage_path:'private.pdf'}}},
       async maybeSingle(){
         assert.equal(table,'pdf_question_history');
         return {data:(await db.query('select * from pdf_question_history where user_id=$1 and id=$2',[filters.user_id,filters.id])).rows[0]};
       }};
   },
   storage:{from:()=>({download:async path=>{assert.equal(path,'private.pdf');return {data:new Blob([pdf])}}})},
   async rpc(name,args){return {data:await rpc(name,...Object.values(args))}}
 };
 let token,link,asset,version;
 // Each browser call switches PostgreSQL role on the same isolated database.
 let pending=Promise.resolve();
 return {close:()=>db.close(),call(name,body,loggedIn){
   const result=pending.then(async()=>{
     if(name==='create'){
       await actor(uid);
       const response=await createShare(client,uid,{...body,turn:b.id});
       token=(await response.json()).token;
       assert.match(token,/^[a-f0-9]{64}$/);
       link=(await db.query('select id from pdf_answer_shares where owner_token=$1',[token])).rows[0].id;
       return token;
     }
     if(name==='manage_pdf_link'){
       await actor(uid);
       await rpc(name,link,body.p_action);
       if(body.p_action==='revoke'){
         await actor(other);
         assert.equal(await rpc('read_pdf_figure',token,asset,version),null);
       }
       return null;
     }
     await actor(loggedIn?other:'');
     if(name==='edit'){
       const job=await rpc('begin_pdf_edit',body.shareToken,body.shareVersion,body.editIndex,body.question,body.marks);
       await db.query("update pdf_question_history set status='answered',answer='Verified shared answer.',source_pages='[]' where id=$1",[job.id]);
       await rpc('finish_pdf_edit',job.id);
       return {updated:true};
     }
     if(name==='read_pdf_figure'){
       asset=body.p_asset;version=body.p_version;
       assert.equal(await rpc(name,'0'.repeat(64),asset,version),null);
       return rpc(name,body.p_token,asset,version);
     }
     const data=await rpc(name,body.p_token,body.p_version);
     if(data?.messages){
       const output=JSON.stringify(data.messages);
       assert.ok(!output.includes(uid)&&!output.includes('Never publish')&&!output.includes('/storage/v1/'));
       if(data.version===1){
         assert.ok(output.includes(sample)&&output.includes('https://example.edu/reference'));
         assert.ok(data.messages[0].pages[0].asset);
       }
     }
     return data;
   });
   pending=result.catch(()=>{});
   return result;
 }};
};
