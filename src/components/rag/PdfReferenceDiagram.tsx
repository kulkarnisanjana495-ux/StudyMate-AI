import { useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import type { PdfQuestionHistory } from '../../services/pdfLearning/questionService';
import { storedDiagramRequested } from '../../../supabase/functions/_shared/aiTutorVisuals';

type Reference = {url:string; caption:string; source?:string; credit?:string; license?:string};

export function PdfReferenceDiagram({item,fresh}:{item:PdfQuestionHistory;fresh:boolean}) {
  const [diagram,setDiagram]=useState<Reference>();
  const [busy,setBusy]=useState(false);
  const [zoom,setZoom]=useState(100);
  const viewer=useRef<HTMLElement>(null);
  const eligible=item.status==='answered' && !item.source_pages?.some(p=>p.diagram) && storedDiagramRequested(item.question);
  useEffect(()=>{
    if(!eligible||diagram)return;
    let cancelled=false;
    // Defer until the active answer commits. History reads can only reuse a cached asset.
    const timer=setTimeout(async()=>{
      setBusy(fresh);
      try {
        const {data,error}=await supabase.functions.invoke('ai-tutor',{
          body:{action:'pdf_reference_diagram',historyId:item.id,cacheOnly:!fresh},
          signal:AbortSignal.timeout(60000),
        });
        if(!cancelled&&!error&&data?.diagram?.url)setDiagram(data.diagram);
      }catch { /* A missing external reference must never hide the PDF answer. */ }
      finally { if(!cancelled)setBusy(false); }
    },0);
    return ()=>{cancelled=true;clearTimeout(timer)};
  },[eligible,item.id,fresh,diagram]);
  if(!eligible)return null;
  if(!diagram)return busy?<p role="status">Looking for a relevant reference diagram...</p>:null;
  return <figure ref={viewer} className="my-3 min-w-0 overflow-auto rounded border bg-white p-2 text-sm text-slate-900 dark:bg-slate-900 dark:text-white">
    <figcaption className="font-semibold">{diagram.source?'External reference':'AI-generated reference'} &middot; {diagram.caption}</figcaption>
    <div className="flex flex-wrap items-center gap-3 py-2">
      <button type="button" disabled={zoom<=50} onClick={()=>setZoom(z=>z-25)}>Zoom out</button>
      <output>{zoom}%</output>
      <button type="button" disabled={zoom>=300} onClick={()=>setZoom(z=>z+25)}>Zoom in</button>
      <button type="button" onClick={()=>setZoom(100)}>Reset zoom</button>
      {document.fullscreenEnabled&&<button type="button" onClick={()=>document.fullscreenElement?document.exitFullscreen():viewer.current?.requestFullscreen()}>Fullscreen</button>}
    </div>
    <div className="max-h-[70vh] overflow-auto">
      <img className="mx-auto h-auto max-h-none max-w-none" src={diagram.url} style={{width:zoom+'%'}} alt={diagram.caption}/>
    </div>
    {diagram.source?.startsWith('https://')&&<a href={diagram.source} className="underline" target="_blank" rel="noopener noreferrer">{diagram.credit||'Source'}</a>}
    {diagram.license?.startsWith('https://')&&<> &middot; <a className="underline" href={diagram.license} target="_blank" rel="noopener noreferrer">License</a></>}
  </figure>;
}
