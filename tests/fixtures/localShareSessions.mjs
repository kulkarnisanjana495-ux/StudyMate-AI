// Opt-in local integration. Only localhost GoTrue is used. The test adapter
// serializes role switches on one PGlite connection, never the generation gap.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createSnapshotFixture} from '../pdfSnapshotIntegration.mjs';

export async function exerciseSharing(t,page,code){
  const api='http://127.0.0.1:54321/auth/v1/';
  const key=process.env.STUDYMATE_LOCAL_AUTH;
  const owner=await page('history',1366), reader=await page('reader',375);
  const accounts=new Map();
  const {db,login,query}=await createSnapshotFixture();
  t.after(async()=>{await owner.close();await reader.close();await db.close()});
  const legacy=await query('select owner_token v from pdf_answer_shares');
  await db.exec('reset role;create table profiles(id uuid,name text);'+
    readFileSync('supabase/migrations/20270102100000_shared_pdf_appends.sql','utf8'));
  const doc=crypto.randomUUID(),chat=crypto.randomUUID();
  let serial=Promise.resolve(),barrier,waiting=0;
  async function auth(p,path,data){
    const account=accounts.get(p);
    const r=await p.request.fetch(api+path,{method:path==='user'?'GET':'POST',maxRedirects:0,
      headers:{apikey:key,...(account.access?{Authorization:'Bearer '+account.access}:{})},data});
    assert.ok(r.ok(),'Local Auth '+path+' status '+r.status());
    return r.status()===204?null:r.json();
  }
  async function signIn(p,signup=false){
    const account=accounts.get(p);
    const session=await auth(p,signup?'signup':'token?grant_type=password',account.credentials);
    assert.ok(session.access_token);
    account.access=session.access_token;
    const user=await auth(p,'user');
    assert.ok(user.email_confirmed_at);
    if(account.id)assert.equal(user.id,account.id);
    account.id=user.id;
  }
  for(const p of [owner,reader]){
    const name=p===owner?'Alice':'Bob';
    accounts.set(p,{credentials:{email:'studymate-'+crypto.randomUUID()+'@example.com',password:crypto.randomUUID()+'Aa2!'}});
    await signIn(p,true);
    const uid=accounts.get(p).id;
    await db.query("insert into auth.users(id) values ($1)",[uid]);
    await db.query("insert into profiles values ($1,$2)",[uid,name]);
  }
  const a=accounts.get(owner).id;
  assert.notEqual(a,accounts.get(reader).id);
  await db.query("insert into pdf_documents values ($1,$2,'owner.pdf','ready',101)",[doc,a]);
  function run(p,fn){
    const work=serial.then(async()=>{
      const {id}=await auth(p,'user');
      assert.equal(id,accounts.get(p).id);
      await login(id);
      return fn(id);
    });
    serial=work.catch(()=>{});
    return work;
  }
  for(const p of [owner,reader]){
    await p.exposeFunction('readChat',({p_token,p_version})=>run(p,()=>query('select open_pdf_link($1,$2) v',[p_token,p_version])));
    await p.exposeFunction('links',()=>run(p,async()=>(await db.query('select id,owner_token,access_mode,expires_at,whole_chat,created_at from pdf_answer_shares where conversation_id=$1 and revoked_at is null',[chat])).rows));
    await p.exposeFunction('historyRows',()=>run(p,async id=>{
      assert.equal(id,a);
      await db.exec('reset role');
      const {rows}=await db.query('select * from pdf_question_history where conversation_id=$1 and user_id=$2 order by created_at desc',[chat,id]);
      return rows.map(r=>({...r,created_at:r.created_at.toISOString(),subject_id:'subject',document_id:'doc'}));
    }));
    await p.exposeFunction('askPrivate',body=>run(p,async id=>{
      assert.equal(id,a);
      await db.exec('reset role');
      const {rows}=await db.query(`insert into pdf_question_history(id,user_id,document_id,conversation_id,question,answer,marks,status,source_pages,parent_id)
        values(gen_random_uuid(),$1,$2,$3,$4,'Private answer',5,'answered','[]',$5) returning *`,[id,doc,chat,body.question,body.parentId||null]);
      return {...rows[0],document_id:'doc',created_at:rows[0].created_at.toISOString()};
    }));
    await p.exposeFunction('shareTurn',(id,whole,mode)=>run(p,async()=>({token:await query('select create_pdf_link($1,$2,$3,7) v',[id,whole,mode])})));
    await p.exposeFunction('send',async body=>{
      const {question,shareToken,submissionId,shareVersion}=body;
      const job=await run(p,()=>query("select begin_pdf_followup($1,$2,$3,$4) v",[shareToken,shareVersion,question,submissionId]));
      if(barrier){
        if(++waiting===2)barrier.resolve();
        await barrier.promise;
      }
      await run(p,async id=>{
        await db.exec('reset role; set role service_role');
        await query("select finish_pdf_followup($1,$2,$3,$4,5,$5) v",[shareToken,id,job.id,question,'Generated '+question]);
      });
    });
  }
  const render=p=>p.addScriptTag({content:code});
  const sync=p=>p.evaluate(()=>window.dispatchEvent(new Event('focus')));
  const ask=async(p,q)=>{
    if(p===owner)await p.getByLabel('Ask independently without searching my PDF').check();
    await p.getByLabel('Shared question').fill(q);
    await p.getByText('Ask follow-up',{exact:true}).click();
    await p.getByText('Generated '+q,{exact:true}).waitFor();
  };
  await render(owner);
  await owner.locator('textarea').first().fill('Opening question');
  await owner.locator('form button[type=submit]').first().click();
  await owner.getByText('Share',{exact:true}).first().click();
  await owner.getByLabel('Editable',{exact:true}).check();
  await owner.getByText('Generate Link',{exact:true}).click();
  const url=await owner.getByLabel('Share URL').inputValue();
  await owner.getByText('Close',{exact:true}).click();
  await reader.goto(url.replace('/#/pdf-share/','/reader#/pdf-share/'));
  await render(reader);
  await ask(reader,'Student contribution');
  await owner.evaluate(()=>sessionStorage.clear());
  await owner.reload();await render(owner);
  await owner.getByRole('button',{name:/Opening question/}).first().click();
  const openShared=()=>owner.getByText('View Shared Conversation').click();
  await openShared();
  await owner.getByText('Generated Student contribution',{exact:true}).waitFor();
  await owner.reload();await render(owner);
  await openShared();
  await owner.getByText('Generated Student contribution',{exact:true}).waitFor();
  assert.ok(owner.url().endsWith('/history'));
  await owner.getByText(/Contributor.*Bob/).first().waitFor();
  await owner.getByText('Back to Private Conversation').click();
  await owner.getByLabel('Ask a follow-up question',{exact:true}).fill('Only Alice should see this');
  await owner.getByText('Send private follow-up',{exact:true}).click();
  await owner.getByText('Only Alice should see this',{exact:true}).first().waitFor();
  await openShared();
  assert.doesNotMatch(await owner.locator('body').innerText(),/Only Alice/);
  await ask(owner,'Owner contribution');
  await sync(reader);
  await reader.getByText('Generated Owner contribution',{exact:true}).waitFor();
  assert.doesNotMatch(await reader.locator('body').innerText(),/Only Alice/);
  barrier=Promise.withResolvers();
  await Promise.all([ask(owner,'First parallel'),ask(reader,'Second parallel')]);
  for(const p of [owner,reader]){
    await auth(p,'logout?scope=local');
    accounts.get(p).access=null;
    await p.goto('about:blank');
    await signIn(p);
    await p.goto(p===owner?'http://localhost:35176/history':url.replace('/#/pdf-share/','/reader#/pdf-share/'));
    await render(p);
    if(p===owner)await openShared();
    await p.getByText('Generated First parallel',{exact:true}).waitFor();
    for(const q of ['First parallel','Second parallel'])assert.equal(await p.getByText('Generated '+q,{exact:true}).count(),1);
  }
  const token=url.split('/').at(-1);
  const manage=action=>run(owner,()=>query('select manage_pdf_link(id,$1) v from pdf_answer_shares where conversation_id=$2',[action,chat]));
  await manage('read');await sync(reader);
  await reader.getByText(/Read-only/).first().waitFor();
  assert.equal(await reader.getByLabel('Shared question').count(),0);
  await manage('revoke');await sync(reader);
  await reader.getByText(/unavailable or has been revoked/).waitFor();
  assert.equal(await run(reader,()=>query('select open_pdf_link($1) v',[token])),null);
  assert.ok((await run(reader,()=>query('select open_pdf_link($1) v',[legacy]))).messages.length);
  for(const p of [reader,owner])await auth(p,'logout?scope=local');
}
