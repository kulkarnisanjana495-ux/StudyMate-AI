import test from 'node:test';
import assert from 'node:assert/strict';
import { jsPDF } from 'jspdf';
import { readFileSync, existsSync } from 'node:fs';
import { GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { extractPdfPages, chunkPages } from '../server/pdfLearning/pdfProcessing.ts';
import { POST } from '../api/pdf-learning/process.ts';

function makeBook(count=1, locked=false) {
  const doc = new jsPDF(locked ? { encryption: {userPassword:'fixture',ownerPassword:'test-owner'} } : {});
  for(let i=1;i<=count;i++){
    if(i>1) doc.addPage();
    doc.text(['Question '+i+' café','V = I * R','for (i=0; i<n; i++)','Column 1       Column 2'],15,25);
    doc.rect(10,60,40,20);
  }
  return new Uint8Array(doc.output('arraybuffer'));
}

test('Vercel process and answer include the matching PDF.js worker without depending on the dynamic worker URL',async()=>{
  const config=JSON.parse(readFileSync('vercel.json','utf8'));
  for (const route of ['process','answer']) {
    const asset=config.functions['api/pdf-learning/'+route+'.ts'].includeFiles;
    assert.equal(asset,'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs');
    assert.ok(existsSync(asset));
  }
  const original=GlobalWorkerOptions.workerSrc;
  try {
    GlobalWorkerOptions.workerSrc='./missing-worker-for-regression.mjs';
    const pdf=makeBook();
    const {pages}=await extractPdfPages(pdf);
    assert.match(pages[0].text,/café/);
    assert.match(pages[0].text,/Column 2/);
    assert.match(pages[0].text,/V = I/);
    assert.match(pages[0].text,/i<n/);
    assert.ok(pdf.byteLength>0);
  } finally { GlobalWorkerOptions.workerSrc=original; }
});

test('multi-page book retains page references and chunk positions',async()=>{
  const {pages}=await extractPdfPages(makeBook(100));
  assert.equal(pages.length,100);
  const chunks=chunkPages(pages,'doc','user');
  assert.equal(chunks.length,100);
  assert.match(chunks[99].content,/Question 100/);
  assert.equal(chunks[99].page_number,100);
});

test('chunk boundaries preserve astral Unicode characters',()=>{
  const parts=chunkPages([{page_number:1,text:'a'.repeat(1199)+'😀'+'b'.repeat(600)}],'doc','user');
  assert.ok(parts.every(p=>Buffer.from(p.content).toString()===p.content));
});

test('process reports password, invalid document, access and indexing failures, retries a saved document once',async()=>{
  const original=globalThis.fetch;
  const env={...process.env};
  process.env.VITE_SUPABASE_URL='https://fixture.invalid';
  process.env.VITE_SUPABASE_ANON_KEY='fixture';
  const id=crypto.randomUUID();
  let bytes=makeBook(1,true), status='uploaded',failInsert=true, inserts=0, reads=0, denied=false;
  globalThis.fetch=async(input,init)=>{
    const url=new URL(String(input)),path=url.pathname;
    if(path.endsWith('/user'))return Response.json({id});
    if(path.endsWith('/claim_pdf_document_processing'))return Response.json([{id}]);
    if(path.includes('/storage/')){reads++;return new Response(Buffer.from(bytes));}
    if(path.endsWith('/pdf_documents')){
      assert.equal(url.searchParams.get('user_id'),'eq.'+id);
      if(denied)return Response.json([]);
      if(init?.method==='PATCH')status=JSON.parse(String(init.body)).processing_status;
      return Response.json({id,processing_status:status,storage_path:'demo',content_type:'application/pdf',file_size:bytes.length});
    }
    if(path.endsWith('/pdf_document_chunks')){
      if(init?.method==='POST'){
        if(failInsert)return Response.json({message:'sensitive database detail'},{status:400});
        inserts++;
      }
      return Response.json([]);
    }
    throw Error('Unexpected request');
  };
  const send=(token=true)=>POST(new Request('https://fixture.invalid/process',{method:'POST',
    headers:token?{authorization:'Bearer test'}:{},body:JSON.stringify({documentId:id})}));
  try{
    assert.equal((await send(false)).status,401);
    denied=true;
    assert.equal((await send()).status,404);
    assert.equal(reads,0);
    denied=false;
    assert.match((await (await send()).json()).error,/Password/);
    bytes=new TextEncoder().encode('%PDF-corrupt');
    assert.match((await (await send()).json()).error,/damaged/);
    bytes=makeBook();
    assert.match((await (await send()).json()).error,/save all extracted/);
    assert.equal(status,'failed');
    failInsert=false;
    assert.equal((await send()).status,200);
    assert.equal((await send()).status,200);
    assert.equal(inserts,1);
    assert.equal(status,'ready');
  }finally{
    globalThis.fetch=original;
    for(const key of ['VITE_SUPABASE_URL','VITE_SUPABASE_ANON_KEY']){
      if(env[key]===undefined)delete process.env[key];else process.env[key]=env[key];
    }
  }
});

test('near-limit PDF with image and text has a searchable page',async()=>{
  const pdf=new jsPDF();
  const width=2800,height=2800;
  const data=new Uint8ClampedArray(width*height*4).fill(255);
  pdf.addImage({data,width,height},'RGBA',10,25,160,160);
  pdf.text('Mixed study notes',10,15);
  const bytes=new Uint8Array(pdf.output('arraybuffer'));
  assert.ok(bytes.byteLength>20*1024**2 && bytes.byteLength<=25*1024**2);
  const {pages}=await extractPdfPages(bytes);
  assert.equal(pages[0].text,'Mixed study notes');
});
