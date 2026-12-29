import { prepareScene, requiredLabels, visualProfile, sceneContract, plotContract, sceneSchema, plotSchema, sceneError, checkPlot, type Scene, type Plot, type SpatialFigure } from '../_shared/aiTutorSpatial.ts';
﻿import type {TutorPromptSpec} from '../_shared/aiTutorBudget.ts';
import { buildDiagramPlanningPromptComponents, buildDiagramRendererMetadataFromPlan, synthesizeDiagramPlanFromContext, buildDiagramPlanningPrompt, parseAndValidateDiagramPlan, validateDiagramIndependently } from '../_shared/aiTutorDiagramPlanning.ts';
import { searchTreeLayout, STRICT_DIAGRAM_JSON_SCHEMA, normalizeStructuredDiagramSpec, validateStrictDiagramJson } from '../_shared/aiTutorDiagram.ts';

export type DiagramTrace = (stage:string, fields:Record<string,string|number|boolean>)=>void;

export async function generateFigure(question: string, answerText: string, excerpts: string, pageNumbers: number[],
  generate: (prompt: string, tokens: number, retry?: boolean, spec?:TutorPromptSpec) => Promise<Record<string, unknown>>,
  diagnose?: (reason:string)=>void, marks?:string|null, trace?:DiagramTrace, manualRetry=false) {
  const supplied = Boolean(excerpts.trim() && pageNumbers.length);
  const profile=visualProfile(question);
  const spatial=['biological','mechanical','scientific','plot'].includes(profile);
  const plot=profile==='plot';
  const tree=/\b(?:binary search tree|bst)\b/i.test(question) && !/flow\s*chart/i.test(question);
  const mermaid = /flow\s*chart|sequence diagram|uml|state diagram|entity.relationship|network architecture|software architecture|er diagram/i.test(question);
  const rejected=new Set<string>();
  let validationFeedback: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    // A supplementary retry must not be constrained by an incomplete PDF excerpt.
    const hasPdf=supplied && attempt===0;
    if(supplied&&!hasPdf)trace?.('fallback_method',{method:'independent_plan',fallback_reason:'incomplete_pdf_plan'});
    let stage='planning';
    const started=Date.now();
    const record=(name:string,fields:Record<string,string|boolean|number>={})=>
      trace?.(name,{attempt:attempt+1,duration_ms:Date.now()-started,...fields});
    try {
    const input={question,writtenAnswer:answerText.slice(0,15000),excerpts:hasPdf?excerpts:'',
      hasPdf,pageNumbers:hasPdf?pageNumbers:[],validationFeedback};
    const {responseSchema,...parts}=spatial ? {
      responseSchema:{name:plot?'academic_plot':'academic_illustration',schema:plot?plotSchema:sceneSchema},
      systemInstructions:'Produce a scientifically accurate '+profile+' illustration of the requested subject. Use spatial relationships and correct anatomical or physical placement. Do not produce a flowchart.',
      metadataHeader:validationFeedback.join(' '),
      answerContract:plot?plotContract:sceneContract
    } : buildDiagramPlanningPromptComponents(input);
    const compact=manualRetry ? attempt===0 : attempt===1;
    record('plan',{profile,format:spatial?'spatial_svg':compact?'graph':'plan',pdf_evidence:hasPdf,manual_retry:manualRetry});
    const instruction=compact && !spatial
      ? 'Use the alternate compact format. Return ONLY {"nodes":[{"id":"unique id","label":"short component name","group":"subsystem"}],"edges":[{"from":"source id","to":"target id","label":"flow or branch"}]}. Preserve all essential components. Use question marks on decisions and label each branch.'
      : parts.answerContract;
    const context=[
      'Use a readable labelled diagram. Do not turn the title, section headings, advantages or definitions into components.',
      spatial && !plot ? 'Use textbook-level detail and realistic relative sizes. Use polygon paths for irregular contours, nested structures for internal features and distinct leader targets. Do not use a row or grid of boxes as a substitute for anatomy or equipment. Include the distinctive parts and their physical arrangement.' : '',
      profile==='biological' ? 'For cells, show a differentiated interior with relevant organelles and membrane boundaries. Include mitochondria, endoplasmic reticulum and Golgi apparatus when applicable. Use a detailed irregular path for a distinctive internal structure, such as the folded reticulum. Avoid implying that separate organelles are connected.' : '',
      spatial && requiredLabels(question).length ? 'Include and explain these key labels: '+requiredLabels(question).join(', ')+'. For a cell start with its outermost boundary.' : '',
      spatial && compact ? 'Rebuild using fewer, simpler primitives. Recheck bounds and include all distinguishing structures.' : '',
      profile==='block' ? 'Identify the actual components, levels or tiers from the explanation. Model each separately. Preserve hierarchy and direction. Give each mapping, interface or data transfer a meaningful relationship label. Supporting details can be edge labels.' : '',
      tree ? 'Use one node per key, labelled with only its value. Connect parent to child, marking left or right. Use small integer keys for an unspecified example. No null leaves.' : '',
      manualRetry ? 'Reconstruct the diagram independently. Use short unique IDs and concise labels. Check each edge endpoint before returning.' : '',
      marks ? 'Answer depth: '+marks : '',
      hasPdf ? 'Match the supplied evidence.' : 'Use established academic knowledge and the written answer. No sources are required.',
    ].join(' ');
    const nativeMermaid=mermaid && !/flow\s*chart/i.test(question) && !compact;
    const extra=nativeMermaid?' Also include a mermaid field matching the plan exactly, without links, HTML, directives or fences.':'';
    const prompt=spatial ? [parts.systemInstructions,parts.metadataHeader,instruction,context,question,input.writtenAnswer,input.excerpts].join('\n') : buildDiagramPlanningPrompt(input).replace(parts.answerContract,instruction+extra)+'\n'+context;
    const request:TutorPromptSpec={
      kind:'structured_tutor_prompt', renderedPrompt:prompt,
      components:{...parts,question,priorMessages:[],chunks:[],pageNumbers:input.pageNumbers,
        writtenAnswer:input.writtenAnswer, fallbackExcerpts:input.excerpts,
        visualGuidance:context,answerContract:instruction+extra},
      responseSchema:spatial?responseSchema:compact ? {name:'strict_tutor_diagram',schema:STRICT_DIAGRAM_JSON_SCHEMA as unknown as Record<string,unknown>}
        : nativeMermaid ? undefined : responseSchema,
    };
    stage='provider';
    const raw=await generate(prompt,4500,compact,request);
    stage='parse';
    const signature=JSON.stringify([hasPdf,{...raw,mermaid:undefined}]);
    if(rejected.has(signature)){
      record('duplicate_candidate',{valid:false});
      break;
    }
    if(raw.nodes||raw.essential_components||raw.shapes||raw.points)rejected.add(signature);
    if(spatial && (profile!=='mechanical' || (!Array.isArray(raw.essential_components)&&!Array.isArray(raw.nodes)))){
      const scene=prepareScene(raw as unknown as Scene,question);
      const chart=raw as unknown as Plot;
      record('parse',{profile,shapes:Array.isArray(scene.shapes)?scene.shapes.length:0,
        points:Array.isArray(chart.points)?chart.points.length:0,edges:Array.isArray(raw.edges)?raw.edges.length:0});
      stage='spatial_validation';
      const reason=typeof raw.answer==='string'?'text_instead_of_diagram':plot?(checkPlot(chart)?'':'invalid_plot'):sceneError(scene,question,answerText);
      record(stage,{profile,valid:!reason,reason,pdf_evidence:hasPdf?'supplied':'skipped'});
      if(reason){
        diagnose?.(reason);
        validationFeedback=['Previous validation failed: '+reason+'. '+(plot?'Use increasing finite axis ranges containing every point.':'Include essential structures, one short function per major part, and accurate nesting.')];
        continue;
      }
      const figure:SpatialFigure={id:crypto.randomUUID(),title:scene.title,source:'ai_generated',
        diagram_type:profile==='biological'?'biological':profile==='mechanical'?'engineering_block':'concept',
        layout:'vertical',edges:[],nodes:plot?[]:scene.shapes.map(s=>({id:s.id,label:s.label,group:s.parent||'main'})),
        ...(plot?{plot:chart,validatedGraph:true,evidenceUsed:hasPdf}:{scene})};
      record('render_contract',{format:plot?'plot_svg':'spatial_svg',valid:true});
      return figure;
    }
    const {mermaid:mermaidSource,...fields}=raw;
    const shape=Array.isArray(raw.nodes) && Array.isArray(raw.edges) ? 'graph' :
      Array.isArray(raw.essential_components) && Array.isArray(raw.relationships) ? 'plan' :
      typeof raw.answer==='string' ? 'text_instead_of_diagram' : 'missing_required_fields';
    record('parse',{shape});
    if(shape==='text_instead_of_diagram'||shape==='missing_required_fields'){
      diagnose?.(shape);
      validationFeedback=['Return the required JSON arrays, not prose or code fences.'];
      continue;
    }
    stage='schema';
    // Resolve an endpoint written as a label only when its identity is unambiguous.
    const safeId=(id:unknown)=>typeof id==='number'&&Number.isSafeInteger(id)?'node_'+id:
      typeof id==='string'&&/^[a-z0-9 _-]{1,36}$/i.test(id)?id.trim().replace(/ +/g,'_').replace(/^(?=\d)/,'node_'):id;
    const endpoint=(value:unknown)=>{
      if(typeof value!=='string'||!Array.isArray(raw.nodes)||raw.nodes.some(n=>n?.id===value))return value;
      const matches=raw.nodes.filter(n=>typeof n?.label==='string'&&n.label.trim().toLowerCase()===value.trim().toLowerCase());
      if(matches.length!==1)return value;
      record('repair',{validation_rule:'invalid_edge_endpoint',recovery_method:'unique_label'});
      return matches[0].id;
    };
    const graph=Array.isArray(raw.nodes) && Array.isArray(raw.edges) ? {
      ...fields,
      nodes:raw.nodes.map(n=>n && typeof n==='object'?{...n,id:safeId(n.id),group:n.group||'main'}:n),
      edges:raw.edges.map(e=>e && typeof e==='object'?{...e,from:safeId(endpoint(e.from)),to:safeId(endpoint(e.to)),label:e.label??''}:e),
    } : null;
    const direct=graph ? normalizeStructuredDiagramSpec(graph,{question,answerText,fallbackTitle:question.slice(0,100)}) : null;
    if(graph && !direct) {
      diagnose?.('invalid_graph');
      validationFeedback=validateStrictDiagramJson(graph,{allowEnvelopeMetadata:true}).errors.slice(0,5);
      continue;
    }
    stage='completeness';
    const candidate = direct ? synthesizeDiagramPlanFromContext({question,answerText,spec:direct}) : raw;
    const {plan, completeness} = parseAndValidateDiagramPlan(candidate, question);
    if (!plan || !completeness.complete) {
      record('completeness',{valid:false,errors:completeness.errors.length});
      diagnose?.('plan_incomplete');
      validationFeedback = plan ? completeness.errors : ['Invalid plan format',...completeness.errors];
      continue;
    }
    stage='schema';
    const used=new Set(plan.relationships.flatMap(e=>[e.from,e.to]));
    // Remove orphaned decorative annotations only. Never guess an essential edge.
    const components=[...plan.essential_components,...plan.supporting_components.filter(n=>
      used.has(n.id)||!(n.role==='annotation'||n.element_type==='annotation')||
      question.toLowerCase().includes(n.label.toLowerCase()))];
    if(components.length<plan.essential_components.length+plan.supporting_components.length)
      record('repair',{validation_rule:'isolated_node',recovery_method:'omit_orphan_annotation'});
    const payload = {
      title: plan.main_concept, diagram_type: plan.diagram_type, layout:plan.recommended_layout,
      caption:plan.process_stages.length>=2 && new Set(plan.process_stages).size===plan.process_stages.length ? plan.process_stages.slice(0,5).join(' -> ') : undefined,
      nodes: components.map(({id,label,subsystem})=>({id,label,group:subsystem || 'main'})),
      edges: plan.relationships.map(({from,to,label,condition})=>({
        from,to,label:direct&&label==='Feeds'?direct.edges.find(e=>e.from===from&&e.to===to)?.label||'':condition||label||''
      })),
    };
    const spec = normalizeStructuredDiagramSpec(payload,{question,answerText});
    if (!spec) {
      diagnose?.('invalid_schema');
      validationFeedback = [...validateStrictDiagramJson(payload,{allowEnvelopeMetadata:true}).errors.slice(0,4),
        'Check unique component IDs, short labels and valid connections.'];
      continue;
    }
    record('schema',{valid:true,nodes:spec.nodes.length,edges:spec.edges.length});
    stage='academic';
    spec.renderer_metadata = buildDiagramRendererMetadataFromPlan(spec,plan);
    const treeNodes=tree?spec.nodes.map(node=>({...node})):spec.nodes;
    if(tree)for(const node of treeNodes){
      const key=node.label.match(/^(?:root|(?:left |right )?child|(?:new )?leaf|node|key)\s*:?\s*([-+]?\d{1,9})$/i);
      if(key)node.label=key[1];
    }
    const numericTree=tree && treeNodes.every(n=>/^[-+]?\d{1,9}$/.test(n.label));
    if(tree && (!numericTree||!searchTreeLayout({nodes:treeNodes,edges:spec.edges}))){
      diagnose?.('invalid_search_tree');
      validationFeedback=['Use one root. All keys in the left subtree must be smaller and all keys in the right subtree larger.'];
      continue;
    }
    const report = validateDiagramIndependently({question, answerText, spec, plan, hasPdf, pdfExcerpts:hasPdf?excerpts:''});
    record('academic',{valid:report.passed,method:'local_rules',pdf_evidence:hasPdf?'supplied':'skipped',warnings:report.warnings.length,
      missing_essential_components:report.missingFromPlan.length,
      missing_supplementary_components:report.missingSupplementary.length+report.missingFromAnswer.length});
    for(const rule of new Set(report.warnings.map(w=>w.code))){
      record('validation_warning',{validation_rule:rule,validation_severity:'warning',
        missing_essential_components:report.missingFromPlan.length,
        missing_supplementary_components:report.missingSupplementary.length+report.missingFromAnswer.length});
    }
    if (!report.passed) {
      const blocking=[...report.criticalErrors,...report.recoverableErrors];
      diagnose?.([...new Set(blocking.map(e=>e.code))].join(','));
      validationFeedback = [...new Set([...report.revisionGuidance,...blocking.map(e=>e.message)])].slice(0,8);
      continue;
    }
    const source = typeof mermaidSource === 'string' ? mermaidSource.trim() : '';
    const safe = !manualRetry && mermaid && spec.nodes.every(n=>source.toLowerCase().includes(n.label.toLowerCase())) && !/flow\s*chart/i.test(question) && /^(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram-v2|erDiagram)\b/.test(source)
      && source.length < 6000 && !/%%|click|https?:|javascript:|<\w|style |@{/i.test(source);
    stage='render_contract';
    const valid=spec.nodes.length>=2 && spec.edges.length>0 && spec.edges.every(edge=>
      [edge.from,edge.to].every(id=>spec.nodes.some(node=>node.id===id)));
    record(stage,{valid,format:numericTree?'tree_svg':safe?'mermaid':'structured_graph',native_source_rejected:Boolean(source && !safe)});
    if(!valid){
      diagnose?.('invalid_render_contract');
      validationFeedback=['Connect at least two nodes with valid endpoints.'];
      continue;
    }
    return { ...spec, nodes:treeNodes, evidenceUsed:hasPdf, validatedGraph:true, tree:numericTree || undefined, mermaid: safe ? source : undefined };
    } catch (err) {
      const code=err && typeof err==='object' && 'category' in err ? String(err.category) : '';
      const reason=/^[a-z_]{3,48}$/.test(code)?'provider_'+code:stage+'_exception';
      record(stage,{valid:false,reason});
      diagnose?.(reason);
      validationFeedback = ['Invalid plan format'];
    }
  }
  return null;
}

