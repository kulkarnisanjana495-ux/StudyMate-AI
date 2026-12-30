import test from 'node:test';
import assert from 'node:assert/strict';
import {generateFigure, textbookImage} from './figure.ts';

test('bad plans stop after one correction and return no fabricated image',async()=>{
  let calls=0;
  assert.equal(await generateFigure('Draw a rectifier','A diode rectifies AC.','',[],async()=>{
    calls++;
    return {essential_components:[],relationships:[{from:'x',to:'y'}]};
  }),null);
  assert.equal(calls,2);
  assert.equal(await textbookImage('four stroke engine',{}),null);
});

test('valid plan becomes a labelled diagram after correction',async()=>{
  let calls=0;
  const result=await generateFigure('Draw the signal path','Microphone sends audio to Amplifier. Amplifier drives Speaker.','',[],async()=>{
    if(++calls===1)return {};
    return {main_concept:'Audio signal path',diagram_type:'block',
      essential_components:['Microphone','Amplifier','Speaker'].map((label,i)=>({id:'n'+i,label,subsystem:'Audio',role:'essential'})),
      relationships:[0,1].map(i=>({from:'n'+i,to:'n'+(i+1),label:'audio',direction:'unidirectional',meaning:'audio signal'}))};
  });
  assert.deepEqual(result?.nodes.map(n=>n.label),['Microphone','Amplifier','Speaker']);
  assert.equal(result?.edges.length,2);
});

import { executeTutorRagGeneration } from './ragPipeline.ts';
test('model visual intent is ignored and follow-up prompts survive the general chat pipeline', async()=>{
  const result = await executeTutorRagGeneration({
    question:'Explain how signals travel through an amplifier.', marks:7, expertise:'intermediate',
    hasPdf:false, priorMessages:[],pages:[],generateJson:async()=>({
      answer:'A microphone sends audio to the amplifier and then the speaker.',
      needs_diagram:true,follow_ups:['How does gain work?','Draw the amplifier circuit.']
    })
  });
  assert.equal(result.status,'ok');
  if(result.status==='ok'){
    assert.equal(result.structuredDiagram?.pending,false);
    assert.equal(result.structuredDiagram?.followUps?.length,2);
  }
});

import {renderGraph} from '../../../src/services/aiTutor/renderGraph.ts';
test('optional Mermaid transport data does not invalidate graph, numeric keys render in order',async()=>{
  const trace:string[]=[];
  const result=await generateFigure('Draw a binary search tree.','Root 8 has children 3 and 10.','',[],
    async()=>({mermaid:'graph TD',nodes:['8','3','10'].map((label,i)=>({id:'n'+i,label,group:'Tree'})),
      edges:[{from:'n0',to:'n1',label:'left'},{from:'n0',to:'n2',label:'right'}]}),
    assert.fail,null,(stage,fields)=>trace.push(JSON.stringify({stage,...fields})));
  assert.ok(result?.tree);
  const image=decodeURIComponent(await renderGraph(result));
  assert.match(image,/<ellipse/);
  assert.match(image,/>3<.*>8<.*>10</);
  assert.match(trace.join(''),/"pdf_evidence":"skipped"/);
  assert.doesNotMatch(trace.join(''),/Root 8|Draw a binary/);
});

test('manual retry changes provider order and corrects invalid tree ordering',async()=>{
  const errors:string[]=[];
  const order:boolean[]=[];
  const result=await generateFigure('Draw a binary search tree.','Root 8 has children 3 and 10.','',[],
    async(prompt,_tokens,compact)=>{
      order.push(Boolean(compact));
      if(!compact)assert.match(prompt,/left subtree/);
      return {nodes:['8','3','10'].map((label,i)=>({id:'n'+i,label,group:'Tree'})),
        edges:[{from:'n0',to:'n1',label:compact?'right':'left'},{from:'n0',to:'n2',label:'right'}]};
    },code=>errors.push(code),null,undefined,true);
  assert.ok(result?.tree);
  assert.deepEqual(order,[true,false]);
  assert.deepEqual(errors,['invalid_search_tree']);
});
