import { signInForShare } from '../../services/auth/returnTo';
import { PdfMic, PdfListen, usePdfVoice } from './PdfVoice';
import {shareUrl,checkShareOrigin} from '../../services/pdfLearning/shareUrl';
import {createPortal} from 'react-dom';
import {createShareLink,editSharedTurn} from '../../services/pdfLearning/questionService';
import type {PdfDocument} from '../../services/pdfLearning/pdfLearningService';
import {PdfOriginalDiagram} from './PdfOriginalDiagram';
import React,{useEffect,useState} from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeHighlight from 'rehype-highlight';
import 'katex/dist/katex.min.css';
import './studyAnswer.css';
import {splitPdfAnswerForDisplay} from '../../../server/pdfLearning/answerFormat';
import {copyText} from '../../services/pdfLearning/copyAnswer';
import type {PdfQuestionHistory as Turn} from '../../services/pdfLearning/questionService';
import {chatId} from '../../services/pdfLearning/conversations';
import {supabase} from '../../lib/supabase';

export function Markdown({text}:{text:string}) {
  return <div className="study-answer"><ReactMarkdown skipHtml remarkPlugins={[remarkGfm,remarkMath]}
    rehypePlugins={[[rehypeKatex,{trust:false,throwOnError:false,maxExpand:500}],rehypeHighlight]}
    components={{img:()=>null,a:({children})=><span>{children}</span>,
      table:({children})=><div style={{overflowX:'auto'}}><table style={{borderCollapse:'collapse'}}>{children}</table></div>,
      td:({children})=><td style={{border:'1px solid #94a3b8',padding:'6px'}}>{children}</td>,
      th:({children})=><th style={{border:'1px solid #94a3b8',padding:'6px'}}>{children}</th>}}>{text}</ReactMarkdown></div>;
}

export function StudyAnswer({answer}:{answer:string}){
  const parts=splitPdfAnswerForDisplay(answer);
  return <><Markdown text={parts.answer}/>{parts.marksDistribution && <details>
    <summary className="cursor-pointer font-semibold">Suggested exam marks distribution</summary>
    <Markdown text={parts.marksDistribution}/>
  </details>}</>;
}

function CopyButtons({item}:{item:Pick<Turn,'answer'|'source_pages'>}){
  const [notice,setNotice]=useState('');
  useEffect(()=>{if(notice){const timeout=setTimeout(()=>setNotice(''),3500);return ()=>clearTimeout(timeout)}},[notice]);
  async function copy(pages:boolean){
    const text=copyText(item,pages);
    try{
      if(typeof ClipboardItem!=='undefined' && navigator.clipboard?.write){
        const html=import('react-dom/server').then(({renderToStaticMarkup})=>new Blob([renderToStaticMarkup(<Markdown text={text}/>)],{type:'text/html'}));
        try{await navigator.clipboard.write([new ClipboardItem({'text/plain':new Blob([text],{type:'text/plain'}),'text/html':html})])}
        catch{await navigator.clipboard.writeText(text)}
      }else await navigator.clipboard.writeText(text);
      setNotice('Copied');
    }catch{setNotice('Clipboard access denied. Select the text to copy it.')}
  }

  return <div className="study-actions">
    <button onClick={()=>void copy(true)}>Copy with page numbers</button>
    <button onClick={()=>void copy(false)}>Copy without page numbers</button>
    <span role="status">{notice}</span>
  </div>;
}

