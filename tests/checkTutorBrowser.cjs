// Standalone Chrome integration with local, deterministic auth and HTTP fixtures.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
(async()=>{
 const {createServer}=await import('vite');
 const vite=await createServer({configFile:false,server:{host:'127.0.0.1',port:5187},plugins:[{
  name:'test-shell',
  configureServer(server){
    server.middlewares.use('/panel',(_,res)=>{res.setHeader('Content-Type','text/html');res.end('<main></main><script type="module" src="/test-entry.js"></script>')});
  },
  resolveId(id){if(id==='/test-entry.js')return id},
  load(id){if(id==='/test-entry.js')return `
   import React from 'react';
   import {createRoot} from 'react-dom/client';
   import {supabase} from '/src/lib/supabase.ts';
   import {PdfQuestionPanel} from '/src/components/rag/PdfQuestionPanel.tsx';
   supabase.auth.getUser=async()=>({data:{user:{id:'student'}}});
   supabase.auth.getSession=async()=>({data:{session:{access_token:'fixture'}}});
   createRoot(document.querySelector('main')).render(React.createElement(PdfQuestionPanel,{subjectId:'subject',selectedDocument:{id:'doc',filename:'sample.pdf',storage_path:'student/sample.pdf',processing_status:'ready'}}));
  `}
 }]});
 let browser,sharing;
 try{
  await vite.listen();
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror',e=>console.error(e.message));
  const {makeDiagramFixturePdf}=await import('./fixtures/pdfFixtures.ts');
  const {figure}=await import('./fixtures/positionFigures.ts');
  const custom=Array(3);
  for(const y of [480,240,0])custom.push({width:400,height:600,stream:figure(40,y)});
  const pdf=Buffer.from(makeDiagramFixturePdf({custom}));
  const {renderPdfPages}=await import('../server/pdfLearning/pdfProcessing.ts');
  const layouts=new Map();
  await renderPdfPages(new Uint8Array(pdf),[2],1,undefined,layouts);
  const actual=layouts.get(2).regions[0];
  assert.equal(actual.figure,'1.1');
  async function checkOriginal(image){
    const ink=await image.evaluate((img,box)=>{
      const canvas=document.createElement('canvas');
      const w=canvas.width=img.naturalWidth,h=canvas.height=img.naturalHeight;
      const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);
      const [l,t,r,b]=box.split(',').map(Number);
      return [[35,90],[255,90],[175,112],[168,118],[168,106],[115,135]].map(([x,y])=>{
        const px=(x/300*1000-l)*w/(r-l),py=((200-y)/200*1000-t)*h/(b-t);
        if(px<1||px>=w-1||py<1||py>=h-1)return false;
        return ctx.getImageData(Math.floor(px)-4,Math.floor(py)-4,9,9).data.some((v,i)=>i%4===0 && v<150);
      });
    },actual.box);
    assert.ok(ink.every(Boolean),'Both lower corners, arrow, head and top line must survive rendering');
  }
  const savedText='## Architecture\n\nOriginal architecture. $x^2$\n\n<script>window.unsafe=true</script>\n\n| A | B |\n|---|---|\n| one | two |\n\n\x60\x60\x60js\nconst n = 1;\n\x60\x60\x60\n\n**Marks Distribution**\n\n| Component | Marks |\n|---|---|\n| Total | 5 |\n\n_Indicative answer-structure allocation, not an official university marking scheme._';
  const history=[{id:'saved',document_id:'doc',document_name:'sample.pdf',question:'Saved diagram',answer:savedText,status:'answered',marks:5,created_at:new Date().toISOString(),source_pages:[{page:2,excerpt:'System architecture',diagram:{...actual,box:"175,430,750,550"}},{page:3,excerpt:'Raster',diagram:{box:null,figure:''}},...[4,5,6].map(page=>({page,excerpt:'Feedback',diagram:{box:['150,90,750,175','150,490,750,575','150,890,750,975'][page-4],figure:''}}))]}];
  const calls=[];
  let shared=null;
  sharing=await require('./fixtures/browserSharing.cjs')(pdf,actual,savedText);
  let token,loggedIn=false;
  const handler=async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.pathname.includes('/storage/') && req.method()==='GET')return route.fulfill({body:pdf,contentType:'application/pdf',headers:{'Access-Control-Allow-Origin':'*'}});
   if(url.hostname!=='127.0.0.1'){
     const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,apikey,x-client-info,content-type,prefer,accept-profile,content-profile','Access-Control-Allow-Methods':'POST, GET, DELETE, OPTIONS'};
     if(req.method()==='OPTIONS')return route.fulfill({headers,body:''});
     const rpc=url.pathname.split('/').at(-1);
     if(['manage_pdf_link','open_pdf_link','read_pdf_figure'].includes(rpc)){
       const body=req.postDataJSON();
       const value=await sharing.call(rpc,body,loggedIn);
       if(rpc==='manage_pdf_link'){
         if(body.p_action==='revoke')shared=null;
         else shared.mode=body.p_action;
       }
       return route.fulfill({body:JSON.stringify(value),contentType:'application/json',headers});
     }
     if(url.pathname.endsWith('pdf_documents'))return route.fulfill({json:{id:'doc',storage_path:'student/sample.pdf'},headers});
     if(url.pathname.endsWith('pdf_answer_shares')){
       if(req.method()==='DELETE'){shared=null;return route.fulfill({json:{id:'link'},headers})}
       return route.fulfill({json:shared?[{id:'link',owner_token:token,access_mode:shared.mode,whole_chat:true,created_at:new Date().toISOString()}]:[],headers});
     }
     return route.fulfill({json:req.method()==='GET'?history:[],headers});
   }
   if(url.pathname!=='/api/pdf-learning/answer')return route.continue();
   const body=req.postDataJSON();
   if(body.action==='createShare'){
     assert.equal(body.whole,true);
     token=await sharing.call('create',body);
     shared={mode:body.mode};
     return route.fulfill({json:{token}});
   }
   calls.push(body);
   if(body.shareToken){
     assert.equal(body.shareToken,token);
     return route.fulfill({json:await sharing.call('edit',body,loggedIn),headers:{'X-PDF-Generation':'pdf-rag-v2'}});
   }
   if(body.question==='Fail')return route.fulfill({status:503,headers:{'X-PDF-Request-Id':'fixture'},json:{error:'Generation failed'}});
   const answer={id:String(calls.length),conversation_id:body.conversationId || String(calls.length),
     parent_id:body.parentId || history.find(r=>r.id===body.revisionOf)?.parent_id || null,
     revision_of:body.revisionOf,status:'answered',answer:'Generated '+body.question+' for '+body.marks+'.',source_pages:[{page:calls.length,excerpt:'Verified example.'}]};
   history.unshift({...answer,user_id:'student',subject_id:'subject',document_id:'doc',document_name:'sample.pdf',question:body.question,marks:body.marks,created_at:new Date().toISOString()});
   return route.fulfill({json:answer,headers:{'X-PDF-Generation':'pdf-rag-v2'}});
  };
  await page.route('**/*',handler);
  await page.goto(vite.resolvedUrls.local[0]+'panel');
  const edit=page.locator('button[aria-label="Edit question"]');
  const draft=page.locator('textarea[aria-label="Edit question"]');
  const save=page.getByText('Save & Regenerate',{exact:true});
  await page.locator('textarea').first().fill('Bubble Sort');
  await page.locator('button[type=submit]').first().click();
  await edit.first().click();
  await draft.fill('Discard');
  await page.getByText('Cancel',{exact:true}).first().click();
  assert.equal(calls.length,1);
  await edit.first().click();
  assert.equal(await draft.inputValue(),'Bubble Sort');
  await draft.fill('Selection Sort');
  await page.locator('input[type=number]').first().fill('10');
  await save.click();
  await page.getByText('Generated Selection Sort for 10.',{exact:true}).first().waitFor();
  await page.locator('textarea').last().fill('Explain its time complexity.');
  await page.getByText('Send follow-up').click();
  await page.locator('summary').first().waitFor();
  assert.equal(calls[2].followUpToQuestion,'Selection Sort');
  await edit.last().click();
  await draft.fill('Fail');
  await save.click();
  await page.getByText('Generation failed').first().waitFor();
  assert.ok((await page.locator('main').innerText()).includes('Generated Explain its time complexity.'));
  await draft.fill('Binary Search');
  await save.click();
  await page.getByText(/Generated Binary Search/).first().waitFor();
  assert.equal(calls[4].followUpToQuestion,undefined);
  assert.equal(calls[4].conversationId,'1');
  assert.equal(calls[4].revisionOf,'3');
  await page.reload();
  await page.getByText(/Generated Binary Search/).first().waitFor();
  await page.locator('aside').getByText('Selection Sort',{exact:true}).click();
  assert.equal(await page.locator('aside li').count(),2);
  await page.getByText(/Generated Binary Search/).first().waitFor();
  assert.equal(await page.locator('summary').count(),1);
  await page.locator('summary').first().click();
  await edit.first().click();
  await draft.fill('New topic');
  await save.click();
  await page.getByText(/Generated New topic/).first().waitFor();
  assert.equal(await page.locator('summary').count(),0);
  assert.equal(calls.length,6);
  assert.equal(calls[5].conversationId,'1');
  await page.getByText('New Chat',{exact:true}).click();
  await page.locator('textarea').first().fill('Another chat');
  await page.locator('button[type=submit]').first().click();
  await page.getByText(/Generated Another chat/).first().waitFor();
  assert.equal(calls[6].conversationId,undefined);
  assert.equal(await page.locator('aside li').count(),3);
  await page.reload();
  await page.getByText('Saved diagram',{exact:true}).first().click();
  await page.context().grantPermissions(['clipboard-read','clipboard-write']);
  await page.getByText('Copy without page numbers',{exact:true}).click();
  await page.getByText('Copied',{exact:true}).waitFor();
  assert.equal((await page.evaluate(()=>navigator.clipboard.readText())).replace(/\r\n/g,"\n"),savedText);
  assert.equal(await page.locator('article table').count(),2);
  assert.match(await page.locator('article pre').innerText(),/const n = 1/);
  await page.getByText('Copy with page numbers',{exact:true}).first().click();
  await page.waitForFunction(async()=> (await navigator.clipboard.readText()).includes('PDF pages: 2, 3'));
  await page.getByText('Share',{exact:true}).first().click();
  assert.equal(shared,null);
  await page.getByText('Generate Link').click();
  const url=await page.getByLabel('Share URL').inputValue();
  assert.ok(url.endsWith(token));
  const guest=await browser.newPage();
  guest.setDefaultTimeout(15000);
  await guest.route('**/*',handler);
  await guest.goto(url);
  await guest.getByText('Saved diagram',{exact:true}).waitFor();
  await guest.getByText('How do they connect?',{exact:true}).waitFor();
  const anonymousDiagram=guest.locator('img[alt="Original PDF diagram 2"]');
  await anonymousDiagram.waitFor();
  await checkOriginal(anonymousDiagram);
  assert.equal(await guest.locator('article table').count(),2);
  assert.equal(await guest.locator('textarea').count(),0);
  assert.equal(await guest.locator('article .katex').count(),1);
  assert.equal(await guest.locator('article script').count(),0);
  assert.equal(await guest.locator('article h2').count(),1);
  assert.equal(await guest.evaluate(()=>window.unsafe),undefined);
  await guest.evaluate(()=>document.documentElement.classList.add('dark'));
  assert.ok(await guest.locator('article pre').isVisible());
  await guest.reload();
  await guest.getByText('Saved diagram',{exact:true}).waitFor();
  await page.getByText(/Manage Access/).click();
  page.once('dialog',d=>d.accept());
  await page.getByText('Make editable').click();
  await page.getByText('Make read-only').waitFor();
  await guest.reload();
  await guest.getByText('Sign in to StudyMate').waitFor();
  assert.equal(await guest.locator('article').count(),0);
  loggedIn=true;
  await guest.reload();
  await guest.getByText('Edit Question').first().waitFor();
  await guest.evaluate(async()=>{
    const {supabase}=await import('/src/lib/supabase.ts');
    supabase.auth.getSession=async()=>({data:{session:{access_token:'fixture'}}});
  });
  const sharedDiagram=guest.locator('img[alt="Original PDF diagram 2"]');
  await sharedDiagram.waitFor();
  await checkOriginal(sharedDiagram);
  await guest.getByText('Edit Question').first().click();
  await guest.getByLabel('Shared question').fill('Corrected question');
  await guest.getByText('Save & Regenerate').click();
  await guest.getByRole('heading',{name:'Corrected question',exact:true}).waitFor();
  await guest.getByText('Continue conversation').click();
  await guest.getByLabel('Shared question').fill('Explain its algorithm');
  await guest.getByText('Ask follow-up').click();
  await guest.getByRole('heading',{name:'Explain its algorithm',exact:true}).waitFor();
  assert.equal(await guest.locator('article').count(),3);
  await page.getByText('Make read-only').click();
  await page.getByText('Make editable').waitFor();
  await guest.reload();
  await guest.getByRole('heading',{name:'Explain its algorithm',exact:true}).waitFor();
  assert.equal(await guest.getByText('Edit Question').count(),0);
  await page.getByText('Revoke Link',{exact:true}).click();
  await page.getByText('Link revoked',{exact:true}).waitFor();
  await guest.reload();
  await guest.getByText(/has been revoked/).waitFor();
  await page.getByRole('radio',{name:'Editable',exact:true}).check();
  await page.getByText('Generate Link').click();
  const editUrl=await page.getByLabel('Share URL').inputValue();
  assert.notEqual(editUrl,url);
  assert.ok(editUrl.endsWith(token));
  await guest.goto(editUrl);
  await guest.getByText('How do they connect?',{exact:true}).waitFor();
  await guest.getByText('Edit Question').first().waitFor();
  await sharedDiagram.waitFor();
  await checkOriginal(sharedDiagram);
  await guest.reload();
  await guest.getByText('How do they connect?',{exact:true}).waitFor();
  await page.getByText('Close',{exact:true}).click();
  console.log('Chrome passed: copy options, second browser share, reload, revocation');
  const diagram=page.locator('img[alt="Original PDF diagram 2"]');
  await diagram.waitFor();
  await page.locator('img[alt="Original PDF page 3"]').waitFor();
  const ratio=await diagram.evaluate(el=>el.naturalWidth/el.naturalHeight);
  const [l,t,r,b]=actual.box.split(',').map(Number);
  assert.ok(Math.abs(ratio-1.5*(r-l)/(b-t))<0.02);
  await checkOriginal(diagram);
  for(const n of [4,5,6]){
    const img=page.locator('img[alt="Original PDF diagram '+n+'"]');
    await img.waitFor();
    const complete=await img.evaluate(async el=>{
      await el.decode();
      const canvas=document.createElement('canvas');
      const w=canvas.width=el.naturalWidth,h=canvas.height=el.naturalHeight;
      const ctx=canvas.getContext('2d');
      ctx.drawImage(el,0,0);
      const ink=(x,y,width,height)=>ctx.getImageData(x,y,width,height).data.some((v,i)=>i%4===0&&v<150);
      return w>1590 && h>=600 && ink(w-65,0,65,h/3) && ink(w/3,0,w/3,40) && ink(0,h-40,w/3,40);
    });
    assert.ok(complete,'Legacy crop must recover label, upper and lower strokes on page '+n);
  }
  await page.locator('input[type=range]').first().press('ArrowRight');
  await page.getByText('Zoom 125%').first().waitFor();
  await page.getByText('Full-screen preview').first().click();
  await page.locator('dialog[open]').getByLabel('Zoom in',{exact:true}).click();
  await page.getByText('150%',{exact:true}).waitFor();
  await page.locator('dialog[open]').getByLabel('Zoom out',{exact:true}).click();
  await page.getByText('Close preview').first().click();
  await edit.last().click();
  await draft.fill('No figure');
  await save.click();
  await page.getByText(/Generated No figure/).first().waitFor();
  assert.equal(await page.locator('figure').count(),0);
  console.log('Saved vector crop, page preview, zoom and stale diagram removal passed');
  console.log('Chrome passed: root and follow-up edits, marks, cancel, failure, reference, independent topic and branch reset');
 }finally{await browser?.close();await sharing?.close();await vite.close()}
})().catch(e=>{console.error(e.stack);process.exitCode=1});
