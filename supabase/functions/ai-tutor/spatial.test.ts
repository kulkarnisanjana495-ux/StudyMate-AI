import test from 'node:test';
import assert from 'node:assert/strict';
import {loadImage} from '@napi-rs/canvas';
import {prepareScene,sceneError,scientificTerms,checkPlot} from '../_shared/aiTutorSpatial.ts';
import {executeTutorRagGeneration} from './ragPipeline.ts';
import {createTutorProvider} from './providers.ts';
import {generateFigure} from './figure.ts';
import {renderGraph} from '../../../src/services/aiTutor/renderGraph.ts';

const plant=['Cell wall','Plasma membrane','Cytoplasm','Nucleus','Chloroplasts','Central vacuole','Golgi complex','RER'];
function fixture(labels:string[]){
  return {title:'Illustration',shapes:labels.map((label,i)=>({
    id:'s'+i,label,kind:i===0?'roundRect':i===1?'rect':i===2?'circle':'ellipse',
    x:i<2?10+10*i:60+140*((i-2)%3),y:i<2?10+10*i:80+120*Math.floor((i-2)/3),
    w:i<2?580-20*i:70,h:i<2?580-20*i:70,parent:i===0?'':i===1?'s0':'s1',
    essential:i<6,note:i<6?'Function of '+label:'',points:[],color:'#aaccdd'
  }))};
}
async function request(question:string){
  const result=await executeTutorRagGeneration({question,hasPdf:false,priorMessages:[],pages:[],marks:10,
    expertise:'intermediate',generateJson:async()=>({answer:'The nucleus contains genetic information.',needs_diagram:true}),
    findSemanticMatches:async()=>assert.fail('PDF retrieval in normal chat')});
  assert.equal(result.status,'ok');
  return result.structuredDiagram;
}
for(const [question,parts] of [
  ['Draw and Explain Plant Cell.',plant],['DRAW AND EXPLAIN PLANT CELL.',plant],
  ['Explain plant cell with a neat sketch.',plant],
  ['Draw and explain an animal cell.',['Cell membrane','Cytoplasm','Nucleus','Mitochondria']],
  ['Draw and explain the structure of a neuron.',['Cell body','Axon','Dendrites']],
  ['Draw and explain the human heart.',['Left atrium','Right atrium','Left ventricle','Right ventricle']],
  ['Draw and explain the Standard Impinger.',['Bottle','Collecting liquid','Inlet tube','Gas outlet']],
  ['Draw and explain a cyclone separator.',['Chamber','Dust outlet','Vortex finder']]
] as [string,string[]][])test('offline spatial provider contract and rasterization: '+question,async()=>{
  const state=await request(question);
  assert.equal(state?.pending,true);
  assert.equal(state?.grounded,false);
  assert.ok(state?.documentId==null);
  let calls=0;
  const provider=createTutorProvider({log:()=>{},fetcher:async(_url,init)=>{
    calls++;
    const body=JSON.parse(String(init?.body));
    assert.ok(body.generationConfig.responseSchema.properties.shapes);
    assert.doesNotMatch(body.contents[0].parts[0].text,/directional relationships|tutor_diagram_plan/);
    return Response.json({candidates:[{content:{parts:[{text:JSON.stringify(fixture(parts))}]}}]});
  }});
  const result=await generateFigure(question,'The nucleus contains genetic information.','',[],
    (prompt,tokens,_retry,spec)=>provider(spec??prompt,tokens,{geminiApiKey:'fixture'}));
  assert.ok(result);
  assert.equal(calls,1);
  assert.deepEqual(result.edges,[]);
  const saved=JSON.parse(JSON.stringify(result));
  const url=await renderGraph(saved);
  const svg=decodeURIComponent(url.slice(url.indexOf(',')+1));
  assert.ok(parts.every(p=>svg.includes(p)));
  assert.match(svg,/<path/);
  assert.doesNotMatch(svg,/marker-end/);
  const image=await loadImage(Buffer.from(svg));
  assert.equal(image.width,1040);
});
test('text only and marks never schedule a scene',async()=>{
  for(const q of ['Explain plant cell','Explain plant cell for 10 marks.']){
    assert.equal((await request(q))?.status,'not_required');
  }
});
test('scientific equivalences, supplementary labels, omissions, contradiction and containment',()=>{
  const question='Draw plant cell';
  assert.equal(scientificTerms('Mitochondrion, RER, Nuclei, Golgi bodies'),scientificTerms('mitochondria rough endoplasmic reticulum nucleus Golgi apparatus'));
  const reordered=fixture(plant);
  reordered.shapes.reverse();
  assert.equal(sceneError(prepareScene(reordered,question),question),'');
  assert.equal(sceneError(fixture(plant),question,'The cell membrane encloses the cytoplasm.'),'');
  assert.equal(sceneError(fixture(plant.filter(p=>p!=='Nucleus')),question),'missing_essential_component');
  assert.equal(sceneError(fixture(plant),question,'It has no nucleus.'),'explanation_contradiction');
  const bad=fixture(plant);
  bad.shapes[3].x=15;
  assert.equal(sceneError(bad,question),'invalid_containment');
  bad.shapes[3].color='"><script>';
  assert.equal(sceneError(bad,question),'invalid_shape');
});
test('missing essential explanation gets a bounded repair with a supplemental note',async()=>{
  let attempts=0;
  const codes:string[]=[];
  const figure=await generateFigure('Draw a plant cell','The nucleus stores DNA.','',[],async(prompt)=>{
    const scene=fixture(plant);
    if(++attempts===1)scene.shapes[4].note='';
    else {
      assert.match(prompt,/missing_essential_explanation/);
      scene.shapes[4].note='Chloroplasts carry out photosynthesis.';
    }
    return scene;
  },c=>codes.push(c));
  assert.deepEqual(codes,['missing_essential_explanation']);
  assert.ok(figure && 'scene' in figure && figure.scene?.shapes[4].note.includes('photosynthesis'));
});
test('plots validate scales and samples and render numeric SVG',async()=>{
  const plot={title:'Linear function',xLabel:'x',yLabel:'y',xMin:0,xMax:1,yMin:0,yMax:1,points:[{x:0,y:0},{x:1,y:1}]};
  assert.equal(checkPlot({...plot,xMax:0}),false);
  assert.equal(checkPlot({...plot,yMax:0.5}),false);
  const figure=await generateFigure('Plot the graph of y=x.','Linear function.','',[],async()=>plot);
  assert.ok(figure);
  assert.match(decodeURIComponent(await renderGraph(figure)),/<polyline/);
});
const flow='Draw a flowchart to add two numbers.';
for(const [question,labels] of [
  [flow,['Start','Read A and B','Add numbers','Print sum','End']],
  ['Draw the block diagram of a computer.',['Input Unit','CPU','Memory Unit','Output Unit']],
  ['Draw and explain the OSI model.',['Application','Presentation','Session','Transport','Network','Data Link','Physical']],
  ['Draw a half-wave rectifier circuit.',['AC Supply','Diode','Load Resistor']]
] as [string,string[]][])test('graph profile in normal chat: '+question,async()=>{
  assert.equal((await request(question))?.pending,true);
  const nodes=labels.map((label,i)=>({id:'n'+i,label,group:'main'}));
  const edges=nodes.slice(1).map((node,i)=>({from:'n'+i,to:node.id,label:'signal'}));
  if(question.includes('rectifier'))edges.push({from:'n2',to:'n0',label:'return'});
  const codes:string[]=[];
  const figure=await generateFigure(question,labels.join(', '),'',[],async()=>({nodes,edges}),c=>codes.push(c));
  assert.ok(figure,codes.join(','));
  if(question===flow || question.includes('rectifier')){
    const broken=await generateFigure(question,labels.join(', '),'',[],async()=>({nodes,edges:edges.slice(0,1)}));
    assert.equal(broken,null);
  }
});
