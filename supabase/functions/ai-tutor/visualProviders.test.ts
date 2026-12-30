import test from 'node:test';
import assert from 'node:assert/strict';
import {visualProviders} from './visualProviders.ts';
import {generateFigure} from './figure.ts';
import {localDiagram} from './localDiagram.ts';
import {structuredDiagram,verifyRewrite} from './structuredDiagram.ts';
import {displayState,renderingMethod,visualPipeline,referenceFallback} from '../_shared/aiTutorIllustrationPolicy.ts';
import {storedDiagramRequested} from '../_shared/aiTutorVisuals.ts';

test('capability-scoped rotation understands the linked secret suffixes without leaking values',async()=>{
  const secrets:Record<string,string>={GROQ_API_KEY:'sampleA',GROQ_API_KEY1:'sampleB',GROQ_API_KEY_02:'sampleC',
    GEMINI_API_KEY:'sampleD',TUTOR_VISION_API_KEY:'sampleE',TUTOR_IMAGE_API_KEY:'sampleF',TUTOR_IMAGE_MODEL:'gpt-image-example',
    TUTOR_IMAGE_FALLBACK_MODEL:'gpt-image-other'};
  const calls:string[]=[],logs:string[]=[];
  const keys=visualProviders(n=>secrets[n],(_,d)=>logs.push(JSON.stringify(d)),async(_,init)=>{
    const h=new Headers(init?.headers);
    calls.push((h.get('Authorization')||h.get('x-goog-api-key'))+' '+(init?.body?JSON.parse(String(init.body)).model:''));
    return new Response('',{status:[401,429,200,200,404,200][calls.length-1]});
  });
  await keys.textFetch('https://api.groq.com/openai/v1/chat/completions');
  await keys.visionFetch('https://generativelanguage.googleapis.com/v1beta/models/example:generateContent');
  await keys.imageFetch('https://api.openai.com/v1/images/generations',{body:'{}'});
  assert.deepEqual(calls,['Bearer sampleA ','Bearer sampleB ','Bearer sampleC ','sampleE ','Bearer sampleF gpt-image-example','Bearer sampleF gpt-image-other']);
  assert.ok(!logs.join('').includes('sample'));
  await assert.rejects(()=>keys.imageFetch('https://api.groq.com/test'));
  await assert.rejects(()=>keys.textFetch('https://example.com/test'));
});

test('incomplete PDF evidence can recover independently with numeric node IDs and plain links',async()=>{
  const question='Draw a block diagram of a receiver';
  let count=0;
  const answer='The receiver uses a detector and display.';
  const plan=()=>generateFigure(question,answer,'Unrelated page',[12],async()=>{
    const n=++count;
    return {nodes:[{id:n,label:'Detector'},{id:n+1,label:'Amplifier'},{id:n+2,label:'Display'}],
      edges:[{from:n,to:n+1},{from:n+1,to:n+2}]};
  });
  const result=await structuredDiagram({question,answer,owner:'test',documentId:'private',evidence:'Unrelated page',
    log:()=>{},store:{claim:async()=>[],finish:async()=>{}},retry:false,plan});
  assert.equal(count,2);
  assert.equal(result?.figure.evidenceUsed,false);
  assert.deepEqual(result.figure.edges.map(e=>e.label),['','']);
});

test('flowchart repair restores only unambiguous binary labels',async()=>{
  const result=await generateFigure('Draw a flowchart for checking a condition','Check validity and report success or failure.','',[],async()=>({
    diagram_type:'flowchart',nodes:['Start','Valid?','Success','Failure','End'].map((label,i)=>({id:'n'+i,label})),
    edges:[{from:'n0',to:'n1'},{from:'n1',to:'n2',label:'Yes'},{from:'n1',to:'n3'},
      {from:'n2',to:'n4'},{from:'n3',to:'n4'}]}));
  assert.equal(result?.edges.find(e=>e.to==='n3')?.label,'No');
});

test('routing preserves opt-outs, common variants, private numerical requests and retry versions',()=>{
  for(const q of ['Draw the diagram of the three-schema approach','Draw the TCP/IP model','Draw a compiler architecture',
    'Draw a computer block diagram','Draw an ER diagram for a library management system','Draw a flowchart for binary search',
    'Draw a flowchart to find the largest of three numbers','Draw a flowchart to check whether a number is prime']){
    assert.ok(storedDiagramRequested(q),q);
    assert.equal(renderingMethod(q),'structured',q);
  }
  for(const q of ['DRAW AND EXPLAIN PLANT CELL','draw and explain plant cell','Show the process visually',
    'Explain using a schematic','Explain the OSI model with a neat diagram','Explain memory.\nFollow-up: Draw it.'])assert.ok(storedDiagramRequested(q),q);
  for(const q of ['Explain plant cell','Explain plant cell without a diagram','Do not draw a circuit'])assert.equal(storedDiagramRequested(q),false);
  const old={status:'failed',pending:false,question:'Draw a flowchart',failure:'inconsistent_specification'};
  assert.ok(displayState(old,true).pending);
  assert.ok(!displayState({...old,pipeline:visualPipeline},true).pending);
  assert.ok(!displayState({...old,question:'Explain memory'},true).pending);
  assert.equal(localDiagram('Draw a 4-to-1 multiplexer')?.symbol?.kind,'mux');
  assert.equal(localDiagram('Draw a 3-to-1 multiplexer'),null);
  assert.equal(localDiagram('Draw a circuit using a diode and a 10 V source')?.symbol?.kind,'diode');
  assert.equal(verifyRewrite('Draw a circle of radius 3 cm','Draw a circle of radius 4 cm',''),null);
  assert.equal(verifyRewrite('Draw a circle of radius 3 cm','Draw a circle of radius 3 cm','')?.symbol?.kind,'circle');
});


test('only general diagrams can use reference fallback after planning',()=>{
  assert.ok(referenceFallback('Draw a compiler architecture for 5 marks'));
  for(const q of ['Draw a compiler architecture with Scanner and Parser','Draw a circuit with 3 V',
    'Draw a network with 12 nodes','Draw a block diagram: Source -> Sink','Draw a flowchart','Explain network topology']){
    assert.equal(referenceFallback(q),false,q);
  }
});
