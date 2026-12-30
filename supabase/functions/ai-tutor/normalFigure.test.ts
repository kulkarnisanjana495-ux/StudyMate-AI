import assert from 'node:assert/strict';
import test from 'node:test';
import {loadImage,createCanvas} from '@napi-rs/canvas';
import {generateFigure} from './figure.ts';
import {executeTutorRagGeneration} from './ragPipeline.ts';
import {createTutorMessageRows} from './messagePersistence.ts';
import {renderGraph} from '../../../src/services/aiTutor/renderGraph.ts';

const answer='## Standard Impinger\n### 1. Definition\nA standard impinger collects airborne particles.\n### 2. Construction\n- **Inlet tube**: directs air into the collecting liquid.\n- **Collecting liquid**: retains particles.\n- **Gas outlet**: leads to the sampling pump.\n### 3. Working principle\nAir passes through the liquid before leaving the outlet.';
for(const question of ['Draw and explain the Standard Impinger.','DRAW AND EXPLAIN THE STANDARD IMPINGER.','draw and explain the standard impinger.','Draw its diagram.']){
  test('normal chat, saved message and rasterized SVG: '+question,async()=>{
    const result=await executeTutorRagGeneration({question,marks:10,expertise:'intermediate',hasPdf:false,pages:[],
      priorMessages:question.startsWith('Draw its')?[{role:'user',content:'Explain the Standard Impinger.'},{role:'assistant',content:answer}]:[],
      generateJson:async()=>({answer,insufficient_evidence:false}),
      findSemanticMatches:async()=>assert.fail('Unexpected PDF query')});
    assert.equal(result.status,'ok');
    if(result.status!=='ok')return;
    assert.equal(result.structuredDiagram?.pending,true);
    assert.deepEqual(result.sourcePages,[]);
    const row=createTutorMessageRows('conversation','student',question,result.answer,[],'10 marks',undefined,undefined,[],result.structuredDiagram)[1];
    assert.match(String(row.structured_diagram?.question),/standard impinger/i);
    const figure=await generateFigure(String(row.structured_diagram?.question),row.content,'',[],async()=>({
      main_concept:'Standard Impinger',diagram_type:'engineering_block',recommended_layout:'vertical',
      essential_components:['Inlet tube','Collecting liquid','Gas outlet'].map((label,i)=>({id:'n'+i,label,role:'essential',subsystem:'sampler'})),
      relationships:[{from:'n0',to:'n1',label:'air'},{from:'n1',to:'n2',label:'gas'}],
    }));
    assert.ok(figure);
    const saved=JSON.parse(JSON.stringify({...row,structured_diagram:{figure,pending:false}}));
    const url=await renderGraph(saved.structured_diagram.figure);
    const svg=decodeURIComponent(url.slice(url.indexOf(',')+1));
    assert.match(svg,/Collecting liquid/);
    assert.match(svg,/<path/);
    const image=await loadImage(Buffer.from(svg));
    const ctx=createCanvas(image.width,image.height).getContext('2d');
    ctx.drawImage(image,0,0);
    const pixels=ctx.getImageData(0,0,image.width,image.height).data;
    assert.ok(pixels.some((value,i)=>i%4===3 && value>0));
    assert.equal(saved.content,result.answer);
  });
}

