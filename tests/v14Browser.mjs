// Isolated component browser tests. Supabase transport and identity are fixtures.
import { chromium } from '../node_modules/.cache/apt-browser/node_modules/playwright-core/index.mjs';
import {build} from 'esbuild';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'chrome',headless:true});
after(()=>browser.close());
const bundle=await build({
  stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {QuestionPaperHubPage} from './src/pages/QuestionPaperHubPage';
    import {TutorPromptComposer} from './src/components/aiTutor/TutorPromptComposer';
    function Tutor(){
      const [value,onChange]=React.useState('');
      return <TutorPromptComposer value={value} onChange={onChange} placeholder="Ask the tutor" onSubmit={e=>e.preventDefault()}/>;
    }
    import {PdfQuestionPanel} from './src/components/rag/PdfQuestionPanel';
    import {OwnerDiscussion,SharedStudy} from './src/components/rag/StudyAnswer';
    function Owner(){
      const [open,onOpen]=React.useState(false);
      return <OwnerDiscussion conversation="chat" open={open} onOpen={onOpen}/>;
    }
    createRoot(document.querySelector('#root')).render(
      location.pathname==='/voice'?<Tutor/>:
      location.pathname==='/history'?<PdfQuestionPanel subjectId="subject" selectedDocument={{id:'doc',processing_status:'ready'}}/>:
      location.pathname==='/owner'?<Owner/>:
      location.pathname==='/reader'?<SharedStudy token={location.hash.split('/').at(-1)||'shared'}/>:
      <QuestionPaperHubPage adminPortal={location.pathname==='/admin'}/>);
  `},
  bundle:true,write:false,outdir:'fixture',define:{'import.meta.env':'{}','process.env.NODE_ENV':'"production"'},
  loader:{'.css':'empty'},plugins:[{name:'fixture',setup(api){
    api.onResolve({filter:/\/(hooks\/useAuth|lib\/supabase|pdfLearning\/questionService)$/},()=>({path:'fixture',namespace:'fixture'}));
    api.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`
      export const SUPABASE_ANON_KEY='fixture', SUPABASE_URL='https://example.invalid';
      const id=location.pathname.slice(1);
      export const useAuth=()=>({user:{id},profile:id==='student'?{id,college_name:'South'}:null});
      export const listPdfQuestionHistory=async()=>window.historyRows?window.historyRows():[{id:'turn',user_id:'owner',conversation_id:'chat',subject_id:'subject',document_id:'doc',status:'answered',source_pages:[],created_at:'2027-01-01T00:00:00Z',question:'Private follow-up',answer:'Private content',marks:5}];
      export const onlyAnsweredQuestionHistory=rows=>rows;
      export const askPdfQuestion=input=>window.askPrivate(input),deletePdfQuestionHistory=exportStub;
      function exportStub(){throw Error('Unexpected private write')}
      export const editSharedTurn=body=>window.send(body);
      export const createShareLink=(...args)=>window.shareTurn(...args);
      export const supabase={
        auth:{getUser:()=>({data:{user:{id}}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},
        rpc:async (name,args)=>name==='open_pdf_link'&&window.offline?{error:{message:'offline'}}:({data:name==='open_pdf_link'?await window.readChat(args):
          name==='paper_access'?'North':args.ids.map(id=>({id,account_role:id,display_name:id==='student'?'Bo':'Alex'}))}),
        storage:{from:()=>({upload:()=>({}),createSignedUrl:(path,ttl,options)=>({data:{signedUrl:options.download?URL.createObjectURL(new Blob(['%PDF-1.4'],{type:'application/pdf'})):'/file/preview'}})})},
        from:table=>{
          let insert;
          return {
            maybeSingle(){if(table!=='pdf_documents')throw Error('Unexpected fixture read');return {data:null}},select(){return this},order(){return this},eq(){return this},is(){return this},range(){return this},
            insert(value){insert=value;return this},single(){return this},
            async then(resolve,reject){
              try{resolve({data:table==='pdf_answer_shares'?(window.links?await window.links():[{id:'link',owner_token:'shared',access_mode:'edit'}]):
                table==='paper_bookmarks'?[]:await window.papers(insert)})}catch(e){reject(e)}
            }
          };
        }
      };`}));
  }}]
});
const code=bundle.outputFiles.find(file=>file.path.endsWith('.js')).text;
async function page(path,width){
  const p=await browser.newPage({viewport:{width,height:850}});
  p.setDefaultTimeout(6000);
  p.on('pageerror',e=>console.error(e.message));
  await p.context().route('**/*',r=>r.fulfill({contentType:'text/html',body:'<div id="root"></div>'}));
  await p.goto('http://localhost:35176/'+path);
  return p;
}
test('both composers replace cumulative recognition across phone, tablet and desktop viewports',async()=>{
  for(const path of ['voice','reader']){
    const p=await page(path,375);
    await p.exposeFunction('readChat',()=>({mode:'edit',document:null,version:1,messages:[]}));
    await p.evaluate(()=>{
      window.SpeechRecognition=undefined;
      window.webkitSpeechRecognition=class {
        start(){window.mock=this;this.onstart()}
        stop(){}
        abort(){}
      };
    });
    await p.addScriptTag({content:code});
    for(const width of [375,768,1366]){
      await p.setViewportSize({width,height:850});
      const input=p.locator('textarea').first();
      await input.fill('Typed');
      const tutor=path==='voice';
      await (tutor?p.locator('button[aria-pressed]'):p.getByText('Dictate question',{exact:true})).click();
      await p.evaluate(()=>{
        const results=[];
        for(const n of [2,3,3,4,4,5,6,7,8,9]){
          results.push({isFinal:true,0:{transcript:'Could you please explain what is the meaning of'.split(' ').slice(0,n).join(' ')}});
          window.mock.onresult({results,resultIndex:results.length-1});
        }
      });
      await p.waitForFunction(()=>document.querySelector('textarea').value!=='Typed');
      assert.equal(await input.inputValue(),'Typed Could you please explain what is the meaning of');
      await (tutor?p.locator('button[aria-pressed]'):p.getByText('Stop recording',{exact:true})).click();
    }
    await p.close();
  }
});
test('owner and recipient see replies after automatic refresh without new requests',async()=>{
  const messages=[];
  const owner=await page('owner',768),reader=await page('reader',375);
  for(const p of [owner,reader]){
    await p.exposeFunction('readChat',()=>({mode:'edit',document:null,version:messages.length+1,messages}));
    await p.exposeFunction('send',({question,shareToken})=>{
      assert.equal(shareToken,'shared');
      messages.push({author:p===owner?'Owner · Alex':'Contributor · Bo',question,answer:'Shared answer',marks:5,pages:[],conversationOnly:true});
    });
    await p.addScriptTag({content:code});
  }
  await owner.getByText('View Shared Conversation').click();
  for(const [from,to,question] of [[reader,owner,'Student message'],[owner,reader,'Owner message']]){
    await from.getByLabel('Shared question').fill(question);
    await from.getByText('Ask follow-up',{exact:true}).click();
    await from.getByRole('heading',{name:question}).waitFor();
    await to.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await to.getByRole('heading',{name:question}).waitFor();
  }
  assert.equal(messages.length,2);
  await owner.close();await reader.close();
});
test('recipient contribution loads from the original private history and survives reload and tab return',async()=>{
  const messages=[{question:'Original',answer:'Original answer',author:'Owner',marks:5,pages:[]}];
  const reader=await page('reader',375),owner=await page('history',1366);
  assert.notEqual(reader.context(),owner.context());
  for(const p of [reader,owner]){
    await p.exposeFunction('readChat',()=>({mode:'edit',document:null,version:messages.length,messages}));
    await p.exposeFunction('send',({question,submissionId})=>{
      assert.ok(submissionId);
      messages.push({author:p===owner?'Owner':'Contributor Bo',created:new Date().toISOString(),question,answer:'Reply to '+question,marks:5,pages:[],conversationOnly:true});
    });
  }
  await reader.addScriptTag({content:code});
  const ask=async(p,q)=>{
    await p.getByLabel('Shared question').fill(q);
    await p.getByText('Ask follow-up',{exact:true}).click();
    await p.getByText('Reply to '+q,{exact:true}).waitFor();
  };
  await ask(reader,'From reader');
  await owner.addScriptTag({content:code});
  await owner.getByRole('button',{name:/Private follow-up/}).first().click();
  const open=owner.getByText('View Shared Conversation');
  const back=owner.getByText('Back to Private Conversation');
  const privateInput=owner.getByRole('textbox',{name:/Ask a follow-up question/});
  await open.waitFor();
  assert.equal(await owner.getByText('Reply to From reader').count(),0);
  await privateInput.fill('Private draft');
  await open.click();
  await owner.getByText('Reply to From reader',{exact:true}).waitFor();
  assert.doesNotMatch(await owner.locator('body').innerText(),/Private content|Private follow-up/);
  await owner.getByLabel('Shared question').fill('Shared draft');
  await back.click();
  assert.equal(await privateInput.inputValue(),'Private draft');
  assert.equal(await owner.getByLabel('Shared question').count(),0);
  await open.click();
  assert.equal(await owner.getByLabel('Shared question').inputValue(),'Shared draft');
  await owner.setViewportSize({width:768,height:850});
  await owner.reload();
  await owner.addScriptTag({content:code});
  await open.waitFor();
  assert.equal(await owner.getByLabel('Shared question').count(),0);
  await open.click();
  await owner.getByRole('heading',{name:'From reader'}).waitFor();
  await owner.getByText('Reply to From reader',{exact:true}).waitFor();
  assert.ok(owner.url().endsWith('/history'));
  await ask(owner,'From owner');
  await reader.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await reader.getByText('Reply to From owner',{exact:true}).waitFor();
  assert.doesNotMatch(await reader.locator('body').innerText(),/Private (content|follow-up)/);
  assert.equal(messages.length,3);
  await reader.close();await owner.close();
});

test('closed discussions do not fetch messages and inaccessible links have no entry point',async()=>{
  const p=await page('history',375);
  let reads=0;
  let links=[{id:'old',owner_token:'expired',expires_at:'2000-01-01'}];
  await p.exposeFunction('links',()=>links);
  await p.exposeFunction('readChat',()=>({mode:'read',version:++reads,messages:[]}));
  await p.addScriptTag({content:code});
  await p.getByRole('button',{name:/Private follow-up/}).first().click();
  await p.getByText('Private content',{exact:true}).waitFor();
  const open=p.getByText('View Shared Conversation');
  assert.equal(await open.count(),0);
  const refresh=()=>p.evaluate(()=>window.dispatchEvent(new Event('pdf-links-changed')));
  links=[{id:'new',owner_token:'active',access_mode:'read'}];
  await refresh();
  await open.waitFor();
  assert.equal(reads,0);
  await open.click();
  await p.getByText('No shared messages yet.').waitFor();
  assert.equal(await p.getByLabel('Shared question').count(),0);
  await p.getByText('Back to Private Conversation').click();
  links=[];
  await refresh();
  await open.waitFor({state:'hidden'});
  assert.equal(reads,1);
  await p.close();
});

test('a failed link refresh hides content and permits an authorized retry without losing the draft',async()=>{
  const p=await page('reader',375);
  await p.exposeFunction('readChat',()=>({mode:'edit',version:1,document:null,messages:[]}));
  await p.addScriptTag({content:code});
  const input=p.getByLabel('Shared question');
  await input.fill('Unsubmitted draft');
  await p.evaluate(()=>{window.offline=true;window.dispatchEvent(new Event('focus'))});
  await input.waitFor({state:'hidden'});
  await p.evaluate(()=>{window.offline=false});
  await p.getByText('Retry sync',{exact:true}).click();
  assert.equal(await input.inputValue(),'Unsubmitted draft');
  await p.close();
});

test('uncertain delivery keeps its submission ID across version refresh and intentional repeats get a new ID',async()=>{
  const p=await page('reader',768);
  const ids=[];
  await p.exposeFunction('readChat',()=>({mode:'edit',document:null,version:ids.length+1,messages:[]}));
  await p.exposeFunction('send',({submissionId})=>{
    ids.push(submissionId);
    if(ids.length===1)throw Error('Delivery uncertain');
  });
  await p.addScriptTag({content:code});
  const field=p.getByLabel('Shared question');
  const ask=p.getByText('Ask follow-up',{exact:true});
  await field.fill('Repeat this');
  await ask.click();
  await p.getByText('Keep draft with latest version').click();
  await ask.click();
  await p.getByText('Shared conversation updated.').waitFor();
  await field.fill('Repeat this');
  await ask.click();
  await p.waitForFunction(()=>document.querySelector('textarea').value==='');
  assert.equal(ids.length,3);
  assert.ok(ids[0]);
  assert.equal(ids[0],ids[1]);
  assert.notEqual(ids[1],ids[2]);
  await p.close();
});

test('student and admin upload, search, filter, preview and download',async()=>{
  const rows=[];
  const files=[];
  for(const [role,width] of [['student',375],['admin',1366],['student',768]]){
    const p=await page(role,width);
    await p.exposeFunction('papers',value=>{
      if(!value)return rows;
      const row={...value,id:crypto.randomUUID(),created_at:new Date().toISOString()};
      rows.push(row);
      return row;
    });
    await p.evaluate(()=>{window.open=url=>window.preview=url});
    await p.addScriptTag({content:code});
    if(rows.length){
      const other=role==='admin'?'Student':'Admin';
      await p.getByText(other+' Uploaded',{exact:true}).first().waitFor();
      const search=p.getByRole('searchbox').first();
      await search.fill('absent');
      const catalog=p.locator('section').filter({has:p.getByRole('heading',{name:'All Question Papers',exact:true})}).last();
      assert.equal(await catalog.locator('article').count(),0);
      await search.fill(other.toLowerCase());
      await p.locator('select').first().selectOption(role==='admin'?'South':'North');
      assert.equal(await catalog.locator('article').count(),1);
      await catalog.getByText(other+' Uploaded',{exact:true}).waitFor();
      await catalog.getByText('View PDF',{exact:true}).first().click();
      assert.equal(await p.evaluate(()=>window.preview),'/file/preview');
      const downloaded=p.waitForEvent('download');
      await catalog.getByText('Download',{exact:true}).first().click();
      const file=await downloaded;
      assert.equal(file.suggestedFilename(),other.toLowerCase()+' paper.pdf');
      assert.equal(await file.failure(),null);
      assert.equal((await import('node:fs')).readFileSync(await file.path(),'utf8'),'%PDF-1.4');
      files.push(role);
    }
    if(rows.length<2){
      await p.getByText('Upload paper',{exact:true}).first().click();
      const form=p.locator('form').last();
      for(const [field,value] of [['Title',role+' paper'],['University','Example'],['Subject','Data structures']]){
        await form.getByLabel(field,{exact:false}).first().fill(value);
      }
      for(const select of await form.locator('select').all())await select.selectOption({index:1});
      const file=form.locator('input[type=file]');
      const attach=buffer=>file.setInputFiles({name:'paper.pdf',mimeType:'application/pdf',buffer:Buffer.from(buffer)});
      await attach('invalid');
      await form.locator('button[type=submit]').click();
      await p.getByText(/valid PDF signature/).waitFor();
      await attach('%PDF-1.4');
      await form.locator('button[type=submit]').click();
      await form.waitFor({state:'hidden'});
    }
    await p.close();
  }
  assert.deepEqual(rows.map(r=>r.college_name),['South','North']);
  assert.deepEqual(files,['admin','student']);
});

if(process.env.STUDYMATE_LOCAL_AUTH){
  test('two local GoTrue sessions with isolated PDF RPCs',async t=>{
    const {exerciseSharing}=await import('./fixtures/localShareSessions.mjs');
    await exerciseSharing(t,page,code);
  });
}
