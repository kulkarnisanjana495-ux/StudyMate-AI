import {visualProfile} from './aiTutorSpatial.ts';
import {storedDiagramRequested} from './aiTutorVisuals.ts';

// Shared by the Edge Function and history renderer. Only graph-oriented
// requests may reach the vector renderer. Unknown subjects fail closed.
export const visualVersion=2;
export const visualPipeline=3;
export function diagramCategory(question:string,answer=''){
  const q=question.normalize('NFKC').toLowerCase().replace(/\s+/g,' ');
  const profile=visualProfile(q);
  if(['flowchart','uml','data_structure','plot'].includes(profile))return 'dynamic';
  if(/\b(block diagram|logic gate|circuit|electrical schematic|network diagram|computer architecture|sequence diagram|state diagram|mind map|relationship diagram|process diagram)\b/.test(q))return 'technical';
  if(['biological','mechanical','scientific'].includes(profile)||
    /\b(cells?|organs?|tissues?|anatom\w*|biolog\w*|digestive|respiratory|circulatory|skeletal|muscular|nervous|human|bacteri\w*|plant|animal|botan\w*|lungs?|spinal|skeleton|laboratory|equipment|machinery|devices?|instrument|apparatus|cross.section|cutaway)\b/.test(q))return 'illustration';
  if(['block','network','circuit'].includes(profile)||
    /\b(signal (?:chain|path)|protocol|schematic|diagram of a computer|data flow|pipeline|flow diagram|hierarchy|control system|logic|topology|stack|entity relationship|timeline|venn diagram|state machine|class diagram|dbms|cpu|mathematical|number line)\b/.test(q))return 'technical';
  if(/\b(?:conceptual|dependency|state transition|workflow|hierarchy|pipeline|schema diagram|module diagram|layered|lifecycle|life cycle stages)\b/.test(q)||/(?:->|\u2192)/.test(q))return 'technical';
  if(/\b(?:components?|modules?|layers?|tiers?|entities|services)\b/i.test(answer)&&
     /\b(?:depends on|communicates with|maps? to|sends? to|passes? to|connected to|interfaces? with)\b|(?:->|\u2192)/i.test(answer))return 'technical';
  return 'illustration';
}

export function renderingMethod(question:string,answer=''){
  const category=diagramCategory(question,answer);
  const profile=visualProfile(question);
  if(profile==='plot')return 'plot';
  if(/\b(?:triangle|circle|rectangle|polygon|geometric construction)\b/i.test(question)&&
    /\b(?:radius|diameter|sides?|equilateral|isosceles|angles?|vertices|length|width)\b/i.test(question))return 'geometry';
  if(profile==='circuit'&&!/\b(?:block|flowchart)\b/i.test(question)){
    if(/\b\d+\s*(?:-?to-?|:)\s*1\s+(?:multiplexer|mux)\b/i.test(question))return 'circuit';
    if(/\b(?:and|or|nand|nor|xor|xnor|not)\s+(?:logic\s+)?gate\b/i.test(question))return 'circuit';
    if(/\d+(?:\.\d+)?\s*(?:[km]?(?:ohms?|hz|farads?|volts?|amps?|v|a|f)\b|\u03a9)|\b(?:custom|given|using|connect|series|parallel)\b/i.test(question))return 'circuit';
    return 'image';
  }
  if(category==='illustration'&&/\b(?:custom|student.s own|given (?:values|dimensions|points)|using the following)\b|\d+(?:\.\d+)?\s*(?:cm|mm|km|kg|kpa|rpm|volts?|watts?|hz|mhz)\b/i.test(question))return 'specific';
  return category==='illustration'?'image':'structured';
}

// Only general, non-personalized system overviews can use a reference
// illustration after structured planning fails. Never search for exact inputs.
export function referenceFallback(question:string,answer=''){
  const q=question.replace(/\b(?:for )?\d+ marks?\b/ig,'');
  return storedDiagramRequested(q)&&renderingMethod(q,answer)==='structured'&&
    ['network','block'].includes(visualProfile(q))&&
    !/[0-9;:=<>\u2192\u2194]|\b(?:using|custom|connect|given|including|include|specified|must|labels for|with (?!a (?:neat )?diagram)|my|our|pdf|according to)\b/i.test(q);
}

type Saved={pipeline?:number;question?:string;online?:unknown;imagePath?:string;figure?:{validatedGraph?:boolean;scene?:unknown;diagram_type?:string;title?:string};status?:string;pending?:boolean;visualVersion?:number};
export function obsoleteIllustration(state:Saved){
  if(!state.figure||state.online||state.imagePath)return false;
  return !!state.figure.scene || state.figure.diagram_type==='biological' ||
    (!state.figure.validatedGraph&&diagramCategory(state.question||state.figure.title||'')==='illustration');
}
export function displayState<T extends Saved>(state:T,initial:boolean):T{
  if(initial&&state.status==='failed'&&(state.pipeline??0)<visualPipeline&&
    storedDiagramRequested(state.question||'')&&!state.imagePath&&!state.figure){
    return {...state,pending:true,status:'generating'};
  }
  if(!obsoleteIllustration(state))return state;
  const explicit=storedDiagramRequested(state.question||'');
  const retry=initial && explicit && state.visualVersion!==visualVersion;
  return {...state,figure:undefined,pending:retry,status:retry?'generating':explicit?'failed':'not_required',
    failure:explicit?'illustration_unavailable':undefined};
}
