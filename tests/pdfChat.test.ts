import assert from 'node:assert/strict';
import test from 'node:test';
import {branch,chats,autoMarks} from '../src/services/pdfLearning/conversations';
import {copyText} from '../src/services/pdfLearning/copyAnswer';
import {parsePdfAnswer,formatPdfAnswer,splitPdfAnswerForDisplay} from '../server/pdfLearning/answerFormat';
import type {PdfQuestionHistory as Turn} from '../src/services/pdfLearning/questionService';
import {generate} from '../supabase/functions/pdf-rag-v2/index';
import {resetProviderHealth} from '../server/pdfLearning/providers';

const make=(id:string,parent_id?:string):Turn=>({id,parent_id,conversation_id:'1',user_id:'student',document_id:'doc',subject_id:'math',document_name:'book.pdf',question:'Topic '+id,marks:5,answer:'Saved.',source_pages:[],status:'answered',error_message:null,created_at:'2026-01-0'+id});
test('thread grouping, continued old chat, activity order, edits and legacy isolation',()=>{
 const rows=[make('1'),make('2','1'),make('3','2'),make('4','3')];
 assert.equal(chats(rows).length,1);
 assert.deepEqual(branch(JSON.parse(JSON.stringify(rows)),rows[3]).map(t=>t.id),['1','2','3','4']);
 rows.push({...make('5'),conversation_id:undefined});
 assert.deepEqual(chats(rows).map(c=>c.title),['Topic 5','Topic 1']);
 rows.push(make('6','4'));
 assert.equal(chats(rows)[0].count,5);
 rows.push({...make('7','1'),revision_of:'2'});
 const grouped=chats(rows);
 assert.equal(grouped.length,2);
 assert.equal(grouped[0].count,2);
 assert.equal(grouped[0].versions.length,2);
 assert.equal(branch(rows,{...rows[2],user_id:'another'}).length,1);
 assert.equal(autoMarks('Define an array'),2);
 assert.equal(autoMarks('Explain arrays for 7 marks.'),7);
});
const raw=(answer:string)=>JSON.stringify({answer,supported:true,diagram_requested:false,diagram_available:false,diagram_page:0,figure_number:''});
const full='## Definition\nA queue stores items.\n\n## Working principle\nEach item joins at the back and leaves at the front.\n\n## Example\nA printer queue orders jobs.';
for(const marks of [2,5,7,10,15,23])test('marks based on real sections at '+marks,()=>{
 const result=parsePdfAnswer(raw(full),marks,false,[],{},false,{question:'Describe the working principle.',evidence:full});
 assert.equal(result.marks_allocation.reduce((n,a)=>n+a.marks,0),marks);
 assert.equal(result.marks_allocation.length,Math.min(3,marks));
 assert.ok(result.marks_allocation.every(a=>a.point.split(' / ').every(p=>full.includes(p))));
 const saved=JSON.parse(JSON.stringify(formatPdfAnswer(result,marks)));
 assert.equal(splitPdfAnswerForDisplay(saved).answer,full);
 assert.ok(splitPdfAnswerForDisplay(saved).marksDistribution.includes('Working principle'));
 const edited=parsePdfAnswer(raw('A stack uses LIFO. Push adds an item. Pop removes an item.'),marks,false,[]);
 assert.equal(edited.marks_allocation.length,Math.min(3,marks));
 assert.ok(!edited.marks_allocation.some(i=>i.point.includes('Working principle')));
});
test('repair literal newlines and recalculate unreliable provider allocations',()=>{
 const response={...JSON.parse(raw(full.replaceAll('\n','\\n'))),marks_allocation:[{topic:'invented',marks:99}]};
 const answer=parsePdfAnswer(JSON.stringify(response),5,false,[],{},false,{question:'Define queue.',evidence:full});
 assert.equal(answer.answer,full);assert.equal(answer.marks_allocation.length,3);
});
test('copy preserves academic numbers and code and redacts private URLs',()=>{
 const code='\x60\x60\x60js\n  print("PDF page 8")\n\x60\x60\x60';
 const data={answer:'Term (PDF page 2) O(n^2)\n\n|A|B|\n|---|---|\n|3|4|\n'+code+'\nhttps://host/storage/v1/object/private?token=x',source_pages:[{page:2,excerpt:'secret'}]};
 for(const pages of [true,false]){
   const text=copyText(data,pages);
   assert.equal(text.includes('PDF page 2'),pages);
   assert.ok(text.includes(code)&&text.includes('O(n^2)')&&text.includes('|3|4|'));
   assert.doesNotMatch(text,/secret|token=x/);
 }
});

