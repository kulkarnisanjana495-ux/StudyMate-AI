import {digest,type DiagramStore} from './diagramCache.ts';
import {localDiagram} from './localDiagram.ts';
import {renderingMethod,visualVersion} from '../_shared/aiTutorIllustrationPolicy.ts';
import {checkPlot,visualProfile,type SpatialFigure} from '../_shared/aiTutorSpatial.ts';
import {validateDiagramIndependently} from '../_shared/aiTutorDiagramPlanning.ts';
import {validateStrictDiagramJson,searchTreeLayout} from '../_shared/aiTutorDiagram.ts';

export type SavedSpec={figure:SpatialFigure;expires:number;method:string;createdAt?:string;version?:number;topic?:string;documentId?:string|null};
type Trace=(stage:string,details:Record<string,string|number|boolean>)=>void;
type Request={
  question:string;answer:string;owner:string;documentId?:string|null;evidence:string;retry:boolean;
  store:Pick<DiagramStore<SavedSpec>,'claim'|'finish'>;log:Trace;
  normalize?:(question:string)=>Promise<unknown>;
  plan:()=>Promise<SpatialFigure|null>;
};
export function normalizedSpecTopic(question:string){
  return question.normalize('NFC').toLowerCase().replace(/\b(?:for\s+)?\d+\s*marks?\b/g,'')
    .replace(/^(?:please\s+)?(?:draw|sketch|show|illustrate)(?: and explain)?\s+(?:(?:a|the|an|labelled|labeled|neat|diagram of) )*/,'')
    .replace(/[.!?]+$/,'').replace(/\s+/g,' ').trim();
}

function consistent(figure:SpatialFigure,req:Request){
  if(!Array.isArray(figure?.nodes)||!Array.isArray(figure?.edges))return false;
  if(figure.plot)return figure.validatedGraph===true&&visualProfile(req.question)==='plot'&&checkPlot(figure.plot)&&
    !/(?:\by|\bf\s*\(x\))\s*=/i.test(req.question);
  if(!figure?.validatedGraph||figure.scene||figure.plot||figure.circuit||figure.diagram_type==='biological')return false;
  const {nodes,edges}=figure;
  if(!validateStrictDiagramJson({nodes,edges}).ok)return false;
  if(figure.stackedLevels){
    const levels=answerLevels(req.question,req.answer);
    if(levels&&(levels.nodes.length!==nodes.length||levels.nodes.some((n,i)=>n.label.toLowerCase()!==nodes[i].label.toLowerCase())))return false;
  }
  if(figure.tree&&!searchTreeLayout(figure))return false;
  return validateDiagramIndependently({question:req.question,answerText:req.answer,spec:figure,
    pdfExcerpts:figure.evidenceUsed===false?'':req.evidence,hasPdf:!!req.evidence&&figure.evidenceUsed!==false}).passed;
}

