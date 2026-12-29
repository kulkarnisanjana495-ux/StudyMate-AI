import test from 'node:test';
import assert from 'node:assert/strict';
import {storedDiagramRequested,visualFollowUp} from '../_shared/aiTutorVisuals.ts';
import {renderingMethod,displayState} from '../_shared/aiTutorIllustrationPolicy.ts';
import {imageQuery} from './imageSubject.ts';
import {localDiagram} from './localDiagram.ts';
import {structuredDiagram,type SavedSpec} from './structuredDiagram.ts';

test('intent gates visual work independently of subject classification',()=>{
  for(const q of ['Show the structure','SHOW THE ARCHITECTURE','Give the labelled version','Draw it',
    'Explain with a suitable figure','Sketch a leaf','Illustrate a semaphore','Represent graphically',
    'Explain with a neat daigram','Draw the circuit','Give the flow-chart','Plot the graph']){
    assert.ok(storedDiagramRequested(q),q);
  }
  for(const q of ['Explain CPU architecture','Describe the structure of a leaf','Explain the OSI model',
    'Explain graph theory','What is a diagram?','Explain without a diagram','Do not show the architecture']){
    assert.equal(storedDiagramRequested(q),false,q);
  }
  for(const q of ['Show its diagram','Draw it','Give the labelled version','Show the internal structure']){
    assert.ok(visualFollowUp(q));
    assert.equal(imageQuery('Explain a human heart.\nFollow-up: '+q)?.topic,q.includes('internal')?'human heart internal structure':'human heart');
  }
});

test('routes across subject boundaries and never sends custom specifications to stock search',()=>{
  for(const q of ['Three Schema Architecture','OSI model','binary search tree','CPU architecture','ER diagram for a library management system',
    'flowchart for binary search','state transition diagram','network topology','software architechture','UML class diagram','queue']){
    assert.equal(renderingMethod('Draw and explain '+q),'structured',q);
  }
  for(const q of ['Human heart','Plant cell','Animal cell','Human brain','Neuron','Centrifugal pump','Four-stroke engine','Heat exchanger',
    'Cyclone separator','Standard Impinger','Gravity settling chamber','Electrostatic precipitator','Transformer','Half-wave rectifier',
    'Full adder circuit','a lunar eclipse','a molecular structure'])assert.equal(renderingMethod('Draw '+q),'image',q);
  assert.equal(renderingMethod('Draw a circuit using a 22 ohm resistor'),'circuit');
  assert.equal(renderingMethod('Draw a custom instrument with 22 cm tube'),'specific');
});

test('exact plots use numerical evaluation, correct precedence, domain and rejection of discontinuities',()=>{
  for(const [q,f] of [['Draw a sine wave',Math.sin],['Plot y = log(x)',Math.log10],['Plot y = sin(x)',Math.sin],['Plot a quadratic equation',(x:number)=>x*x],['Draw a parabola',(x:number)=>x*x],
    ['Plot y = 2x^2 - 3x + 1 from -4 to 5',(x:number)=>2*x*x-3*x+1],
    ['Plot y = -x^2 + cos(x)',(x:number)=>-x*x+Math.cos(x)]] as const){
    const p=localDiagram(q)?.plot;assert.ok(p);
    assert.ok(p.points.every(({x,y})=>Math.abs(y-f(x))<1e-9));
    if(q.endsWith('to 5'))assert.deepEqual([p.xMin,p.xMax],[-4,5]);
  }
  for(const q of ['Plot y = 1/x','Plot y = log(x) from -2 to 5','Plot y = bad(x)','Plot y = x from 4 to 1'])assert.equal(localDiagram(q),null);
});

test('tree placement, physical components and triangle constraints follow supplied values',()=>{
  const t=localDiagram('Draw a BST with 7, 4, 11, 5 for 10 marks');
  assert.deepEqual(t?.edges.at(-1),{from:'n1',to:'n3',label:'right'});
  assert.equal(localDiagram('Draw a BST with 8, 8, 12'),null);
  const r=localDiagram('Draw a parallel circuit with 12 V and resistors 1 kohm and 220 ohm');
  assert.deepEqual(r?.circuit,{volts:12,resistance:[1000,220],parallel:true});
  assert.equal(localDiagram('Draw a series circuit with 5 V, 1 ohm, 2 ohm and a diode'),null);
  assert.equal(localDiagram('Draw a triangle with sides 2, 2 and 5 cm'),null);
  assert.deepEqual(localDiagram('Draw a triangle with sides 3 cm, 4 cm and 5 cm')?.triangle?.sides,[3,4,5]);
});

test('private spec cache reuses equivalent prompts, respects owner and document, and preserves explicit hierarchy',async()=>{
  const rows=new Map<string,SavedSpec[]>(),events:string[]=[];
  const store={claim:async(k:string)=>rows.get(k)||[],finish:async(k:string,_l:string,v:SavedSpec[])=>{rows.set(k,structuredClone(v))}};
  const opts={owner:'A',documentId:null,question:'Draw the routing architecture',answer:'The system has three layers: Intake, Routing, and Dispatch.',
    evidence:'',retry:false,store,log:(name:string)=>events.push(name),plan:async()=>{throw Error('Unexpected model request')}};
  const first=await structuredDiagram(opts);
  assert.equal(first?.method,'answer_levels');
  assert.deepEqual(first.figure.nodes.map(n=>n.label),['Intake','Routing','Dispatch']);
  const repeat=await structuredDiagram({...opts,question:'DRAW THE ROUTING ARCHITECTURE FOR 10 MARKS'});
  assert.equal(first.figure.id,repeat?.figure.id);
  assert.ok(events.includes('diagram_cache_hit'));
  for(const change of [{owner:'B'},{documentId:'pdf1',evidence:'Private document. Intake, Routing and Dispatch.'}]){
    assert.notEqual((await structuredDiagram({...opts,...change}))?.figure.id,first.figure.id);
  }
  assert.equal(displayState({question:opts.question,figure:first.figure,status:'ready'},true).figure,first.figure);
});

test('a source mismatch never writes a successful spec, then an explicit sequence recovers a planning failure',async()=>{
  const saved:SavedSpec[][]=[];
  const req={question:'Draw the receiver architecture',owner:'test',answer:'Detector -> Amplifier -> Display',
    store:{claim:async()=>[],finish:async(_k:string,_l:string,v:SavedSpec[])=>{saved.push(structuredClone(v))}},
    evidence:'Detector only',log:()=>{},retry:false,plan:async()=>null};
  assert.equal(await structuredDiagram(req),null);
  assert.equal(saved[0].length,0);
  const recovered=await structuredDiagram({...req,evidence:''});
  assert.equal(recovered?.method,'answer_sequence');
  assert.equal(saved[1].length,1);
});