test('v2 authenticates, uses a second Gemini after bad credentials and excludes previous explicit topic',async()=>{
 const original=globalThis.fetch;
 const id=crypto.randomUUID();
 const env={SUPABASE_URL:'https://fixture.invalid',SUPABASE_ANON_KEY:'public',GEMINI_API_KEY:'invalid-fixture-key',GEMINI_API_KEY_02:'second-fixture-key'};
 let attempts=0;
 globalThis.fetch=async(url,init)=>{
  const path=String(url);
  if(path.includes('/user'))return Response.json({id:'student'});
  if(path.includes('question_history'))return Response.json([{question:'Explain queues.',conversation_id:id,document_id:id,marks:7,created_at:new Date().toISOString()}]);
  if(path.includes('document_chunks'))return Response.json([{page_number:1,chunk_index:0,content:full}]);
  attempts++;
  assert.doesNotMatch(String(init?.body),/Bubble Sort/);
  if(attempts===1)return new Response(null,{status:401});
  return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:raw(full)}]}}]});
 };
 try{
  const response=await generate(new Request('https://edge.invalid',{method:'POST',headers:{authorization:'Bearer fixture'},body:JSON.stringify({historyId:id,coordinates:[{page_number:1,chunk_index:0}],reference:'Bubble Sort'})}),env);
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.marks_allocation.reduce((n:number,a:{marks:number})=>n+a.marks,0),7);
  assert.equal(attempts,2);
  assert.doesNotMatch(JSON.stringify(result),/fixture-key/);
 }finally{globalThis.fetch=original;resetProviderHealth()}
});

for(const scenario of ['unavailable','oversize','three-keys','bad-citation','unsupported-first','text-metadata'] as const){
 test('v2 '+scenario,async()=>{
  const original=globalThis.fetch,id=crypto.randomUUID();
  const env={SUPABASE_URL:'https://fixture.invalid',SUPABASE_ANON_KEY:'anon',GEMINI_API_KEY:'test-primary-not-real',GROQ_API_KEY:'test-second-not-real',NVIDIA_API:'test-third-not-real'};
  const requests:string[]=[];
  globalThis.fetch=async(url,init)=>{
   const path=String(url);
   if(path.endsWith('/user'))return Response.json({id});
   if(path.includes('question_history'))return Response.json([{question:'Explain the working principle of queues.',conversation_id:id,document_id:id,marks:5,created_at:new Date().toISOString()}]);
   if(path.includes('document_chunks'))return Response.json([{page_number:1,chunk_index:0,content:full}]);
   requests.push(new URL(path).hostname);
   if(!String(init?.body).includes('printer queue'))return new Response(null,{status:400});
   if(scenario==='unavailable')return new Response(null,{status:503});
   if(scenario==='oversize' && requests.length===1)return new Response(null,{status:413});
   if(scenario==='three-keys' && requests.length<3)return new Response(null,{status:429,headers:{'retry-after':'30'}});
   if(scenario==='unsupported-first' && requests.length===1)return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({...JSON.parse(raw('Evidence missing.')),supported:false})}]}}]});
   if(scenario==='text-metadata' && requests.length===1)return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify({supported:true,answer:full})}]}}]});
   if(scenario==='bad-citation' && requests.length===1)return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:raw(full+' See PDF page 93.')} ]}}]});
   return Response.json({choices:[{finish_reason:'stop',message:{content:raw(full)}}]});
  };
  try{
    const res=await generate(new Request('https://edge.invalid',{method:'POST',headers:{authorization:'Bearer fixture'},body:JSON.stringify({historyId:id,coordinates:[{page_number:1,chunk_index:0}]})}),env);
    assert.equal(res.status,scenario==='unavailable'?503:200);
    assert.equal(requests.length,scenario==='text-metadata'?1:scenario==='three-keys'||scenario==='unavailable'?3:2);
    const text=await res.text();
    assert.doesNotMatch(text,/not-real|Bearer|page 93/);
    if(res.ok){
      const {diagnostics}=JSON.parse(text);
      assert.equal(diagnostics.configured,3);
      assert.equal(diagnostics.eligible,3);
      assert.equal(diagnostics.attempt,requests.length);
      assert.match(diagnostics.build,/^pdf-rag-v2\./);
    }
    if(scenario==='three-keys')assert.match(text,/NVIDIA/);
  }finally{globalThis.fetch=original;resetProviderHealth()}
 });
}

test('grounded text accepts neutral absent figure markers and rejects invented identifiers',()=>{
  const read=(figure_number:string)=>parsePdfAnswer(JSON.stringify({...JSON.parse(raw(full)),figure_number}),5,false,[],{},false,
    {question:'Explain the working principle of queues.',evidence:full});
  for(const placeholder of ['0','N/A','None','not applicable'])assert.equal(read(placeholder).figure_number,'');
  assert.throws(()=>read('Figure 2.1'),/unexpected_figure_number/);
});

