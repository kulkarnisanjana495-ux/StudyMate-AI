import type {StructuredTutorDiagramSpec} from './aiTutorDiagram.ts';

export function visualProfile(question:string) {
  const q=question.normalize('NFKC').toLowerCase().replace(/\s+/g,' ');
  if (/\b(?:plot|graph of|coordinate graph|(?:sine|cosine|sinusoidal) wave|parabola)\b|\b(?:y|f\(x\))\s*=/.test(q))return 'plot';
  if (/\b(flow[ -]*chart|algorithm|process diagram)\b/.test(q)) return 'flowchart';
  if (/\b(block diagram|architect(?:ure|uer|ur)|architechture|archtecture|archetecture|layered model|schema (?:model|approach|design)|tiered system|concept map|dependency diagram|mind map|component diagram)\b/.test(q)) return 'block';
  if (/\b(circuit|rectifier|(?:and|or|not|nand|nor|xor|xnor|logic) gate|flip[ -]?flop|mux|multiplexer|demultiplexer|logic schematic)\b/.test(q)) return 'circuit';
  if (/\b(uml|sequence diagram|e[ -]?r diagram|entity[ -]relationship|class diagram|use case diagram)\b/.test(q)) return 'uml';
  if (/\b(network|topology|osi model|tcp\/ip)\b/.test(q)) return 'network';
  if (/\b(tree|linked list|stack|queue|data structure|bst)\b/.test(q)) return 'data_structure';
  if (/\b(plant cells?|animal cells?|bacterial cells?|eukaryotic cells?|prokaryotic cells?|cell structure|organelles?|nucleus|neuron|heart|kidney|nephron|lungs?|brain|leaf|flower|anatomy|mitochondria|chloroplast|human eye|digestive system|biological illustration)\b/.test(q)) return 'biological';
  if (/\b(impinger|cyclone separator|engine|turbine|apparatus|mechanical|piston|gearbox|pump|compressor)\b/.test(q)) return 'mechanical';
  if (/\b(cross[- ]section|scientific illustration|labelled sketch|labeled sketch|microscope|volcano|laboratory setup)\b/.test(q)) return 'scientific';
  return 'graph';
}

export function scientificTerms(text:string) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g,' ')
    .replace(/\b(plasma membrane|plasmalemma|cell membranes?)\b/g,'cell membrane')
    .replace(/\b(nuclei|cell nucleus)\b/g,'nucleus')
    .replace(/\bmitochondrion\b/g,'mitochondria')
    .replace(/\b(golgi body|golgi bodies|golgi complex)\b/g,'golgi apparatus')
    .replace(/\b(rer|rough er)\b/g,'rough endoplasmic reticulum')
    .replace(/\b(ser|smooth er)\b/g,'smooth endoplasmic reticulum')
    .replace(/\ber\b/g,'endoplasmic reticulum')
    .replace(/\b(cell body|perikaryon)\b/g,'soma')
    .replace(/\b([a-z]{3,}[^siu ])s\b/g,'$1').trim();
}

const kinds=['ellipse','circle','rect','roundRect','path'];
type Point={x:number;y:number};
type Shape=Point & {id:string;label:string;kind:string;w:number;h:number;parent:string;color:string;
  essential:boolean;note:string;points:Point[]};
export type Scene={title:string;shapes:Shape[]};
export type Plot={title:string;xLabel:string;yLabel:string;xMin:number;xMax:number;yMin:number;yMax:number;points:Point[]};
export type ResistorNetwork={parallel:boolean;volts:number;resistance:number[]};
export type SpatialFigure=StructuredTutorDiagramSpec & {evidenceUsed?:boolean;symbol?:{kind:'mux';inputs:number}|{kind:'gate';gate:string;inputs:number}|{kind:'diode';volts:number}|{kind:'circle';radius:number;unit:string};scene?:Scene;plot?:Plot;circuit?:ResistorNetwork;triangle?:{sides:number[];unit:string};tree?:boolean;mermaid?:string;stackedLevels?:boolean;validatedGraph?:boolean};

const str={type:'string'},num={type:'number'};
function object(properties:Record<string,unknown>){
  return {type:'object',additionalProperties:false,required:Object.keys(properties),properties};
}
const points={type:'array',items:object({x:num,y:num})};
export const sceneSchema=object({title:str,shapes:{type:'array',items:object({
  id:str,label:str,kind:{type:'string',enum:kinds},x:num,y:num,w:num,h:num,parent:str,
  color:str,essential:{type:'boolean'},note:str,points
})}});
export const plotSchema=object({title:str,xLabel:str,yLabel:str,xMin:num,xMax:num,yMin:num,yMax:num,points});
export const sceneContract='Return JSON {title,shapes:[{id,label,kind,x,y,w,h,parent,color,essential,note,points}]}. Use unique alphanumeric ids. Position each shape by top-left x,y and positive width w,height in a 600 by 600 canvas. Use ellipse, circle (equal dimensions), rect, roundRect or path. For path supply polygon points [{x,y},...] as percentages 0..100 inside its bounds, otherwise []. Use #RRGGBB pastel colors. Give the containing shape id in parent or empty string for roots. Put parents first and children entirely inside. Use a common outer boundary for cells. Label each part succinctly (max 32 characters). Mark key structures essential=true and optional labels false. Include a short accurate function in note for each essential part. No arrows, graph edges, SVG markup or text coordinates. Use at most 20 shapes.';
export const plotContract='Return JSON {title,xLabel,yLabel,xMin,xMax,yMin,yMax,points:[{x,y}]}. Use increasing finite axis ranges and 2 to 200 actual ordered samples inside these ranges.';

