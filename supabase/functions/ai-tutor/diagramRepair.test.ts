import assert from 'node:assert/strict';
import test from 'node:test';
import {generateFigure} from './figure.ts';
import {storedDiagramRequested,classifyDiagramRequest,excludesVisuals,readTutorIndex,retrieveRelevantVisuals,type TutorPdfVisualRecord} from '../_shared/aiTutorVisuals.ts';
import {executeTutorRagGeneration} from './ragPipeline.ts';

test('explicit and Unicode-normalized visual requests',()=>{
  for(const question of ['Draw and explain the OSI model.','DRAW AND EXPLAIN THE OSI MODEL FOR 10 MARKS.',
    'draw and explain the osi model.', 'DrAw   AnD ExPlAiN the OSI model.', 'ＤＲＡＷ the diagram',
    'Explain the OSI model with a neat sketch.',
    'Draw a flowchart for binary search.',
    'Draw the circuit diagram of a half-wave rectifier.',
    'Draw the architecture of DBMS.',
    'Show its diagram.', 'Draw it.', 'Give me the figure.', 'Can you illustrate this?',
    'Generate a better diagram.', 'Explain with a suitable figure.']){
    assert.notEqual(classifyDiagramRequest(question),'none',question);
  }
  for(const question of ['Define an operating system for 2 marks.','Explain the OSI model without a diagram.', 'Text only. Explain the architecture of a computer.']){
    assert.equal(classifyDiagramRequest(question),'none');
  }
  assert.ok(excludesVisuals('TEXT ONLY'));
});

test('regeneration checks the latest request even when earlier context mentions diagrams',()=>{
  assert.equal(storedDiagramRequested('Draw the OSI model.\nFollow-up: Explain it.'),false);
  assert.equal(storedDiagramRequested('Explain without a diagram.\nFollow-up: Draw it.'),true);
  assert.equal(storedDiagramRequested('Explain computer architecture.'),false);
});

test('optional PDF, opt-out overrides model, and follow-ups retain the antecedent',async()=>{
  for(const question of ['Draw its diagram.', 'Explain without a diagram.','Text only.']){
    const result=await executeTutorRagGeneration({question,hasPdf:false,pages:[],chunks:[],visuals:[],marks:5,expertise:'intermediate',
      priorMessages:[{role:'user',content:'Explain the OSI model.'},{role:'assistant',content:'Seven network layers.'}],
      generateJson:async()=>({answer:'Seven network layers.',needs_diagram:true})});
    assert.equal(result.status,'ok');
    if(result.status!=='ok')continue;
    if(excludesVisuals(question))assert.equal(result.structuredDiagram?.status,'not_required');
    else assert.match(String(result.structuredDiagram?.question),/OSI model/);
    assert.deepEqual(result.sourcePages,[]);
  }
});

test('OSI validation ignores ancillary benefits while enforcing seven adjacent layers',async()=>{
  const question='DRAW AND EXPLAIN THE OSI MODEL FOR 10 MARKS.';
  const labels=['Application','Presentation','Session','Transport','Network','Data Link','Physical'];
  const answer=labels.map((l,i)=>'**'+(7-i)+'. '+l+' Layer**').join('\n')+
    '\n### Advantages\n1. **Interoperability**: standard interfaces\n2. **Modularity**: independent protocols\n3. **Troubleshooting**: easier isolation of faults.';
  for(const count of [6,7]){
    let calls=0;
    const result=await generateFigure(question,answer,'',[],async()=>{
      calls++;
      return {main_concept:'OSI model',diagram_type:'layered',
        essential_components:labels.slice(0,count).map((label,i)=>({id:'L'+(7-i),label:label+' Layer',subsystem:'OSI',role:'essential'})),
        relationships:labels.slice(1,count).map((_,i)=>({from:'L'+(7-i),to:'L'+(6-i),label:'data',direction:'unidirectional',meaning:'data'}))};
    });
    if(count===7){
      assert.equal(calls,1);
      assert.equal(JSON.parse(JSON.stringify(result)).nodes.length,7);
    } else {assert.equal(result,null);assert.equal(calls,2)}
  }
});

