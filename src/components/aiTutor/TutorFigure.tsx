import {displayState,diagramCategory,visualPipeline} from '../../../supabase/functions/_shared/aiTutorIllustrationPolicy';
import {publicSource} from '../../../supabase/functions/_shared/aiTutorImageSources';
import type {OnlineDiagram} from '../../../supabase/functions/ai-tutor/educationalImages';
import {storedDiagramRequested} from '../../../supabase/functions/_shared/aiTutorVisuals';
import {locateEvidenceFigure, type EvidenceFigure} from '../../../supabase/functions/_shared/aiTutorFigureEvidence';
import {renderEvidenceFigure,recoverPdfRegion} from '../../services/aiTutor/pdfVisualExtractor';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { getTutorPdfSignedUrl, resolveTutorVisualUrls, type TutorMessage } from '../../services/aiTutor/aiTutorService';
import {renderGraph, type Figure} from '../../services/aiTutor/renderGraph';
const failure = 'The answer is ready, but a suitable diagram is unavailable. You can retry below.';
function creditUrl(value:string,host:string){
  try{
    const u=new URL(value);
    if(u.protocol==='https:' && u.hostname===host && !u.port && !u.username && !u.password)return u.href;
  }catch{ /* Untrusted saved metadata must not create executable links. */ }
  return undefined;
}
export type State = {pipeline?:number;method?:string;educationalSource?:string;online?:OnlineDiagram|null;failure?:string;question?:string;pdfFigure?:EvidenceFigure;originalUnavailable?:boolean;status?:string;citations?:TutorMessage['source_citations']; verification?:TutorMessage['verification_summary']; imagePath?:string; pending?: boolean; grounded?: boolean; documentId?: string; figure?: Figure; followUps?: string[]};
const pending = new Map<string, Promise<State>>();