const label=(s:unknown,max=60)=>typeof s==='string' && s.trim().length>0 && s.length<=max && !/[<>\x00-\x1f]/.test(s);
const finite=(n:number)=>Number.isFinite(n) && Math.abs(n)<=1e12;
function inRange(p:Point,x:number,y:number,w:number,h:number){
  return p && finite(p.x)&&finite(p.y)&&p.x>=x&&p.y>=y&&p.x<=x+w&&p.y<=y+h;
}
export function checkPlot(p:Plot){
  return !!p && label(p.title) && label(p.xLabel,30)&&label(p.yLabel,30) &&
    [p.xMin,p.xMax,p.yMin,p.yMax].every(finite) && p.xMax>p.xMin && p.yMax>p.yMin &&
    Array.isArray(p.points)&&p.points.length>=2&&p.points.length<=200 &&
    p.points.every(t=>inRange(t,p.xMin,p.yMin,p.xMax-p.xMin,p.yMax-p.yMin)) &&
    p.points.some(t=>t.x!==p.points[0].x||t.y!==p.points[0].y);
}

export function requiredLabels(question:string) {
  const labels=/\b(?:plant|animal) cells?\b/i.test(question)?['cell membrane','nucleus','cytoplasm']:[];
  if(/\bplant cells?\b/i.test(question))labels.push('cell wall','vacuole','chloroplast');
  if(/\bneuron\b/i.test(question))labels.push('axon','dendrite','soma');
  if(/\bhuman heart\b/i.test(question))labels.push('left atrium','right atrium','left ventricle','right ventricle');
  return labels;
}

// Reorder parent-first without inventing relationships. Unknown parents and cycles
// are left for validation. Use the same canonical labels for plan and prose.
export function prepareScene(scene:Scene,question:string):Scene {
  if(!Array.isArray(scene.shapes)||scene.shapes.length>20||scene.shapes.some(s=>!s||typeof s.label!=='string'))return scene;
  const required=requiredLabels(question);
  const remaining=scene.shapes.slice();
  const shapes:Shape[]=[];
  while(remaining.length){
    const index=remaining.findIndex(s=>!s.parent||shapes.some(p=>p.id===s.parent));
    if(index<0)return scene;
    const [part]=remaining.splice(index,1);
    const term=' '+scientificTerms(part.label)+' ';
    shapes.push({...part,essential:required.some(key=>term.includes(' '+key+' '))||part.essential});
  }
  return {title:scene.title,shapes};
}

export function sceneError(scene:Scene,question='',answer=''):string {
  if(!scene || !label(scene.title)||!Array.isArray(scene.shapes)||scene.shapes.length<2||scene.shapes.length>20)return 'invalid_scene';
  const byId=new Map<string,Shape>();
  const labels=new Set<string>();
  const cell=/\b(?:plant|animal) cells?\b/i.test(question);
  const prose=' '+scientificTerms(answer)+' ';
  for(const s of scene.shapes){
    if(!s||typeof s.id!=='string'||!/^[\w-]{1,40}$/.test(s.id)||byId.has(s.id)||!label(s.label,32)||
      !kinds.includes(s.kind)||typeof s.parent!=='string'||typeof s.essential!=='boolean'||
      typeof s.color!=='string'||!/^#[\da-f]{6}$/i.test(s.color)||typeof s.note!=='string'||(s.note&&!label(s.note,180)))return 'invalid_shape';
    if(!inRange(s,0,0,600,600)||!finite(s.w)||!finite(s.h)||s.w<3||s.h<3||s.x+s.w>600||s.y+s.h>600||
      (s.kind==='circle'&&s.w!==s.h))return 'invalid_bounds';
    if(!Array.isArray(s.points)||s.points.length>60||(s.kind==='path' ?
      s.points.length<3||!s.points.every(p=>inRange(p,0,0,100,100)):s.points.length!==0))return 'invalid_path';
    const parent=byId.get(s.parent);
    if(s.parent && (!parent||!inRange(s,parent.x,parent.y,parent.w,parent.h)||
        !inRange({x:s.x+s.w,y:s.y+s.h},parent.x,parent.y,parent.w,parent.h)))return 'invalid_containment';
    if(cell && !parent && byId.size)return 'missing_cell_boundary';
    if(parent && (parent.kind==='circle'||parent.kind==='ellipse') &&
      ((s.x+s.w/2-parent.x-parent.w/2)/(parent.w/2))**2+((s.y+s.h/2-parent.y-parent.h/2)/(parent.h/2))**2>1)return 'invalid_containment';
    if([...byId.values()].some(p=>p.x===s.x&&p.y===s.y&&p.w===s.w&&p.h===s.h))return 'hidden_shape';
    byId.set(s.id,s);
    const term=scientificTerms(s.label);
    if(!term)return 'invalid_label';
    labels.add(term);
    if(['no ','without ','without a ','lack ','lack a ','does not have ','does not have a ','does not contain ','does not contain a ','absence of '].some(prefix=>prose.includes(' '+prefix+term+' ')))return 'explanation_contradiction';
    if(question && (s.essential||requiredLabels(question).includes(term)) && !prose.includes(' '+term+' ') && !s.note.trim())return 'missing_essential_explanation';
  }
  if(labels.size<2||!scene.shapes.some(s=>s.essential))return 'missing_essential_component';
  const has=(term:string)=>[...labels].some(l=>(' '+l+' ').includes(' '+term+' '));
  const essential=requiredLabels(question);
  if(/\banimal cells?\b/i.test(question)&&(has('cell wall')||has('chloroplast')))return 'incompatible_structure';
  if(cell && !scientificTerms(scene.shapes[0].label).includes(/plant cells?/i.test(question)?'cell wall':'cell membrane'))return 'missing_cell_boundary';
  if(essential.some(t=>!has(t)))return 'missing_essential_component';
  return '';
}