type ShareProps={item:Turn;tip:Turn;title?:string};
type LinkRow={id:string;whole_chat:boolean;created_at:string;access_mode:'read'|'edit';expires_at:string|null;owner_token:string|null};
export function AnswerActions(props:ShareProps){
  return <div className="study-actions"><CopyButtons item={props.item}/>{props.tip.status==='answered' && <ShareButton {...props}/>}</div>
}
export function ShareButton(props:ShareProps){
  const [open,setOpen]=useState(false);
  return <span className="study-actions"><button type="button" onClick={()=>setOpen(true)}>Share</button>
    {open && createPortal(<ShareDialog {...props} close={()=>setOpen(false)}/>,document.body)}
  </span>
}
function ShareDialog({item,tip,title,close}:ShareProps & {close:()=>void}){
  const ref=React.useRef<HTMLDialogElement>(null);
  const [whole,setWhole]=useState(true);
  const [editable,setEditable]=useState(false);
  const [days,setDays]=useState('');
  const [url,setUrl]=useState('');
  const [links,setLinks]=useState<LinkRow[]>([]);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const conversation=chatId(tip);
  const load=React.useCallback(async()=>{
    const {data,error}=await supabase.from('pdf_answer_shares')
      .select('id,whole_chat,created_at,access_mode,owner_token,expires_at')
      .eq('conversation_id',conversation).is('revoked_at',null).order('created_at',{ascending:false});
    if(error) return setNotice('Could not load active links.');
    setLinks((data||[]).filter(l=>!l.expires_at || Date.parse(l.expires_at)>Date.now()));
  },[conversation]);
  useEffect(()=>{ref.current?.showModal();void load()},[load]);
  async function change(action:string,id=conversation){
    setBusy(true);setNotice('');setUrl('');
    try{
      if(action==='create'){
        checkShareOrigin(new URL(location.href),import.meta.env.PROD);
        const {token}=await createShareLink(whole?tip.id:item.id,whole,editable?'edit':'read',Number(days)||null);
        setUrl(shareUrl(token,new URL(location.href),import.meta.env.PROD));setNotice('Link created');
      }else{
        const {error}=await supabase.rpc('manage_pdf_link',{p_id:id,p_action:action});
        if(error)throw new Error('Could not change this link. Refresh and retry.');
        setNotice(action.startsWith('revoke')?'Link revoked':'Access updated');
      }
      await load();
      window.dispatchEvent(new Event('pdf-links-changed'));
    }catch(e){setNotice(e instanceof Error?e.message:'Unable to update links.')}
    finally{setBusy(false)}
  }
  async function copyLink(raw:string){
    try{const value=raw===url?url:shareUrl(raw,new URL(location.href),import.meta.env.PROD);setUrl(value);await navigator.clipboard.writeText(value);setNotice('Link copied')}
    catch{setNotice('Select the URL and copy it manually.')}
  }
  return <dialog ref={ref} onCancel={close} aria-labelledby="share-heading"
    className="m-auto w-[min(94vw,32rem)] max-h-[90dvh] overflow-auto rounded-2xl bg-white p-6 text-sm text-slate-900 shadow-xl backdrop:bg-slate-950/60 dark:bg-slate-900 dark:text-slate-100">
    <div className="flex items-center justify-between"><h2 id="share-heading" className="text-xl font-bold">How would you like to share this conversation?</h2><button onClick={close}>Close</button></div>
    <p className="my-3 line-clamp-2 font-medium">{title||tip.question}</p>
    <fieldset disabled={busy} className="space-y-4" onChange={()=>{setUrl('');setNotice('')}}>
      <div className="grid gap-2">
        <label><input type="radio" name="scope" checked={whole} onChange={()=>setWhole(true)}/> Entire conversation</label>
        <label><input type="radio" name="scope" checked={!whole} onChange={()=>setWhole(false)}/> Selected question and answer</label>
        {!whole && <p className="line-clamp-2">{item.question}</p>}
      </div>
      <div className="grid gap-2 rounded-xl bg-indigo-500/10 p-3">
        <label><input type="radio" name="permission" checked={!editable} onChange={()=>setEditable(false)}/> Read-only</label>
        <label><input type="radio" name="permission" checked={editable} onChange={()=>setEditable(true)}/> Editable</label>
        <p>{editable?'Anyone signed in with this link can view the shared discussion. They can ask follow-ups. Editing existing answers or searching the PDF requires a matching prepared copy.':'Anyone with the link can read and copy this snapshot.'} Your original PDF and later private questions stay private. Check for personal details first.</p>
      </div>
      <label>Expires <select className="rounded border bg-white p-1 dark:bg-slate-800" value={days} onChange={e=>setDays(e.target.value)}>
        <option value="">Never</option><option value="1">After one day</option><option value="7">After a week</option><option value="30">After 30 days</option>
      </select></label>
      <button className="block w-full rounded-xl bg-indigo-600 p-3 font-semibold text-white" onClick={()=>void change('create')}>{busy?'Updating...':'Generate Link'}</button>
    </fieldset>
    <div className="study-actions my-3">
      {url && <><input className="w-full rounded border bg-transparent p-2" aria-label="Share URL" readOnly value={url} onFocus={e=>e.target.select()}/>
      <button onClick={()=>void copyLink(url)}>Copy Link</button>
      {typeof navigator.share==='function' && <button onClick={()=>void navigator.share({url}).catch(()=>setNotice('Sharing cancelled.'))}>Native Share</button>}</>}
      <span role="status">{notice}</span>
    </div>
    <details><summary className="cursor-pointer font-semibold">Manage Access ({links.length})</summary>
      {links.map(l=><fieldset disabled={busy} key={l.id} className="study-actions my-3 border-t pt-3">
        <p className="w-full">{l.whole_chat?'Conversation':'Selected answer'} &middot; {l.access_mode==='read'?'Read-only':'Editable'} &middot; {new Date(l.created_at).toLocaleString()} {l.expires_at && ' until '+new Date(l.expires_at).toLocaleString()}</p>
        {l.owner_token?<button onClick={()=>void copyLink(l.owner_token!)}>Copy Link</button>:<button onClick={()=>void change('rotate',l.id)}>Replace legacy URL</button>}
        <button onClick={()=>{if(l.access_mode==='edit'||confirm('Allow signed-in readers to continue this shared copy and edit answers with a matching PDF?'))void change(l.access_mode==='read'?'edit':'read',l.id)}}>{l.access_mode==='edit'?'Make read-only':'Make editable'}</button>
        <button onClick={()=>void change('revoke',l.id)}>Revoke Link</button>
      </fieldset>)}
      {!!links.length && <button disabled={busy} className="text-red-500" onClick={()=>{if(confirm('Revoke all links to this conversation?'))void change('revoke_all')}}>Revoke all links</button>}
    </details>
  </dialog>
}