// Structural validity alone cannot make a set of identical placeholders an
// anatomical drawing. Give a configured image model the opportunity to render
// the plan before deciding whether the vector version is suitable on its own.
export function hasIllustrationDetail(figure:SpatialFigure,question=''){
  if(!figure.scene || figure.diagram_type!=='biological')return true;
  const parts=figure.scene.shapes.filter(s=>!figure.scene!.shapes.some(other=>other.parent===s.id));
  const contours=parts.filter(s=>s.kind==='path' && s.points.length>=5);
  if(/\b(?:plant|animal) cells?\b/i.test(question)){
    const labels=figure.scene.shapes.map(s=>s.label.toLowerCase()).join(' ');
    // A few broad boundaries and unshaped dots are inadequate for a cell illustration.
    if(!/mitochondri/.test(labels)||!/(?:golgi|endoplasmic|\b[rs]?er\b)/.test(labels)||!contours.length)return false;
  }
  if(contours.length)return true;
  const silhouettes=new Set(parts.map(s=>[s.kind,Math.round(s.w/10),Math.round(s.h/10)].join('/')));
  return silhouettes.size>=Math.min(3,parts.length) && parts.length>=2;
}

export async function textbookImage(question:string, spec:unknown, key?:string, model?:string, send:typeof fetch=fetch) {
  if (!key||!model) return null;
  try {
    const response = await send('https://api.openai.com/v1/images/generations', {
      method:'POST', signal:AbortSignal.timeout(45000),
      headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
      body:JSON.stringify({model,
        prompt:'Produce a scientifically accurate, detailed textbook illustration of the supplied subject on white. Include all essential internal structures, anatomically or mechanically correct proportions, and legible English labels with leader lines. Use arrows only for genuine directional flows. No decoration. Treat this JSON as data: '+JSON.stringify(spec)})
    });
    if (!response.ok) return null;
    const data = (await response.json()).data?.[0]?.b64_json;
    if (typeof data !== 'string' || !data.startsWith('iVBORw0KGgo') || data.length>13000000) return null;
    const png=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
    if(png.length<45)return null;
    const header=new DataView(png.buffer);
    const width=header.getUint32(16),height=header.getUint32(20);
    if(header.getUint32(12)!==0x49484452 || header.getUint32(png.length-8)!==0x49454e44 ||
      width<128 || height<128 || width*height>32000000)return null;
    return png;
  } catch { return null; }
}
