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
    import {OwnerDiscussion,SharedStudy} from './src/components/rag/StudyAnswer';
    createRoot(document.querySelector('#root')).render(
      location.pathname==='/owner'?<OwnerDiscussion conversation="chat"/>:
      location.pathname==='/reader'?<SharedStudy token="shared"/>:
      <QuestionPaperHubPage adminPortal={location.pathname==='/admin'}/>);
  `},
  bundle:true,write:false,outdir:'fixture',define:{'import.meta.env':'{}','process.env.NODE_ENV':'"production"'},
  loader:{'.css':'empty'},plugins:[{name:'fixture',setup(api){
    api.onResolve({filter:/\/(hooks\/useAuth|lib\/supabase|pdfLearning\/questionService)$/},()=>({path:'fixture',namespace:'fixture'}));
    api.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`
      export const SUPABASE_ANON_KEY='fixture', SUPABASE_URL='https://example.invalid';
      const id=location.pathname.slice(1);
      export const useAuth=()=>({user:{id},profile:id==='student'?{id,college_name:'South'}:null});
      export const editSharedTurn=body=>window.send(body);
      export const createShareLink=()=>{throw Error('unexpected share')};
      export const supabase={
        auth:{getUser:()=>({data:{user:{id}}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},
        rpc:async (name,args)=>({data:name==='open_pdf_link'?await window.readChat():
          name==='paper_access'?'North':args.ids.map(id=>({id,account_role:id,display_name:id==='student'?'Bo':'Alex'}))}),
        storage:{from:()=>({upload:()=>({}),createSignedUrl:(path,ttl,options)=>({data:{signedUrl:options.download?URL.createObjectURL(new Blob(['%PDF-1.4'],{type:'application/pdf'})):'/file/preview'}})})},
        from:table=>{
          let insert;
          return {
            select(){return this},order(){return this},eq(){return this},is(){return this},range(){return this},
            insert(value){insert=value;return this},single(){return this},
            async then(resolve,reject){
              try{resolve({data:table==='pdf_answer_shares'?[{id:'link',owner_token:'shared',access_mode:'edit'}]:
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
  await owner.getByText('Shared discussion',{exact:true}).waitFor();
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