for(const size of [100,300,500])test('figure-level search across '+size+' pages',async()=>{
  const target=size===300?247:size;
  const records=Array.from({length:size},(_,i)=>({id:String(i),page_number:i+1,visual_index:1,visual_type:'diagram',
    caption:i+1===target?'Figure 9.2 Cyclone separator':'Fan motor',storage_path:'owner/visuals/doc/'+i+'.png'} as TutorPdfVisualRecord));
  const {data}=await readTutorIndex(async(a,b)=>({data:records.slice(a,b+1),error:null}));
  assert.equal(data?.length,size);
  const results=retrieveRelevantVisuals(data!,[{page_number:1,content:'Cyclone separator'}],'Draw the cyclone separator');
  assert.deepEqual(results.map(x=>x.visual.page_number),[target]);
  assert.equal(retrieveRelevantVisuals(data!,[],'Show Figure 9.2')[0]?.visual.page_number,target);
});


test('provider failure recovers on the bounded second attempt using an alternate graph',async()=>{
  const calls:boolean[]=[];
  const spec=await generateFigure('Draw the signal path','Microphone sends audio to Amplifier. Amplifier drives Speaker.','',[],async(prompt,_tokens,retry)=>{
    calls.push(Boolean(retry));
    if(!retry)throw Error('quota');
    assert.match(prompt,/alternate compact format/);
    return {nodes:['Microphone','Amplifier','Speaker'].map((label,i)=>({id:'n'+i,label,group:'main'})),
      edges:[{from:'n0',to:'n1',label:'audio'},{from:'n1',to:'n2',label:'audio'}]};
  });
  assert.deepEqual(calls,[false,true]);
  assert.equal(spec?.nodes.length,3);
});

test('a broken page of metadata fails explicitly instead of returning a partial index',async()=>{
  const result=await readTutorIndex(async from=>from?{data:null,error:'unavailable'}:{data:Array(200).fill(1),error:null});
  assert.equal(result.data,null);
  assert.equal(result.error,'unavailable');
});

import {locateEvidenceFigure} from '../_shared/aiTutorFigureEvidence.ts';

test('caption-only evidence c240 selects the original page before any diagram provider',async()=>{
  const text='The standard impinger collects airborne particles by bubbling air through liquid.';
  const content='10\n'+text+'\nFig: Standard Impinger';
  const ordinary = await executeTutorRagGeneration({
    documentId:'doc',hasPdf:true,documentStatus:'ready',question:'Define Standard Impinger.',
    marks:10,expertise:'intermediate',priorMessages:[],pages:[{page_number:54,content}],
    chunks:[{chunk_index:240,page_number:54,page_end:54,heading:'Air Pollution',content}],
    visuals:[{id:'original',page_number:54,caption:'Fig: Standard Impinger',storage_path:'owner/visuals/doc/1.png'} as TutorPdfVisualRecord],
    generateJson:async()=>({answer:text,insufficient_evidence:false,source_pages:[54],needs_diagram:true,selected_visual_ids:['original']})
  });
  assert.equal(ordinary.status,'ok');
  if (ordinary.status === 'ok') {
    assert.deepEqual(ordinary.sourcePages,[54]);
    assert.ok(ordinary.sourceCitations.length);
    assert.deepEqual(ordinary.sourceVisuals,[]);
    assert.equal(ordinary.structuredDiagram?.pdfFigure,undefined);
    assert.equal(ordinary.structuredDiagram?.status,'not_required');
  }
  for (const question of ['Draw and explain the standard impinger.','DRAW AND EXPLAIN THE STANDARD IMPINGER.','draw and explain the standard impinger.']) {
    const result=await executeTutorRagGeneration({documentId:'doc',hasPdf:true,documentStatus:'ready',question,
      marks:10,expertise:'intermediate',priorMessages:[],pages:[{page_number:53,content:'9\nAir pollution'},{page_number:54,content}],visuals:[],
      chunks:[{chunk_index:240,page_number:54,page_end:54,heading:'Air Pollution',content}],
      generateJson:async()=>({answer:text,insufficient_evidence:false,source_pages:[54],selected_visual_ids:[]})});
    assert.equal(result.status,'ok');
    if(result.status!=='ok')continue;
    assert.deepEqual(result.structuredDiagram?.pdfFigure,{document_id:'doc',page_number:54,printed_page:'10',chunk_index:240,caption:'Fig: Standard Impinger'});
    assert.equal(result.structuredDiagram?.pending,false);
    assert.deepEqual(result.sourcePages,[54]);
    const normal=await executeTutorRagGeneration({hasPdf:false,question,marks:10,expertise:'intermediate',priorMessages:[],pages:[],
      generateJson:async()=>({answer:text})});
    assert.equal(normal.status,'ok');
    if(normal.status==='ok')assert.equal(normal.structuredDiagram?.pending,true);
  }
});