// Reconstruct an explicitly enumerated hierarchy from the same answer the
// student sees. Preserve presentation order without inventing data flow.
export function answerLevels(question:string,answer:string):SpatialFigure|null{
  if(!['block','network','graph'].includes(visualProfile(question))||/(?:->|\u2192|\u2194)/.test(question))return null;
  const text=answer.replace(/[*_`]/g,'');
  const counts=['zero','one','two','three','four','five','six','seven','eight','nine','ten'];
  const header=/\b(\d{1,2}|two|three|four|five|six|seven|eight|nine|ten)[ -]+(?:abstraction |distinct |main |different |types of )?(layers?|tiers?|levels?|schemas?)\b/i;
  const match=header.exec(text)||header.exec(question);
  if(!match)return null;
  const count=Number(match[1])||counts.indexOf(match[1].toLowerCase());
  if(count<2||count>12)return null;
  const lines=text.split('\n').map(l=>l.trim().replace(/^(?:#+\s*|[-\u2022]\s*|\d+[.)]\s*)+/,''));
  const headings=lines.map(l=>l.match(/^([\p{L}\d][\p{L}\d &/()-]{0,42}?\s+(?:level|layer|schema|tier))\b/iu)?.[1]).filter((x):x is string=>!!x);
  const inline=lines.find(l=>header.test(l)&&l.includes(':'));
  const listed=inline?.split(':').at(-1)?.trim().replace(/[.;]$/,'').split(/,\s*(?:and )?|\s+and\s+/i)||[];
  const labels=headings.length===count?headings:listed;
  if(labels.length!==count||new Set(labels.map(t=>t.toLowerCase())).size!==count||
      labels.some(l=>!/^[-\p{L}\d][\p{L}\d &/()-]{0,44}$/u.test(l)))return null;
  return {id:crypto.randomUUID(),source:'ai_generated',title:normalizedSpecTopic(question).slice(0,90),
    layout:'layered',diagram_type:'layered',validatedGraph:true,stackedLevels:true,
    caption:'Levels in the order given in the explanation.',
    nodes:labels.map((label,i)=>({id:'n'+i,label,group:'levels'})),
    edges:labels.slice(1).map((_,i)=>({from:'n'+i,to:'n'+(i+1),label:'adjacent levels'}))};
}

// Only infer order from an explicit sequence in an explanation. An unordered
// collection of nouns does not establish a hierarchy or direction of flow.
export function answerSequence(question:string,answer:string){
  if(!['block','network','graph'].includes(visualProfile(question)))return null;
  for(const line of answer.split('\n')){
    const path=line.replace(/[*_\x60]/g,'').replace(/^.{0,55}:\s*/,'').trim();
    if(path.split(/->|\u2192/).length<3||/<-|[\u2190\u2194]/.test(path))continue;
    const graph=localDiagram('Draw '+path);
    if(!graph||graph.nodes.length<3||graph.edges.length!==graph.nodes.length-1)continue;
    graph.title=normalizedSpecTopic(question).slice(0,90)||'Directed connections';
    graph.diagram_type='architecture';
    graph.validatedGraph=true;
    return graph;
  }
  return null;
}

function normalizeSpecification(q:string){
  return q.replace(/\b(?:with|having) (?:a )?side lengths? (?:of )?/ig,'with sides ')
    .replace(/\b(?:r|radius)\s*[:=]/ig,'radius ')
    .replace(/\b(?:v|voltage)\s*=\s*(\d+(?:\.\d+)?)\s*v\b/ig,'$1 V')
    .replace(/\bR\d+\s*[:=]\s*/gi,'')
    .replace(/\b(\d+(?:\.\d+)?)\s*(?:and|,)\s*(\d+(?:\.\d+)?)\s+(ohms?)\b/i,'$1 $3 and $2 $3')
    .replace(/\b(?:sin|cos|ln|log|sqrt)\s+x\b/ig,s=>s.split(/\s/)[0]+'(x)')
    .replace(/[\u00d7\u22c5]/g,'*').replace(/\u00f7/g,'/');
}

function preservesInputs(question:string,figure:SpatialFigure){
  const q=normalizedSpecTopic(question);
  if(figure.tree){
    const keys=q.match(/-?\d+(?:\.\d+)?/g);
    if(keys&&(keys.length!==figure.nodes.length||keys.some(k=>!figure.nodes.some(n=>n.label===k))))return false;
  }
  if(!/(?:->|\u2192|\u2194)/.test(q))return true;
  // Never substitute a different graph for explicit student-specified links.
  const graph=localDiagram(question.replace(/\s*->\s*/g,' -> ').replace(/,\s*(?=[^,;]+->)/g,'; '));
  return !!graph&&graph.edges.length===figure.edges.length&&graph.edges.every(e=>{
    const name=(id:string)=>graph.nodes.find(n=>n.id===id)?.label;
    return figure.edges.some(link=>link.label===e.label&&
      figure.nodes.some(n=>n.id===link.from&&n.label===name(e.from))&&
      figure.nodes.some(n=>n.id===link.to&&n.label===name(e.to)));
  });
}

// The model may reorder instruction words and clarify syntax. It cannot supply
// new quantities, change polarity or turn an unsupported device into a resistor.
export function verifyRewrite(original:string,proposal:unknown,answer:string){
  if(typeof proposal!=='string'||proposal.length>500)return null;
  const clean=(s:string)=>normalizeSpecification(s).toLowerCase().replace(/\b(?:for )?\d+ marks?\b/g,'')
    .replace(/\b(?:please|draw|show|plot|sketch|generate|create|make|give|the|a|an|of|and|with|having|using|whose|is|are|has|have|in|me|as|equal|to|labelled|labeled|diagram|represent|graph|sides?|lengths?)\b/g,' ')
    .match(/\d+(?:\.\d+)?|[a-z]+|[^\s,.:!?]/g)||[];
  const a=clean(original),b=clean(proposal);
  if(!a.length||a.join('|')!==b.join('|')||renderingMethod(original)!==renderingMethod(proposal))return null;
  return localDiagram(proposal,answer);
}

export async function structuredDiagram(req:Request){
  const {store,owner,question,answer,log}=req;
  const method=renderingMethod(question,answer);
  if(method==='image')return null;
  // Exact inputs can only be rendered after independently checking their values.
  // Normalize common notation before asking for a structured interpretation.
  const exact=localDiagram(question,answer);
  if(exact){
    log('selected_rendering_method',{method:'computed_svg',external_api_call_count:0});
    return {figure:{...exact,evidenceUsed:false,validatedGraph:true},method:'computed_svg'};
  }
  const constrained=method==='geometry'||method==='specific'||method==='circuit'||
    method==='plot'&&/(?:\by|\bf\s*\(x\))\s*=/i.test(question);
  // Never share private graph labels, numerical inputs or PDF-derived specs.
  const key=await digest(JSON.stringify(['spec',visualVersion,owner,req.documentId||'',req.evidence,
    normalizedSpecTopic(question),method]));
  const lease=crypto.randomUUID(),start=Date.now();
  let items:SavedSpec[]|null=null;
  try{
    for(let delay=200;items===null;delay=Math.min(1800,delay*2)){
      try{items=await store.claim(key,lease)}catch{break}
      if(items!==null)break;
      if(delay===200)log('duplicate_request_prevented',{waiting:true});
      if(Date.now()-start>35000)throw Error('diagram_wait_timeout');
      await new Promise(done=>setTimeout(done,delay));
    }
    const cached=items?.[0];
    if(!req.retry&&cached&&(!cached.version||cached.version===visualVersion)&&cached.expires>Date.now()&&consistent(cached.figure,req)&&preservesInputs(question,cached.figure)){
      log('diagram_cache_hit',{type:'structured'});
      log('external_api_calls_avoided',{requests:1});
      return cached;
    }
    if(!req.retry&&cached){
      items?.splice(0);
      log('diagram_cache_invalidated',{reason:'expired_or_inconsistent_spec'});
    }
    log('diagram_cache_miss',{type:'structured'});
    const levels=method==='structured'?answerLevels(question,answer):null;
    const useLevels=levels&&consistent(levels,req);
    let figure:SpatialFigure|null=null;
    if(useLevels&&!req.retry)figure=levels;
    else if(constrained){
      log('fallback_method',{method:'normalize_specification',fallback_reason:'local_format_unsupported'});
      const normalized=normalizeSpecification(question);
      const repaired=localDiagram(normalized,answer);
      if(repaired)return {figure:{...repaired,evidenceUsed:false,validatedGraph:true},method:'normalized_svg'};
      if(req.normalize&&method!=='specific'&&question.length<=500){
        log('fallback_method',{method:'constrained_rewrite',fallback_reason:'unsupported_notation'});
        const proposal=await req.normalize(question).catch(()=>null);
        const checked=verifyRewrite(question,proposal,answer);
        if(checked)return {figure:{...checked,evidenceUsed:false,validatedGraph:true},method:'verified_rewrite'};
      }
      log('validation_failure',{reason:'unsupported_specification'});
      return null;
    }else{
      try{figure=await req.plan()}catch{log('validation_failure',{reason:'planner_unavailable'})}
      if(figure&&!consistent(figure,req)){
        log('validation_failure',{reason:'inconsistent_specification'});
        figure=null;
      }
    }
    let source=useLevels&&!req.retry?'answer_levels':'structured_plan';
    if(!figure&&useLevels){figure=levels;source='answer_levels'}
    if(!figure&&method==='structured'){
      log('fallback_method',{method:'answer_sequence',fallback_reason:'planner_failed'});
      const sequence=answerSequence(question,answer);
      if(sequence&&consistent(sequence,req)){figure=sequence;source='answer_sequence'}
    }
    if(!figure||figure.scene||figure.diagram_type==='biological')return null;
    if(!preservesInputs(question,figure)){
      log('validation_failure',{reason:'input_mismatch'});
      return null;
    }
    const result={topic:normalizedSpecTopic(question),version:visualVersion,documentId:req.documentId,createdAt:new Date().toISOString(),figure:{...figure,validatedGraph:true},expires:Date.now()+30*86400000,method:source};
    if(items)items.splice(0,items.length,result);
    return result;
  }finally{
    if(items){
      try{
        await store.finish(key,lease,items);
        if(items.length&&items[0].expires>=start+30*86400000)log('diagram_cache_saved',{type:'structured'});
      }catch{log('diagram_cache_write_failed',{saved:false})}
    }
  }
}
