// Local Deno integration. Only synthetic content is used, and no remote Supabase endpoint.
import {generate} from '../supabase/functions/pdf-rag-v2/handler.ts';
const id=crypto.randomUUID();
const figure=Deno.args.includes('--figure');
const local={hostname:'127.0.0.1',port:0,onListen(){}};
const db=Deno.serve(local,req=>{
  const path=new URL(req.url).pathname;
  if(path.endsWith('/user'))return Response.json({id});
  if(path.endsWith('pdf_question_history'))return Response.json([{document_id:id,created_at:new Date().toISOString(),question:figure?'Explain the two stages of the sample filter with a diagram.':'Explain the two stages of the sample filter.',marks:5}]);
  if(path.endsWith('pdf_document_chunks'))return Response.json([{page_number:4,chunk_index:0,content:'The sample filter has two stages. Capture traps large particles using a mesh. Polishing removes fine particles using a membrane.'}]);
  return new Response(null,{status:404});
});
const env={SUPABASE_URL:'http://127.0.0.1:'+db.addr.port,SUPABASE_ANON_KEY:'not-a-real-key',GEMINI_API_KEY:Deno.env.get('GEMINI_API_KEY'),GROQ_API_KEY1:Deno.env.get('GROQ_API_KEY1')};
if(Deno.args.includes('--fallback')){
  const realFetch=globalThis.fetch;
  globalThis.fetch=(url,init)=>String(url).includes('generativelanguage.googleapis.com')?
    Promise.resolve(new Response(null,{status:503})):realFetch(url,init);
}
const edge=Deno.serve(local,req=>generate(req,env));
try{
 const url='http://127.0.0.1:'+edge.addr.port;
 const denied=await fetch(url,{method:'POST'});
 await denied.text();
 if(denied.status!==401)throw Error('Authorization check failed');
 const response=await fetch(url,{method:'POST',headers:{Authorization:'Bearer synthetic'},body:JSON.stringify({historyId:id,localFigure:figure,coordinates:[{page_number:4,chunk_index:0}]})});
 const result=await response.json();
 if(figure && !result.textOnly)throw Error('Expected a text-only response for an independently selected figure');
 if(Deno.args.includes('--fallback') && result.provider!=='GROQ')throw Error('Fallback failed');
 if(response.status!==200 || !/mesh/i.test(result.text) || !/membrane/i.test(result.text) || result.marks_allocation.reduce((sum,a)=>sum+a.marks,0)!==5) throw Error('Coverage or marks failed. Status '+response.status);
 console.log('Local Deno HTTP, authorization, real provider, two concepts and exact total passed',result.provider,result.marks_allocation.length);
}finally{await edge.shutdown();await db.shutdown()}