test('caption relevance rejects unrelated figures, prose and invalid references',()=>{
  for(const content of ['Fig: Cyclone Separator','The standard impinger is shown in Fig: Standard Impinger','Standard Impinger']){
    assert.equal(locateEvidenceFigure('doc','Draw the Standard Impinger',[{page_number:54,content}]),undefined);
  }
  const p={page_number:450,content:'Fig: Cyclone Separator\nFig: Standard Impinger'};
  assert.equal(locateEvidenceFigure('doc','Draw Standard Impinger',[p])?.caption,'Fig: Standard Impinger');
  assert.equal(locateEvidenceFigure('','Draw Standard Impinger',[p]),undefined);
});

const textQuestions = [
  'Explain the OSI model.', 'Explain the OSI model for 10 marks.',
  'Explain the working of a cyclone separator.', 'Define Standard Impinger.',
  'Explain computer architecture.', 'What is a flowchart?', 'Explain binary search.',
  'Explain the structure of a DBMS.', 'Explain the advantages and disadvantages of linked lists.',
  'Explain without a diagram.', 'Explain the given diagram.', 'Explain the diagram on page 1.',
  'Explain the architecture of a computer.', 'Explain binary search tree insertion.',
  'Explain how to draw a graph.', 'Explain routing using graph theory.', 'Show me how it works.', 'Explain the working of a four-stroke engine.',
];
const visualQuestions = [
  'Draw and explain the OSI model.', 'DRAW AND EXPLAIN THE OSI MODEL.',
  'draw and explain the osi model.', 'Draw the Standard Impinger.',
  'Explain the cyclone separator with a neat sketch.', 'Draw a flowchart for binary search.',
  'Show the circuit diagram of a half-wave rectifier.', 'Plot the graph.', 'Draw its diagram.',
  'Draw it.', 'Show its diagram.', 'Give me its figure.', 'Generate its image.',
  'Show the labelled diagram.', 'Represent graphically.', 'Show a visual representation.',
  'Illustrate with a figure.', 'DrAw computer architecture.',
];
for (const hasPdf of [false, true]) {
  test('only explicit requests schedule figures, PDF=' + hasPdf, async () => {
    for (const [i, question] of [...textQuestions, ...visualQuestions].entries()) {
      const requested = i >= textQuestions.length;
      const calls: string[] = [];
      const answer = 'The OSI model organizes networking into seven layers.';
      const result = await executeTutorRagGeneration({
        question, hasPdf, documentId: hasPdf ? 'doc' : undefined,
        documentStatus: hasPdf ? 'ready' : undefined,
        chunks: hasPdf ? [{chunk_index:1,page_number:1,page_end:1,heading:question,content:answer}] : [],
        pages: hasPdf ? [{page_number: 1, content: answer}] : [],
        marks: requested ? 2 : [null,10,5,7,12][i % 5], expertise: 'intermediate',
        priorMessages: [{role:'user',content:'Draw the OSI model.'},{role:'assistant',content:answer}],
        generateJson: async prompt => {
          calls.push(prompt);
          return {answer, claims:[{statement:answer,chunk_ids:["c1"],source_pages:[1]}], needs_diagram:true, source_pages:hasPdf ? [1] : [], insufficient_evidence:false};
        }
      });
      assert.equal(result.status,'ok',question);
      if (result.status !== 'ok') continue;
      assert.equal(result.structuredDiagram?.pending,requested,question);
      assert.equal(result.structuredDiagram?.status,requested ? 'generating' : 'not_required',question);
      if (/^(Draw it|Show its|Give me its|Generate its|Show the labelled)/.test(question))
        assert.match(String(result.structuredDiagram?.question),/OSI model/,question);
      if (!requested) {
        assert.equal(calls.length,1,question);
        assert.doesNotMatch(calls[0],/needs_diagram|selected_visual_ids|requested visual is handled/);
        assert.deepEqual(result.sourceVisuals,[]);
        assert.equal(result.diagramError,null);
        assert.ok(result.answer.includes('seven layers'),question+' '+result.answer);
      }
    }
  });
}

import {validateDiagramIndependently,validationSeverity} from '../_shared/aiTutorDiagramPlanning.ts';
import {localDiagram} from './localDiagram.ts';

