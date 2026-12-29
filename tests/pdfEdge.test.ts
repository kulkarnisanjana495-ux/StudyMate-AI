import test from 'node:test';
import assert from 'node:assert/strict';
import {generate} from '../supabase/functions/pdf-rag-generate/index';
import {resetProviderHealth} from '../server/pdfLearning/providers';

test('Edge verifies owner, rebuilds evidence and fails over through all configured secret aliases',async()=>{
 const original=globalThis.fetch;
 const env={SUPABASE_URL:'https://fixture.invalid',SUPABASE_ANON_KEY:'public',GEMINI_API_KEY:'gemini-secret',GROQ_API_KEY:'groq-secret',GROQ_API_KEY1:'groq-secret1',GROQ_API_KEY_02:'groq-secret2',NVIDIA_API:'nvidia-secret'};
 const seen:string[]=[];
 let allowed=false;
 const request=()=>new Request('https://edge.invalid',{method:'POST',headers:{authorization:'Bearer student'},body:JSON.stringify({historyId:'1'.repeat(36),coordinates:[{page_number:3,chunk_index:0}]})});
 globalThis.fetch=async(url,init)=>{
  const path=String(url);
  if(path.includes('/auth/v1/user'))return Response.json({id:'student'});
  if(path.includes('/pdf_question_history')){
   assert.match(path,/user_id=eq.student/);
   return Response.json(allowed?[{created_at:new Date().toISOString(),document_id:'doc',question:'Explain energy conservation.',marks:5}]:[]);
  }
  if(path.includes('/pdf_document_chunks')) return Response.json([{page_number:3,chunk_index:0,content:'Energy is conserved.'}]);
  assert.match(String(init?.body),/Energy is conserved/);
  seen.push(new URL(path).hostname);
  if(path.includes('googleapis'))return Response.json({candidates:[{finishReason:'MAX_TOKENS'}]});
  if(path.includes('groq'))return new Response(null,{status:429});
  const content=JSON.stringify({answer:'Energy is conserved.',supported:true,diagram_requested:false,diagram_available:false,diagram_page:0,figure_number:''});
  return Response.json({choices:[{finish_reason:'stop',message:{content}}]});
 };
 try{
  assert.equal((await generate(new Request('https://edge.invalid',{method:'POST'}),env)).status,401);
  assert.equal((await generate(request(),env)).status,403);
  assert.equal(seen.length,0);
  allowed=true;
  const result=await generate(request(),env);
  assert.equal(result.status,200);
  const text=await result.text();
  assert.match(text,/NVIDIA/);assert.doesNotMatch(text,/secret|Bearer/);
  assert.deepEqual(seen,['generativelanguage.googleapis.com','api.groq.com','api.groq.com','api.groq.com','integrate.api.nvidia.com']);
  assert.equal((await generate(request(),env)).status,429);
 }finally{globalThis.fetch=original;resetProviderHealth()}
});
