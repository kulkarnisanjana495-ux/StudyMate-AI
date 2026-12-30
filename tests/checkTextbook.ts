// Explicit --live opt-in. Supabase stays mocked and all PDF content is synthetic.
import {POST} from '../api/pdf-learning/answer.ts';
import {makeDiagramFixturePdf} from './fixtures/pdfFixtures.ts';
import {chunkPages,extractPdfPages} from '../server/pdfLearning/pdfProcessing.ts';
import assert from 'node:assert/strict';

async function run(){
 const live=process.argv.includes('--live');
 const fallback=process.argv.includes('--fallback');
 const id='11111111-1111-4111-8111-111111111111';
 const diagram=process.argv.includes('--diagram');
 const pdf=diagram?makeDiagramFixturePdf():makeDiagramFixturePdf({withoutDiagrams:true,textPages:[
 'Weather\nHumidity measures atmospheric moisture.',
 'Selection Sort algorithm\n1. Find the minimum in the unsorted suffix.\n2. Swap it with the first unsorted element.',
 '3. Repeat until the suffix is empty.\nTime complexity is O(n^2).\nExtra space is O(1).',
 'Geography\nThe delta contains clay deposits.'
 ]});
 const chunks=chunkPages((await extractPdfPages(pdf)).pages,id,id);
 assert.equal(chunks.length,4);
 if(!diagram) assert.match(chunks[1].content,/minimum/);
 if(!diagram) assert.match(chunks[2].content,/O\(n\^2\)/);
 process.env.VITE_SUPABASE_URL='https://fixture.invalid';
 process.env.VITE_SUPABASE_ANON_KEY='fixture';
 process.env.PDF_RAG_TEST_ADAPTER='local';
 if(!live){
   process.env.GEMINI_API_KEY='fixture';
   if(fallback)process.env.GROQ_API_KEY='groq-fixture';
 }
 const original=globalThis.fetch;
 const requests:string[]=[];
 let saved:any;
 globalThis.fetch=async(input,init)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  if(url.hostname==='fixture.invalid'){
    if(url.pathname.includes('/storage/'))return new Response(Buffer.from(pdf));
    if(url.pathname.endsWith('/user'))return Response.json({id});
    if(url.pathname.endsWith('/pdf_documents'))return Response.json({id,filename:'textbook.pdf',storage_path:'local/example.pdf',processing_status:'ready'});
    if(url.pathname.endsWith('/pdf_question_history')){
      if(init?.method==='PATCH')saved=JSON.parse(String(init.body));
      return Response.json({id});
    }
    if(url.pathname.endsWith('/search_pdf_document_chunks'))return Response.json([{...chunks[1],score:1}]);
    if(url.pathname.endsWith('/pdf_document_chunks'))return Response.json(chunks);
  }
  const gemini=url.hostname==='generativelanguage.googleapis.com';
  if(!gemini && url.hostname!=='api.groq.com')throw Error('unexpected destination');
  requests.push(url.hostname);
  if(gemini && fallback)return Response.json({error:{message:'fixture outage'}},{status:503});
  if(!diagram) assert.match(String(init?.body),/unsorted suffix/);
  if(!diagram) assert.match(String(init?.body),/Extra space/);
  if(live){
    const response=await original(input,init);
    console.log(url.hostname,response.status);
    if(!gemini && response.ok) console.log('Synthetic candidate', (await response.clone().json()).choices?.[0]?.message?.content?.slice(0,650));
    return response;
  }
  const text=JSON.stringify(diagram ? {
    supported:true,answer:'The system architecture in Figure 1.1 shows two connected blocks.',
    diagram_requested:true,diagram_available:true,diagram_page:2,figure_number:'1.1'
  } : {supported:true,answer:'1. Find the minimum in the unsorted suffix.\n2. Swap it with the first unsorted element.\n3. Repeat until the suffix is empty.\nTime complexity is O(n^2). Extra space is O(1).',diagram_requested:false,diagram_available:false,diagram_page:0,figure_number:''});
  if(!gemini)return Response.json({choices:[{finish_reason:'stop',message:{content:text}}]});
  return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text}]}}]});
 };
 try{
  const res=await POST(new Request('https://fixture.invalid',{method:'POST',headers:{Authorization:'Bearer fixture'},body:JSON.stringify({question:diagram?'Show the original System architecture diagram in Figure 1.1.':'Give the Selection Sort algorithm, time complexity and extra space.',marks:5,documentId:id,subjectId:id})}));
  const data=await res.json();
  console.log('Status',res.status,'provider requests',requests,'pages',data.source_pages?.map((s:any)=>s.page));
  assert.equal(res.status,200);
  if(fallback)assert.ok(requests.includes('api.groq.com'));
  assert.equal(data.answer,saved.answer);
  console.log('Synthetic result',data.answer.slice(0,900));
  assert.equal(saved.status,'answered');
  if(diagram){
    const source=data.source_pages.find((s:any)=>s.diagram);
    assert.equal(source?.page,2);
    const [l,t,r,b]=source.diagram.box.split(',').map(Number);
    assert.ok(l<=116 && t<=125 && r>=850 && b>=550,'Crop must include caption, blocks and connecting arrow');
    assert.deepEqual(data.source_pages.map((s:any)=>s.page),[2]);
    console.log('Figure verified on page 2',source.diagram.box);
    return;
  }
  assert.ok(!data.answer.includes('```python'));
  for(const term of [/minimum/i,/swap/i,/repeat|until/i,/complexity/i,/space/i,/O\s*\(\s*n\s*(?:\^\{?2|\u00b2)/i,/O\s*\(1\)/])assert.ok(term.test(data.answer),String(term));
  assert.deepEqual(data.source_pages.map((s:any)=>s.page),[2,3]);
  console.log('Textbook coverage and citations passed');
 } finally {globalThis.fetch=original}
}
run().catch(e=>{console.error(e.name,String(e.message).slice(0,90));process.exitCode=1});
