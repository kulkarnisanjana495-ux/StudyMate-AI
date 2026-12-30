import {createCanvas} from '@napi-rs/canvas';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import type {SupabaseClient} from '@supabase/supabase-js';
import {ApiError,json} from './auth.ts';
import {validateDiagramBox} from './answerFormat.ts';
import {analysisScale,readLayouts} from './figureLayout.ts';
import {analyzeFigurePage,chooseFigures,pixelBox} from './figureRegions.ts';

type Turn={id:string;document_id:string;parent_id:string|null;source_pages:{page:number;diagram?:{box?:string|null;figure?:string}}[]};
const unavailable=()=>new ApiError(503,'Sharing is unavailable. The conversation and link migrations must be installed.');
export async function renderShareFigures(bytes:Uint8Array,turns:Turn[]){
  const task=getDocument({data:bytes.slice(),useSystemFonts:true,disableFontFace:true});
  const result:Record<string,string>={};
  try{
    const pdf=await task.promise;
    const sources=turns.flatMap(h=>h.source_pages.filter(s=>validateDiagramBox(s.diagram?.box)).map(s=>({...s,id:h.id})));
    const numbers=[...new Set(sources.map(s=>s.page))];
    const layouts=await readLayouts(pdf,numbers);
    for(const page of numbers){
      const source=await pdf.getPage(page);
      const viewport=source.getViewport({scale:analysisScale(source.getViewport({scale:1}))});
      const canvas=createCanvas(Math.ceil(viewport.width),Math.ceil(viewport.height));
      const ctx=canvas.getContext('2d');
      await source.render({canvas,canvasContext:ctx,viewport} as unknown as Parameters<typeof source.render>[0]).promise;
      const {width,height}=canvas;
      const layout=analyzeFigurePage(ctx.getImageData(0,0,width,height).data,width,height,layouts.get(page)??[]);
      for(const s of sources.filter(s=>s.page===page)){
        const figure=s.diagram?.figure;
        const region=chooseFigures(new Map([[page,layout]]),figure?'Figure '+figure:'',new Map(),[{page,figure,box:s.diagram!.box!}]).get(page);
        if(!region?.box)throw new ApiError(422,'A diagram could not be verified. Regenerate that answer before sharing.');
        const {l,t,r,b}=pixelBox(region.box,width,height);
        if((r-l)*(b-t)>=width*height*.97)throw new ApiError(422,'A diagram includes the full private page. Review the answer before sharing.');
        const crop=createCanvas(r-l,b-t);
        crop.getContext('2d').drawImage(canvas,l,t,r-l,b-t,0,0,r-l,b-t);
        result[s.id+':'+page]=crop.toBuffer('image/png').toString('base64');
      }
      source.cleanup();
    }
    return result;
  }finally{await task.destroy()}
}
export async function shareImages(client:SupabaseClient,user:string,turns:Turn[]){
  if(!turns.some(t=>t.source_pages?.some(p=>validateDiagramBox(p.diagram?.box))))return {};
  const {data:doc}=await client.from('pdf_documents').select('storage_path').eq('id',turns[0].document_id).eq('user_id',user).single();
  if(!doc)throw new ApiError(403,'The source PDF is unavailable.');
  const {data}=await client.storage.from('pdf-learning').download(doc.storage_path);
  if(!data)throw new ApiError(503,'Could not load the original PDF for sharing.');
  return renderShareFigures(new Uint8Array(await data.arrayBuffer()),turns);
}
export async function createShare(client:SupabaseClient,user:string,body:Record<string,unknown>){
  const {turn,whole,mode,days}=body;
  if(typeof turn!=='string'||typeof whole!=='boolean'||(mode!=='read'&&mode!=='edit')||
    (days!=null&&(!Number.isInteger(days)||Number(days)<1||Number(days)>365)))throw new ApiError(400,'Invalid sharing options.');
  const turns:Turn[]=[];
  let id:string|null=turn;
  while(id){
    const {data,error}=await client.from('pdf_question_history').select('id,document_id,parent_id,source_pages')
      .eq('user_id',user).eq('id',id).eq('status','answered').eq('collaboration_job',false).maybeSingle();
    if(error && ['42703','42P01','PGRST204','PGRST205'].includes(error.code))throw unavailable();
    const row=data as Turn|null;
    if(error||!row||turns.some(t=>t.id===row.id)||turns.length&&turns[0].document_id!==row.document_id)
      throw new ApiError(409,'The selected conversation is unavailable. Reload the chat.');
    turns.push(row);
    id=whole?row.parent_id:null;
  }
  const p_images=await shareImages(client,user,turns);
  const {data,error}=await client.rpc('create_pdf_link',{p_turn:turn,p_whole:whole,p_mode:mode,p_days:days,p_images});
  if(error){
    if(['PGRST202','42883','42P01'].includes(error.code))throw unavailable();
    if(error.message==='Private content')throw new ApiError(422,'Remove credentials from the selected messages before sharing.');
    if(error.code==='42501')throw new ApiError(403,'You do not have permission to share this conversation.');
    throw new ApiError(503,'Could not save the share link. Please retry.');
  }
  return json({token:data});
}
