import {analysisScale,readLayouts} from '../../../server/pdfLearning/figureLayout';
import {analyzeFigurePage,chooseFigures,extractionVersion,pixelBox} from '../../../server/pdfLearning/figureRegions';
import { useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { PDF_BUCKET, openPdfSourcePage, type PdfDocument } from '../../services/pdfLearning/pdfLearningService';
import type { PdfQuestionHistory } from '../../services/pdfLearning/questionService';
import { validateDiagramBox } from '../../../server/pdfLearning/answerFormat';

type Share={token:string;version:number};
type DiagramTurn=Pick<PdfQuestionHistory,'id'|'document_id'|'source_pages'>;
export function PdfOriginalDiagram({item, document,share}: {share?:Share;item:DiagramTurn; document: PdfDocument | null}) {
  return <>{item.source_pages?.filter(s=>s.diagram).map(source=>
    <OriginalPage share={share} key={item.id+'-'+source.page} item={item} document={document} source={source}/>
  )}</>;
}

function OriginalPage({item,document,source,share}:{share?:Share;item:DiagramTurn;document:PdfDocument|null;source:PdfQuestionHistory['source_pages'][number]}) {
  const page = source?.page;
  const saved = validateDiagramBox(source?.diagram?.box);
  const version=source.diagram?.version;
  const figure=source.diagram?.figure;
  const [box,setBox]=useState(saved);
  const asset=share && source.diagram?.asset;
  const path = document?.id === item.document_id ? document?.storage_path : undefined;
  const preview=useRef<HTMLDialogElement>(null);
  const [feedback,setFeedback]=useState('');
  const [zoom,setZoom] = useState(100);
  const [image, setImage] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    setImage(''); setError('');
    if (!page || (!path && !asset)) return;
    let cancelled = false;
    let destroy: (() => Promise<void>) | undefined;
    void (async () => {
      try {
        if(asset && share){
          const {data,error}=await supabase.rpc('read_pdf_figure',{p_token:share.token,p_version:share.version,p_asset:asset});
          if(error||typeof data!=='string'||!data.startsWith('iVBORw0KGgo'))throw new Error('Figure unavailable');
          if(!cancelled)setImage('data:image/png;base64,'+data);
          return;
        }
        if(!path)return;
        const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
        const worker = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url');
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
        const {data, error} = await supabase.storage.from(PDF_BUCKET).download(path);
        if (error || !data) throw new Error('PDF unavailable');
        if (cancelled) return;
        const task = pdfjs.getDocument({data: new Uint8Array(await data.arrayBuffer())});
        destroy = () => task.destroy();
        const pdf = await task.promise;
        if (cancelled) return;
        // Revalidate legacy boxes in memory only, using the authorized source.
        let resolved=saved;
        if(saved && (version??0)<extractionVersion){
          try{
            const rows=await readLayouts(pdf,[page-1,page,page+1].filter(n=>n>=1&&n<=pdf.numPages));
            const sourcePage=await pdf.getPage(page);
            const scale=analysisScale(sourcePage.getViewport({scale:1}));
            const viewport=sourcePage.getViewport({scale});
            const canvas=window.document.createElement('canvas');
            canvas.width=Math.ceil(viewport.width);
            canvas.height=Math.ceil(viewport.height);
            const ctx=canvas.getContext('2d');
            if(ctx){
              await sourcePage.render({canvas,canvasContext:ctx,viewport}).promise;
              const pixels=ctx.getImageData(0,0,canvas.width,canvas.height);
              const layout=analyzeFigurePage(pixels.data,canvas.width,canvas.height,rows.get(page)??[]);
              const match=chooseFigures(new Map([[page,layout]]),figure?'Figure '+figure:'',new Map(),[{page,box:saved,figure}]).get(page);
              resolved=validateDiagramBox(match?.box);
            }
          }catch{ resolved=undefined; }
        }
        if(cancelled)return;
        setBox(resolved);
        const original = await pdf.getPage(page);
        const base = original.getViewport({scale: 1});
        const viewport = original.getViewport({scale: Math.min(5, 3200 / Math.max(base.width, base.height))});
        const canvas = window.document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas unavailable');
        await original.render({canvas, canvasContext: ctx, viewport}).promise;
        let output = canvas;
        if (resolved) {
          const {l:x,t:y,r,b}=pixelBox(resolved,canvas.width,canvas.height);
          const w=r-x,h=b-y;
          output = window.document.createElement('canvas'); output.width = w; output.height = h;
          const crop = output.getContext('2d'); if (!crop) throw new Error('Canvas unavailable');
          crop.drawImage(canvas,x,y,w,h,0,0,w,h);
        }
        if (!cancelled) setImage(output.toDataURL('image/png'));
      } catch { if (!cancelled) setError(asset?'This shared diagram is unavailable. Refresh the link.':'Could not display the original diagram. Open the source PDF page instead.'); }
      finally { if (destroy) { const close = destroy; destroy = undefined; await close().catch(() => {}); } }
    })();
    return () => { cancelled = true; if (destroy) { const close = destroy; destroy = undefined; void close().catch(() => {}); } };
  }, [page, path, saved, version, figure, asset, share?.token,share?.version]);
  if (!source) return null;
  return <figure className="my-4 rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2">
    <figcaption className="font-semibold">Original PDF {box ? 'diagram' : 'page preview'} · Page {page}{source.diagram?.figure ? ` · Figure ${source.diagram.figure}` : ''}{source.printedPage && ' / Printed page '+source.printedPage}</figcaption>
    {source.diagram?.caption && <p className="text-sm">{source.diagram.caption}</p>}
    {!path && !asset ? <p>Select the original PDF to view this diagram.</p> : error ? <p>{error}</p> : image ? <><label className="flex gap-2 text-xs">Zoom {zoom}%<input type="range" min={100} max={500} step={25} value={zoom} onChange={event=>setZoom(Number(event.target.value))}/></label><div className="overflow-auto "><img src={image} alt={`Original PDF ${box ? 'diagram' : 'page'} ${page}`} style={{width:zoom+"%",maxHeight:zoom===100?"75vh":undefined,objectFit:"contain"}} className="max-w-none h-auto mx-auto bg-white"/></div></> : <p>Loading original PDF diagram…</p>}
    {image && <>
      <button type="button" className="mr-3 text-xs underline" onClick={()=>preview.current?.showModal()}>Full-screen preview</button>
      <dialog ref={preview} className="m-0 h-dvh w-screen max-h-none max-w-none bg-slate-950 p-3 text-white">
        <div className="flex flex-wrap gap-4 items-center mb-3">
          <button onClick={()=>preview.current?.close()}>Close preview</button>
          <button aria-label="Zoom out" onClick={()=>setZoom(z=>Math.max(100,z-25))}>-</button>
          <span>{zoom}%</span>
          <button aria-label="Zoom in" onClick={()=>setZoom(z=>Math.min(500,z+25))}>+</button>
          <span>PDF page {page} {source.diagram?.caption}</span>
        </div>
        <div className="overflow-auto h-[90dvh]"><img alt="Enlarged original PDF" src={image} style={{width:zoom+'%',maxWidth:'none',height:'auto'}}/></div>
      </dialog>
    </>}
    {(asset||path) && image && typeof ClipboardItem!=='undefined' && <button type="button" className="mr-3 text-xs underline" onClick={async()=>{
      try {
        await navigator.clipboard.write([new ClipboardItem({'image/png':fetch(image).then(r=>r.blob())})]);
        setFeedback('Image copied');
      }catch{setFeedback('Unable to copy the image. Check clipboard permissions.')}
    }}>Copy {box?'diagram':'page image'}</button>}
    {feedback && <span role="status">{feedback}</span>}
    {!box && <p className="text-xs">A precise figure boundary was not verified; the full source page is shown.</p>}
    {path && document && page && <button type="button" className="text-indigo-600 underline text-xs" onClick={() => void openPdfSourcePage(document,page).catch(() => setError('Could not open the source page.'))}>Open original PDF page</button>}
  </figure>;
}