const routing='Draw a block diagram of a receiver with Detector and Display';
const receiver={
  nodes:['Detector','Amplifier','Display'].map((label,i)=>({id:'r'+i,label,group:'main'})),
  edges:[{from:'r0',to:'r1',label:'signal'},{from:'r1',to:'r2',label:'amplified signal'}]
};
for(const marks of [2,5,7,10,15])test('receiver detail is independent of '+marks+' marks',async()=>{
  const answer='The detector sends a signal for display.'+
    (marks>2?'\n1. **Sensitivity**: minimum detectable signal.\n2. **Selectivity**: rejection of interference.':'')+
    (marks>5?' The receiver should distinguish weak signals from noise. The output represents the measured signal, and the measurement range depends on the gain.':'');
  let calls=0;
  const figure=await generateFigure(routing,answer,'',[],async()=>{calls++;return receiver},undefined,String(marks));
  assert.ok(figure);assert.equal(calls,1);
  const report=validateDiagramIndependently({spec:figure,question:routing,answerText:answer});
  assert.equal(report.passed,true);
  assert.ok(report.missingSupplementary.includes('Amplifier'));
  if(marks>2)assert.ok(report.missingFromAnswer.length>=2);
  assert.equal(report.checklist.agrees_with_written_explanation,true);
});
test('essential omissions and ungrounded PDF components still block display',()=>{
  const spec=localDiagram('Draw a block diagram: Detector -> Display')!;
  const report=validateDiagramIndependently({question:routing+'; must include Amplifier',spec,answerText:'Detector and display.'});
  assert.equal(report.passed,false);
  assert.equal(report.criticalErrors[0].code,'missing_essential_component');
  const pdf=validateDiagramIndependently({question:routing,spec,answerText:'Detector and display.',hasPdf:true,pdfExcerpts:'Detector only.'});
  assert.ok(pdf.criticalErrors.some(e=>e.code==='unsupported_diagram_element'));
  assert.equal(validationSeverity('isolated_node'),'recoverable');
  assert.equal(validationSeverity('explanation_missing_component'),'warning');
  for(const rule of ['untrusted_source_or_invalid_file','invalid_raster_or_dimensions','unverified_license','low_relevance','explanation_contradiction'])
    assert.equal(validationSeverity(rule),'critical');
});
test('unique endpoint names repair locally and disconnected essentials need a validated replacement',async()=>{
  let calls=0;
  const issues:string[]=[];
  const repaired=await generateFigure(routing,'Detector to display.','',[],async()=>{
    calls++;
    return {...receiver,edges:calls===1?receiver.edges.slice(0,1):[receiver.edges[0],{from:'Amplifier',to:'Display',label:'signal'}]};
  },reason=>issues.push(reason));
  assert.ok(issues.some(r=>r.includes('isolated_node')),JSON.stringify(issues));
  assert.equal(calls,2);
  assert.equal(repaired?.edges[1].from,'r1');
  assert.equal(repaired?.edges[1].to,'r2');
});
test('a repeated disconnected graph is never displayed',async()=>{
  let calls=0;
  assert.equal(await generateFigure(routing,'Detector to display.','',[],async()=>{
    calls++;return {...receiver,edges:receiver.edges.slice(0,1)};
  }),null);
  assert.equal(calls,2);
});

test('an orphaned annotation can be removed without inventing a relationship',async()=>{
  const methods:string[]=[];
  let calls=0;
  const figure=await generateFigure(routing,'Detector and display.','',[],async()=>{
    calls++;
    return {main_concept:'Receiver',diagram_type:'architecture',
      essential_components:receiver.nodes.map(n=>({...n,role:'essential'})),
      supporting_components:[{id:'extra',label:'Figure legend',element_type:'annotation',role:'annotation'}],
      relationships:receiver.edges};
  },undefined,'2',(_,fields)=>{if(fields.recovery_method)methods.push(String(fields.recovery_method))});
  assert.equal(calls,1);
  assert.deepEqual(methods,['omit_orphan_annotation']);
  assert.equal(figure?.nodes.length,3);
});
test('equivalent abbreviations satisfy explicitly requested components',()=>{
  const spec=localDiagram('Draw a block diagram: Sensor -> Analog Digital Converter -> Display')!;
  const report=validateDiagramIndependently({question:'Draw a measurement architecture that must include ADC',spec,
    answerText:'Sensor, ADC and display.'});
  assert.equal(report.passed,true);
});