type Message={conversationOnly?:boolean;question:string;answer:string;marks:number;author?:string;created?:string;editor?:string;edited?:string;
  pages:Array<{page:number;figure?:boolean;box?:string;printed?:string;label?:string;asset?:string;caption?:string}>};
type Shared={mode:'read'|'edit';version:number;messages:Message[];document:string|null};
type Draft={index:number|null;question:string;marks:number;version:number};
// Discover only links visible through the owner's RLS policy. Keep each
// token isolated, including when several subsets of a chat were shared.
export function OwnerDiscussion({conversation,open,onOpen}:{conversation:string;open:boolean;onOpen:(value:boolean)=>void}){
  const nav=React.useRef<HTMLButtonElement>(null);
  const previous=React.useRef<{el:Element;top:number}[]>([]);
  const reloadLinks=React.useRef(()=>{});
  function navigate(){
    if(!open){
      previous.current=[];
      for(let el=nav.current?.parentElement;el;el=el.parentElement){
        if(el.scrollHeight>el.clientHeight)previous.current.push({el,top:el.scrollTop});
      }
    }
    onOpen(!open);
    requestAnimationFrame(()=>{
      nav.current?.focus({preventScroll:true});
      if(!open)nav.current?.scrollIntoView({block:'nearest'});
      else for(const {el,top} of previous.current)el.scrollTop=top;
    });
  }
  const [links,setLinks]=useState<LinkRow[]>([]);
  const [chosen,choose]=useState('');
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    let generation=0;
    let busy=false,queued=false;
    const discover=async()=>{
      if(busy){queued=true;return}
      busy=true;
      const seq=++generation;
      const {data,error}=await Promise.resolve(supabase.from('pdf_answer_shares')
        .select('id,whole_chat,created_at,access_mode,owner_token,expires_at')
        .eq('conversation_id',conversation).is('revoked_at',null)
        .order('created_at',{ascending:false})).catch(()=>({data:null,error:true}));
      if(seq!==generation)return;
      busy=false;
      if(queued){queued=false;void discover();return}
      setFailed(!!error);
      if(error)return;
      const active:LinkRow[]=(data||[]).filter(l=>l.owner_token && (!l.expires_at || Date.parse(l.expires_at)>Date.now()));
      setLinks(active);
      choose(current=>active.some(l=>l.id===current)?current:
        (active.find(l=>l.access_mode==='edit')||active[0])?.id||'');
    };
    const reload=()=>{if(!document.hidden)void discover()};
    reload();
    reloadLinks.current=reload;
    window.addEventListener('focus',reload);
    window.addEventListener('pdf-links-changed',reload);
    return ()=>{
      generation++;
      window.removeEventListener('focus',reload);
      window.removeEventListener('pdf-links-changed',reload);
    };
  },[conversation]);
  useEffect(()=>{
    if(!open)return;
    const timer=setInterval(()=>reloadLinks.current(),30000);
    return ()=>clearInterval(timer);
  },[open]);
  useEffect(()=>{
    const expiry=Math.min(...links.map(l=>l.expires_at?Date.parse(l.expires_at):Infinity));
    if(!Number.isFinite(expiry))return;
    const timer=setTimeout(()=>setLinks(rows=>rows.filter(l=>!l.expires_at||Date.parse(l.expires_at)>Date.now())),Math.min(2147483647,Math.max(0,expiry-Date.now())));
    return ()=>clearTimeout(timer);
  },[links]);
  const selected=links.find(l=>l.id===chosen) || links.find(l=>l.access_mode==='edit') || links[0];
  if(!open&&!selected?.owner_token&&!failed)return null;
  return <section className="min-w-0 w-full space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-3">
      {open&&<h2 className="text-xl font-bold">Shared Conversation</h2>}
      {(open||selected?.owner_token)&&<button ref={nav} type="button" className="min-h-11 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 focus-visible:ring-2 focus-visible:ring-indigo-400" onClick={navigate}>
        {open?'Back to Private Conversation':'View Shared Conversation'}
      </button>}
    </div>
    {failed&&<p role="alert">Could not refresh shared links. <button className="underline" onClick={()=>reloadLinks.current()}>Retry</button></p>}
    {open&&!selected?.owner_token&&!failed&&<p>This shared conversation is unavailable.</p>}
    {open&&links.length>1 && <select aria-label="Shared discussion" className="max-w-full rounded border bg-transparent p-2" value={selected.id} onChange={e=>choose(e.target.value)}>
      {links.map((l,i)=><option key={l.id} value={l.id}>#{links.length-i} &middot; {l.whole_chat?'Conversation':'Answer'} &middot; {l.access_mode} &middot; {new Date(l.created_at).toLocaleString()}</option>)}
    </select>}
    {selected?.owner_token&&<SharedStudy key={selected.owner_token} token={selected.owner_token} embedded active={open}/>}
  </section>;
}

export function SharedStudy({token,embedded=false,active=true}:{token:string;embedded?:boolean;active?:boolean}){
  const Container=embedded?'section':'main';
  const [view,setView]=useState<Shared|null>();
  const scope = token + ':' + active + ':' + view?.version;
  const voice = usePdfVoice(scope);
  const [login,setLogin]=useState(false);
  const [syncFailed,setSyncFailed]=useState(false);
  const [doc,setDoc]=useState<PdfDocument|null>(null);
  const [draft,setDraft]=useState<Draft>();
  const [conversationOnly,setConversationOnly]=useState(false);
  const [saving,setSaving]=useState(false);
  const [notice,setNotice]=useState('');
  const savingRef=React.useRef(false);
  // Retain the same ID on an uncertain response and when rebasing the draft.
  const pending=React.useRef<{key:string;id:string}|null>(null);
  const refresh=React.useRef<()=>Promise<void>>(async()=>{});
  useEffect(()=>{
    if(!active){
      setView(undefined);setDoc(null);setSyncFailed(false);
      refresh.current=async()=>{};
      return;
    }
    let generation=0,version:number|null=null,reading=false;
    let viewer:string|null|undefined;
    let queuedFull=false;
    async function read(full=false):Promise<void>{
      if(reading){queuedFull ||= full;return}
      const seq=++generation;
      reading=true;
      const {data,error}=await Promise.resolve(supabase.rpc('open_pdf_link',{p_token:token,p_version:full?null:version}))
        .catch(()=>({data:null,error:true}));
      if(seq!==generation)return;
      reading=false;
      if(queuedFull){queuedFull=false;return read(true)}
      setSyncFailed(Boolean(error));
      if(error){
        // Hide unverified content, but preserve the local unsent draft until
        // a fresh authorization check confirms access or denies it.
        setView(null);setDoc(null);version=null;return;
      }
      if(data?.unchanged)return;
      if(!embedded && data?.login && !error) signInForShare(token);
      if(!data || data.login){
        setView(null);setDoc(null);setLogin(Boolean(data?.login));setDraft(undefined);version=null;return;
      }
      setLogin(false);setView(data);version=data.version;
      if(data.mode!=='edit')setDraft(undefined);
      if(data.document){
        const result=await supabase.from('pdf_documents').select('*').eq('id',data.document).maybeSingle();
        if(seq===generation)setDoc(result.data);
      }else setDoc(null);
    }
    const reload=()=>{if(!document.hidden && !reading && !savingRef.current)void read()};
    const restore=()=>{if(!reading&&!savingRef.current)void read(true)};
    refresh.current=()=>read(true);
    restore();
    const {data:{subscription}}=supabase.auth.onAuthStateChange((event,session)=>{
      const next=session?.user.id??null;
      if(event==='INITIAL_SESSION'){viewer=next;return}
      if(event==='SIGNED_OUT'||(event==='SIGNED_IN' && viewer!==next)){
        viewer=next;
        pending.current=null;
        setDoc(null);setView(undefined);setDraft(undefined);version=null;
        queueMicrotask(()=>void read(true));
      }
    });
    // Link permissions are checked on every read. Don't publish private
    // share rows (including owner tokens) to a Realtime channel.
    const timer=setInterval(reload,10000);
    document.addEventListener('visibilitychange',reload);
    window.addEventListener('focus',reload);window.addEventListener('pageshow',restore);
    return ()=>{generation++;subscription.unsubscribe();clearInterval(timer);window.removeEventListener('focus',reload);window.removeEventListener('pageshow',restore);document.removeEventListener('visibilitychange',reload)};
  },[token,embedded,active]);
  if(!active)return null;
  const canEdit=view?.mode==='edit' && !!view.document;
  async function save(input:Draft){
    if(savingRef.current || voice.recording || view?.mode!=='edit' || (input.index!==null&&!canEdit) || saving || input.version!==view.version)return;
    savingRef.current=true;
    setSaving(true);setNotice('');
    try{
      const key=JSON.stringify([token,input.index,input.question.trim(),input.marks,conversationOnly]);
      if(pending.current?.key!==key)pending.current={key,id:crypto.randomUUID()};
      await editSharedTurn({submissionId:pending.current.id,shareToken:token,shareVersion:input.version,
        editIndex:input.index,conversationOnly:input.index===null&&(!view.document||conversationOnly),
        question:input.question,marks:input.marks});
      pending.current=null;
      setDraft(undefined);setNotice('Shared conversation updated.');
    }catch(e){setDraft(input);setNotice(e instanceof Error?e.message:'Could not update shared notes.')}
    finally {
      try { await refresh.current(); }
      catch { setNotice('Refresh to check the latest shared version before retrying.'); }
      finally { savingRef.current=false;setSaving(false); }
    }
  }
  function editor(index:number|null){
    if(view?.mode!=='edit'||(index!==null&&!canEdit))return null;
    const input=draft??{index:null,question:'',marks:view.messages.at(-1)?.marks||5,version:view.version};
    if(input.index!==index)return null;
    const stale=input.version!==view.version;
    return <form className="study-actions my-4" onSubmit={e=>{e.preventDefault();void save(input)}}>
      {index===null&&<div className="mb-2">
        <h2 className="font-semibold">Ask a follow-up</h2>
        {view.document&&<label><input type="checkbox" checked={conversationOnly} disabled={saving}
          onChange={e=>setConversationOnly(e.target.checked)}/> Ask independently without searching my PDF</label>}
        {(!view.document||conversationOnly)&&<p className="text-sm">Uses shared messages and general knowledge. The original PDF is private.</p>}
      </div>}
      <PdfMic key={scope} voice={voice} value={input.question} onChange={question=>setDraft({...input,question})} disabled={saving||stale}/>
      <textarea placeholder={index===null?'Ask a shared follow-up question...':'Edit shared question'} onFocus={e=>e.currentTarget.scrollIntoView({block:'center'})} className="w-full rounded-lg border bg-transparent p-3 text-base" required maxLength={2000} aria-label="Shared question" disabled={saving} value={input.question} onChange={e=>setDraft({...input,question:e.target.value})}/>
      <label>Marks <input type="number" className="w-20 rounded border bg-transparent p-2" required min={1} disabled={saving} value={input.marks||''} onChange={e=>setDraft({...input,marks:Number(e.target.value)})}/></label>
      <button disabled={voice.recording||saving||stale||!input.question.trim()}>{saving?'Generating...':index===null?'Ask follow-up':'Save & Regenerate'}</button>
      {draft&&<button type="button" disabled={voice.recording||saving} onClick={()=>{pending.current=null;setDraft(undefined)}}>Cancel</button>}
      {stale && <p role="alert">This copy changed. Review the latest messages before retrying. {index===null && <button type="button" disabled={saving || voice.recording} onClick={()=>setDraft({...input,version:view.version})}>Keep draft with latest version</button>}{index!==null && ' Cancel and reopen the edit.'}</p>}
    </form>
  }
  return <div className="bg-white dark:bg-slate-950"><Container className={`mx-auto max-w-3xl space-y-6 break-words text-slate-900 dark:bg-slate-950 dark:text-white ${embedded?'rounded-2xl border border-slate-200 p-4 dark:border-slate-800 [overflow-wrap:anywhere]':'min-h-screen p-6'}`}>
    <header className="font-semibold">{embedded?'Visible to authorized participants':'StudyMate AI \u00b7 Shared study notes'} {view && (view.mode==='read'?' / Read-only':' / Editable discussion')}</header>
    {syncFailed?<p role="alert">Could not sync this discussion. <button type="button" className="underline" onClick={()=>void refresh.current()}>Retry sync</button></p>:login?<p><a className="underline" href="/login" target="_blank" rel="noopener noreferrer">Sign in to StudyMate</a> and return to this tab to open the editable link.</p>:
      view===undefined?'Loading...':!view?'This link is unavailable or has been revoked.':<>
      {view.mode==='edit' && <p>Changes and your public display name are visible to everyone using this link. The owner's private chat stays separate.
        {!view.document && ' Ask follow-ups below without uploading a PDF. A matching copy is needed only to search the PDF or edit existing turns.'}</p>}
      {!view.messages.length&&<p>No shared messages yet.</p>}
      {view.messages.map((row,i)=>{
        const source_pages=row.pages.map(p=>({page:p.page,printedPage:p.printed,excerpt:'',diagram:p.figure?{box:p.box||null,figure:p.label||'',caption:p.caption,asset:p.asset}:undefined}));
        const input={index:i,question:row.question,marks:row.marks,version:view.version};
        return <article key={i} className="space-y-4 border-t pt-5">
          <h1 className="text-xl font-bold">{row.question}</h1>
          <p className="text-sm">{row.marks} marks &middot; {row.author||'Owner'} {row.created && new Date(row.created).toLocaleString()}
            {row.editor && ' / Edited by '+row.editor+' '+new Date(row.edited!).toLocaleString()}</p>
          <CopyButtons item={{source_pages,answer:row.answer}}/>
          {canEdit && !draft && <div className="study-actions">
            <button disabled={voice.recording||saving} onClick={()=>setDraft(input)}>Edit Question</button>
            <button disabled={voice.recording||saving} onClick={()=>void save(input)}>Regenerate</button>
          </div>}
          {editor(i)}
          {row.conversationOnly&&<p className="text-xs">Shared conversation and general knowledge</p>}
          <PdfListen voice={voice} id={String(i)} answer={row.answer}/>
          <StudyAnswer answer={row.answer}/>
          <footer>{row.pages.map(p=>'PDF page '+p.page+(p.printed?' (printed '+p.printed+')':'')+(p.figure&&!p.asset&&!view.document?' (original figure private)':'')).join(' / ')}</footer>
          <PdfOriginalDiagram key={view.version} share={{token,version:view.version}} item={{id:String(i),document_id:view.document||'',source_pages:source_pages.filter(p=>p.diagram?.asset || doc && doc.id===view.document)}} document={doc}/>
        </article>
      })}
      {editor(null)}
      <p role="status">{saving?'Generating a shared answer...':notice}</p>
    </>}
  </Container></div>
}