export function TutorFigure({message,title,open,ask,save,pdfPath,documentId}:{documentId?:string;pdfPath?:string;save:(value:State)=>void;message:TutorMessage;title?:string;open:(page:number)=>void;ask:(q:string)=>void}) {
  const [state,setState] = useState<State>(() => {
    const saved: State = message.structured_diagram || {};
    if ((saved.pending || saved.status === 'failed') && !storedDiagramRequested(saved.question || '')) {
      return {status: 'not_required', followUps: saved.followUps};
    }
    return displayState(saved,true);
  });
  const fromHistory=useRef(Boolean(state.imagePath&&state.status==='ready'));
  const renewed=useRef(false);
  const online=state.online;
  const computed=['computed_svg','normalized_svg','verified_rewrite'].includes(state.method||'');
  const scientific=diagramCategory(state.question||'')==='illustration';
  const unavailable=scientific?'An accurate illustration could not be retrieved. Your written answer is still available.':failure;
  const evidence=useMemo(()=>{
    if(state.imagePath || state.online || state.figure || !documentId || state.documentId!==documentId)return;
    if(state.pdfFigure?.document_id===documentId)return state.pdfFigure;
    if(!state.question || !(state.pending || state.status==='failed'))return;
    return locateEvidenceFigure(documentId,state.question,(message.source_citations||[]).map(c=>({...c,content:c.excerpt})));
  },[documentId,state,message.source_citations]);
  const stored=message.source_visuals?.[0];
  const original = !state.imagePath && !online && !state.figure && documentId && stored?.document_id===documentId ? stored : undefined;
  const page=evidence?.page_number ?? original?.page_number;
  const printed=evidence?.printed_page ?? message.source_citations?.find(c=>c.page_number===page)?.printed_page;
  const [wholePage,setWholePage]=useState(false);
  const [loadingPage,setLoadingPage]=useState(false);
  const [src,setSrc] = useState('');
  const [zoom,setZoom] = useState(100);
  const [fullscreen,setFullscreen]=useState<'native'|'window'|null>(null);
  const viewport=useRef<HTMLDivElement>(null);
  const drag=useRef<{id:number;x:number;y:number;left:number;top:number}|null>(null);
  const center=useRef<{x:number;y:number}|null>(null);

  function changeZoom(next:number){
    const view=viewport.current;
    if(!view)return;
    // Keep the same point in view when zooming into a panned diagram.
    center.current=next<=100?null:{
      x:(view.scrollLeft+view.clientWidth/2)/view.scrollWidth,
      y:(view.scrollTop+view.clientHeight/2)/view.scrollHeight
    };
    setZoom(Math.max(50,Math.min(300,next)));
  }
  useLayoutEffect(()=>{
    const view=viewport.current;
    if(!view)return;
    const point=center.current;
    view.scrollLeft=point?point.x*view.scrollWidth-view.clientWidth/2:0;
    view.scrollTop=point?point.y*view.scrollHeight-view.clientHeight/2:0;
    center.current=null;
  },[zoom]);

  useEffect(()=>{
    const sync=()=>setFullscreen(frame.current&&document.fullscreenElement===frame.current?'native':null);
    document.addEventListener('fullscreenchange',sync);
    return ()=>document.removeEventListener('fullscreenchange',sync);
  },[]);
  useEffect(()=>{
    if(fullscreen!=='window')return;
    const previous=document.body.style.overflow;
    document.body.style.overflow='hidden';
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape')setFullscreen(null)};
    document.addEventListener('keydown',escape);
    return ()=>{
      document.body.style.overflow=previous;
      document.removeEventListener('keydown',escape);
    };
  },[fullscreen]);
  async function toggleFullscreen(){
    if(fullscreen==='window'){setFullscreen(null);return}
    if(!frame.current)return;
    if(document.fullscreenElement===frame.current){await document.exitFullscreen();return}
    if(frame.current?.requestFullscreen&&document.fullscreenEnabled){
      try{await frame.current.requestFullscreen();return}catch{/* Use the available window on mobile. */}
    }
    setFullscreen('window');
  }
  function failureMessage(reason?:string){
    if(reason==='unsupported_specification')return 'I could not verify a diagram for these exact values. Check the units, connections or function and try again.';
    if(reason==='low_relevance'&&!scientific)return 'The earlier image search did not match. Retry to build a structured diagram from this answer.';
    if(reason&&/^(?:plan_|invalid_|structured_|provider_.*failed|missing_required_fields|generation_failed)/.test(reason))return 'The diagram specification could not be verified. Retry to rebuild it. Your answer is still available.';
    if(reason==='all_sources_filtered')return 'Search results did not contain usable public image sources.';
    if(reason==='image_download_failed')return 'The matching images could not be downloaded or decoded.';
    if(reason==='relevance_validation_failed')return 'The available images could not be verified for this subject.';
    if(reason==='licensing_verification_failed'||reason==='unverified_license')return 'The original source did not confirm permission to reuse the image.';
    if(reason==='missing_creator'||reason==='missing_required_credit')return 'The source did not provide enough attribution information.';
    if(reason==='insufficient_metadata')return 'The source did not provide enough detail to verify the diagram.';
    if(reason==='low_relevance'||reason==='model_mismatch')return 'The images found did not match the requested subject.';
    if(reason==='language_mismatch')return 'A diagram with suitable English labels was unavailable.';
    if(reason==='invalid_raster_or_dimensions'||reason==='unsafe_mime')return 'The available images were unreadable or in an unsupported format.';
    if(reason==='provider_rate_limited')return 'The image service reached its request limit. Please retry later.';
    if(reason==='image_network_error')return 'The source image could not be downloaded.';
    if(reason?.startsWith('vision_'))return 'The image review could not confirm the diagram or its labels.';
    if(reason==='all_candidates_rejected')return 'The images found did not pass relevance, quality or licensing checks. Retry to search again.';
    if(reason==='no_search_results')return 'No suitable images were found. Try a more specific topic or retry the search.';
    if(reason==='provider_network_error')return 'The image search service was unavailable. Retry in a moment.';
    if(reason==='online_storage_failed')return 'An image was found but could not be saved. Please retry.';
    return unavailable;
  }
  const [error,setError] = useState(state.status==='failed'?failureMessage(state.failure):'');
  const [busy,setBusy] = useState(false);
  const frame = useRef<HTMLElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const requestId=useRef<string | undefined>(undefined);
  const attempted = useRef(false);
  const replacedBrokenImage=useRef(false);
  async function recover() {
    if(attempted.current) return;
    attempted.current=true;
    if(state.imagePath&&!renewed.current){
      renewed.current=true;
      const path=state.imagePath;
      const urls=await resolveTutorVisualUrls([path],true).catch(()=>null);
      if(urls?.[path]&&urls[path]!==src){attempted.current=false;setSrc(urls[path]);return}
    }
    if(state.figure&&!replacedBrokenImage.current){
      replacedBrokenImage.current=true;
      await generate(false,false,true);
      return;
    }
    if((online||state.imagePath) && !replacedBrokenImage.current){replacedBrokenImage.current=true;await generate(false,true,true);return;}
    try {
      if(evidence && pdfPath){
        setLoadingPage(true);
        const url=await getTutorPdfSignedUrl(pdfPath);
        if(!url)throw Error();
        const result=await renderEvidenceFigure(url,evidence.page_number,evidence.caption);
        setWholePage(result.wholePage);
        setSrc(result.url);
      } else if(original && pdfPath) {
        const {data}=await supabase.storage.from('ai-tutor-pdfs').download(pdfPath);
        if(!data) throw Error();
        setSrc(await recoverPdfRegion(data,original.page_number,original.bbox));
      } else if(!scientific && state.figure && state.imagePath) setSrc(await renderGraph(state.figure));
      else throw Error();
    } catch {
      if(page && state.status!=='failed' && state.question)await generate(true);
      else setError(unavailable);
    } finally {setLoadingPage(false)}
  }
  function report(category:string) {
    console.warn('ai_tutor_diagram',{request_id:requestId.current,stage:'frontend',rendering_status:'image_rendering_failed',error_category:category});
  }
  async function generate(originalUnavailable=false,findAnother=false,brokenImage=false) {
    setBusy(true);
    setError('');
    try {
      let job = pending.get(message.id);
      if(!job) {
        job = supabase.functions.invoke('ai-tutor',{body:{action:'regenerate_diagram',conversation_id:message.conversation_id,message_id:message.id,original_unavailable:originalUnavailable,find_another:findAnother,broken_image:brokenImage,retry_diagram:Boolean(error || state.figure || state.imagePath)}})
          .then(({data,error})=>{
            requestId.current=data?.request_id;
            if(error || !data?.structured_diagram){
              const status=error?.context?.status;
              report(status===504 || status===546?'edge_timeout':status===409?'revision_conflict':'edge_request_failed');
              throw Error();
            }
            if(data.structured_diagram.pipeline!==visualPipeline)console.warn('ai_tutor_diagram',{request_id:data.request_id,stage:'pipeline_version_mismatch',expected:visualPipeline});
            if(data.alternative_unavailable)throw Error('alternative_unavailable');
            return data.structured_diagram as State;
          })
          .finally(()=>pending.delete(message.id));
        pending.set(message.id,job);
      }
      const next = displayState(await job,false);
      attempted.current=false;
      fromHistory.current=false;
      renewed.current=false;
      save(next);
      if(next.status==="failed") setError(failureMessage(next.failure));
      else {setSrc("");setZoom(100)}
      setState(next);
    } catch (reason) {
      setError(reason instanceof Error && reason.message==='alternative_unavailable'
        ? 'No suitable alternative was found. The current illustration is still available.' : unavailable);
    }
    finally {setBusy(false)}
  }
  useEffect(()=>{if(state.pending && !page && (!state.documentId || documentId===state.documentId))void generate()},[documentId,state.pending,page]);
  useEffect(()=>{
    let active=true;
    const path=original?.storage_path || state.imagePath;
    if(evidence && !original){void recover();return;}
    const job=path ? resolveTutorVisualUrls([path]).then(urls=>urls[path])
      : state.figure ? renderGraph(state.figure) : null;
    job?.then(url=>{if(!url) throw Error(); if(active)setSrc(url)})
      .catch(reason=>{
        if(!active)return;
        if(state.figure)report(reason?.message==='Graph syntax'?'invalid_mermaid':
          reason?.message==='Invalid SVG'?'invalid_svg':'render_failure');
        void recover();
      });
    return ()=>{active=false};
  },[state.figure,state.imagePath,original,evidence,pdfPath]);
  async function png(copy:boolean) {
    try {
      const picture=img.current!;
      const credit=online?[online.title,online.author,online.attribution,online.sourceUrl,online.license+' '+online.licenseUrl]
        .filter((line,i,all)=>line&&all.indexOf(line)===i).flatMap(line=>line.match(/.{1,84}/g)||[]):[];
      const canvas=document.createElement('canvas');
      const w=picture.naturalWidth,h=picture.naturalHeight;
      const scale=Math.min(2,8192/w,(8192-credit.length*26)/h,Math.sqrt(15000000/(w*h)));
      if(!Number.isFinite(scale)||scale<=0)throw Error();
      canvas.width=Math.round(w*scale);
      const imageHeight=Math.round(h*scale);
      canvas.height=imageHeight+credit.length*26;
      const ctx=canvas.getContext('2d')!;
      ctx.fillStyle='white';
      ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(picture,0,0,canvas.width,imageHeight);
      ctx.fillStyle='#142e43';
      ctx.font='18px sans-serif';
      credit.forEach((line,i)=>ctx.fillText(line,12,imageHeight+20+i*26,canvas.width-24));
      if(copy) {
        const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject()));
        await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]);
      } else {
        const a=document.createElement('a');
        a.href=canvas.toDataURL();
        a.download='diagram.png';
        a.click();
      }
    } catch {setError('Image export unavailable.')}
  }
  const caption=online?.caption || evidence?.caption || original?.caption || original?.title || state.figure?.title || 'Diagram';
  return <>
    {(page || online || state.imagePath || state.figure || state.pending || state.status==="failed") && <figure ref={frame} className="my-4 min-w-0 max-w-full overflow-auto rounded-xl border bg-white p-4 text-sm text-slate-900"
      style={fullscreen?{position:'fixed',inset:0,zIndex:2147483647,margin:0,borderRadius:0,overflow:'auto',background:'white'}:undefined}>
      <strong>{online?.title || caption}</strong>
      {loadingPage && !busy && <p role="status">Rendering PDF page...</p>}
      {state.originalUnavailable && <p>The original PDF figure could not be displayed.</p>}
      {src && <>
        <div role="group" aria-label="Diagram zoom" className="my-2 flex flex-wrap items-center gap-1 text-indigo-700">
          <button type="button" aria-label="Zoom out" title="Zoom out" disabled={zoom===50}
            className="h-11 w-11 rounded-lg border text-xl disabled:opacity-40" onClick={()=>changeZoom(zoom-25)}>&minus;</button>
          <output aria-live="polite" className="w-14 text-center font-semibold tabular-nums">{zoom}%</output>
          <button type="button" aria-label="Zoom in" title="Zoom in" disabled={zoom===300}
            className="h-11 w-11 rounded-lg border text-xl disabled:opacity-40" onClick={()=>changeZoom(zoom+25)}>+</button>
          <button type="button" className="min-h-11 rounded-lg px-2 hover:bg-indigo-50" onClick={()=>{
            changeZoom(100);
            viewport.current?.scrollTo(0,0);
          }}>Reset Zoom</button>
          <button type="button" className="min-h-11 rounded-lg px-2 hover:bg-indigo-50" aria-pressed={!!fullscreen}
            onClick={()=>void toggleFullscreen()}>{fullscreen?'Exit fullscreen':'Fullscreen'}</button>
        </div>
        <div ref={viewport} role="region" aria-label="Scrollable diagram" tabIndex={0}
          style={{width:'100%',minWidth:0,overflow:'auto',maxHeight:fullscreen?'75dvh':'65dvh',
            scrollbarGutter:'stable',touchAction:'pan-x pan-y pinch-zoom',cursor:'grab'}}
          onPointerDown={event=>{
            if(event.pointerType==='touch'||event.button!==0||!event.isPrimary)return;
            const view=event.currentTarget;
            if(view.scrollWidth<=view.clientWidth&&view.scrollHeight<=view.clientHeight)return;
            view.setPointerCapture(event.pointerId);
            view.style.cursor='grabbing';
            drag.current={id:event.pointerId,x:event.clientX,y:event.clientY,left:view.scrollLeft,top:view.scrollTop};
          }}
          onPointerMove={event=>{
            const start=drag.current;
            if(!start||start.id!==event.pointerId)return;
            event.currentTarget.scrollLeft=start.left+start.x-event.clientX;
            event.currentTarget.scrollTop=start.top+start.y-event.clientY;
          }}
          onLostPointerCapture={event=>{
            if(event.pointerId===drag.current?.id){drag.current=null;event.currentTarget.style.cursor='grab'}
          }}>
          <div style={{width:zoom+'%',marginInline:'auto'}}>
            <img ref={img} draggable={false} crossOrigin="anonymous" src={src} alt={caption}
              style={{display:'block',width:'100%',height:'auto',maxHeight:'none',maxWidth:'none',objectFit:'contain',userSelect:'none'}}
              onLoad={()=>{
                if(fromHistory.current){
                  console.info('ai_tutor_diagram',{stage:'diagram_restored_from_history',external_api_calls_avoided:1});
                  fromHistory.current=false;
                }
                console.info('ai_tutor_diagram',{request_id:requestId.current,rendering_status:'loaded',
                  final_diagram_type:online?'online_image':page?'pdf':state.imagePath?'generated_image':'dynamic_diagram'});
              }}
              onError={()=>{
                report('image_decode_failure');
                setSrc('');
                if(!attempted.current)void recover();
                else setError(unavailable);
              }}/>
          </div>
        </div>
      </>}
      <figcaption className="my-2">{online ? <>
        <p>{caption}</p>
        {online.validation==='metadata' && <p className="text-xs">Selected using source metadata. Image contents have not been independently reviewed.</p>}
        <p>Online educational diagram &middot; Retrieved from {online.provider} &middot; {online.author}</p>
        {online.attribution!==online.author && <p>{online.attribution}</p>}
        <a className="underline" href={publicSource(online.sourceUrl)||undefined} target="_blank" rel="noopener noreferrer">View original on {online.sourceWebsite || 'Wikimedia Commons'}</a>
        {' / '}<a className="underline" href={creditUrl(online.licenseUrl,'creativecommons.org')} target="_blank" rel="noopener noreferrer">{online.license}</a>
        <p className="text-xs">Keep the author, source and license with any reuse.</p>
      </> : page ? <button onClick={()=>open(page)}>{title} &middot; {wholePage?'Original page':'Original figure'} &middot; Open PDF page {page}{printed?' - Printed page '+printed:''}</button> :
        computed?'Rendered from the requested specification.':
        state.method?.startsWith('answer_')?'Diagram derived from the written explanation.':
        (state.figure||state.imagePath) && (state.grounded ? 'AI-generated diagram based on uploaded PDF.' : state.documentId ? 'Insufficient PDF evidence. AI-generated supplementary diagram.' : 'AI-generated diagram.')}</figcaption>
      {state.figure?.scene && <dl className="my-3 grid gap-2 text-sm">
        {state.figure.scene.shapes.filter(part=>part.essential && part.note).map(part=>
          <div key={part.id}><dt className="font-semibold">{part.label}</dt><dd>{part.note}</dd></div>)}
      </dl>}
      {state.figure?.caption && <p>{state.figure.caption}</p>}
      {state.figure && !page && !computed && !state.method?.startsWith('answer_') && <p>AI-generated. Academic accuracy has not been independently verified.</p>}
      {state.imagePath && !online && <p>Automated checks cannot guarantee the technical accuracy of this illustration.</p>}
      {error && <p role="alert">{error}</p>}
      {error && state.status==='failed' && publicSource(state.educationalSource) &&
        <a className="underline" href={publicSource(state.educationalSource)} target="_blank" rel="noopener noreferrer">Review a related source (image reuse unverified)</a>}
      <div className="flex flex-wrap gap-3 text-indigo-700">
        {src && <>
          <button onClick={()=>png(false)}>PNG</button>
          {!page && !state.imagePath && <a href={src} download="diagram.svg">SVG</a>}
          {typeof ClipboardItem!=='undefined' && <button onClick={()=>png(true)}>Copy image</button>}
        </>}
        {(!page || error || state.question) && <button disabled={busy || loadingPage} onClick={()=>void generate(Boolean(page && error),Boolean(online || page))}>{busy?'Generating diagram...':error?'Retry diagram':online || page?'Find another diagram':'Regenerate diagram'}</button>}
      </div>
    </figure>}
    {state.followUps?.map(q=><button key={q} className="m-1 rounded-xl border px-3 py-2 text-left text-sm" onClick={()=>ask(q)}>{q}</button>)}
  </>;
}