for(const localFigure of [true,false])test('diagram request retains text-only NVIDIA after failed primary and Groq, independent extraction='+localFigure,async()=>{
  const id=crypto.randomUUID(),original=globalThis.fetch;
  const seen:{host:string;image:boolean}[]=[];
  const env={SUPABASE_URL:'https://fixture.invalid',SUPABASE_ANON_KEY:'public',GEMINI_API_KEY:'first-credential',GROQ_API_KEY:'second-credential',NVIDIA_API:'third-credential'};
  globalThis.fetch=async(input,init)=>{
    const path=String(input);
    if(path.endsWith('/user'))return Response.json({id});
    if(path.includes('question_history'))return Response.json([{question:'Explain queues with a diagram.',document_id:id,marks:5,created_at:new Date().toISOString()}]);
    if(path.includes('document_chunks'))return Response.json([{page_number:1,chunk_index:0,content:full}]);
    seen.push({host:new URL(path).hostname,image:String(init?.body).includes('/9j/AA==')});
    if(!path.includes('nvidia'))return new Response(null,{status:503});
    return Response.json({choices:[{finish_reason:'stop',message:{content:raw(full)}}]});
  };
  try{
    const res=await generate(new Request('https://edge.invalid',{method:'POST',headers:{authorization:'Bearer fixture'},body:JSON.stringify({
      historyId:id,coordinates:[{page_number:1,chunk_index:0}],sheets:[{page_numbers:[1],image_data:'/9j/AA=='}],localFigure
    })}),env);
    const result=await res.json();
    assert.equal(result.provider,'NVIDIA');
    assert.equal(result.textOnly,true);
    assert.deepEqual(seen.map(s=>s.image),[!localFigure,!localFigure,false]);
  }finally{globalThis.fetch=original;resetProviderHealth()}
});

test('a separate figure renderer accepts a textual answer but never an invented image location',()=>{
  const evidence={question:'Explain queues with a diagram.',evidence:full};
  const parse=(extra:Record<string,unknown>)=>parsePdfAnswer(JSON.stringify({supported:true,answer:full,...extra}),5,false,[],{},false,evidence);
  assert.equal(parse({}).answer,full);
  assert.equal(parse({diagram_requested:true,diagram_available:false,diagram_page:0,figure_number:''}).diagram_requested,false);
  assert.throws(()=>parse({diagram_requested:true,diagram_available:true,diagram_page:1,figure_number:'1.2'}));
  assert.throws(()=>parse({answer:''}),/invalid_answer_fields/);
});

for(const outcome of ['ok','read-only','revoked-during-generation','conflict','duplicate']){
 test('shared conversation follow-up '+outcome,async()=>{
  const original=globalThis.fetch;
  const student=crypto.randomUUID(),job=crypto.randomUUID();
  const env={SUPABASE_URL:'https://fixture.invalid',SUPABASE_ANON_KEY:'anon-test',
    SUPABASE_SERVICE_ROLE_KEY:'commit-only-fixture',GEMINI_API_KEY:'test-gemini'};
  const token='d'.repeat(64);
  const submissionId=outcome==='duplicate'?crypto.randomUUID():undefined;
  const calls:string[]=[];
  globalThis.fetch=async(input,init)=>{
    const url=new URL(String(input));
    const headers=new Headers(init?.headers);
    calls.push(url.pathname);
    if(url.pathname==='/auth/v1/user')return Response.json({id:student});
    const data=JSON.parse(String(init?.body));
    if(url.pathname.endsWith('/begin_pdf_followup')){
      assert.equal(headers.get('authorization'),'Bearer recipient');
      assert.equal(data.p_token,token);
      assert.equal(data.p_submission,submissionId);
      if(outcome==='duplicate')return Response.json({message:'Conflict'},{status:400});
      if(outcome==='read-only')return Response.json({message:'Denied'},{status:400});
      return Response.json({id:job,question:'Explain it again.',messages:[{question:'Describe a queue.',answer:'First in, first out.'}]});
    }
    if(url.pathname.endsWith('/finish_pdf_followup')){
      assert.equal(headers.get('authorization'),'Bearer commit-only-fixture');
      assert.equal(data.p_actor,student);
      assert.equal(data.p_job,job);
      assert.match(data.p_answer,/printer queue/);
      return outcome==='ok'?new Response(null,{status:204}):Response.json({message:outcome==='conflict'?'Conflict':'Denied'},{status:400});
    }
    assert.equal(url.hostname,'generativelanguage.googleapis.com');
    assert.match(String(init?.body),/First in, first out/);
    assert.doesNotMatch(String(init?.body),/commit-only-fixture|forged context|dddddddddddd/);
    return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:raw(full)}]}}]});
  };
  try{
    const result=await generate(new Request('https://edge.invalid',{method:'POST',headers:{authorization:'Bearer recipient'},
      body:JSON.stringify({action:'followup',submissionId,shareToken:token,shareVersion:1,question:'Explain it again.',marks:5,reference:'forged context',historyId:crypto.randomUUID()})}),env);
    assert.equal(result.status,outcome==='ok'?200:outcome==='conflict'||outcome==='duplicate'?409:403);
    if(outcome==='ok')assert.deepEqual(await result.json(),{updated:true});
    assert.equal(calls.length,outcome==='read-only'||outcome==='duplicate'?2:4);
    assert.doesNotMatch(calls.join(),/document_chunks|question_history/);
  }finally{globalThis.fetch=original;resetProviderHealth()}
 });
}
