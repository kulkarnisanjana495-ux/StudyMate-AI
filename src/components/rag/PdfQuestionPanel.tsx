import { PdfMic, PdfListen, usePdfVoice } from './PdfVoice';
import { PdfReferenceDiagram } from './PdfReferenceDiagram';
import { PdfOriginalDiagram } from './PdfOriginalDiagram';
import React, { useEffect, useRef, useState } from 'react';
import {StudyAnswer,AnswerActions,ShareButton,OwnerDiscussion} from './StudyAnswer';
import {autoMarks,branch,chats,chatId} from '../../services/pdfLearning/conversations';
import { resolveTurn } from '../../../server/pdfLearning/intent';
import { Pencil, AlertCircle, ExternalLink, History, Loader2, RotateCw, Trash2 } from 'lucide-react';
import { Button } from '../ui/Button';
import { askPdfQuestion, deletePdfQuestionHistory, listPdfQuestionHistory, onlyAnsweredQuestionHistory, type PdfQuestionHistory } from '../../services/pdfLearning/questionService';
import { openPdfSourcePage, type PdfDocument } from '../../services/pdfLearning/pdfLearningService';
import { parseCustomMarks, MAX_QUESTION_MARKS } from '../../services/pdfLearning/marks';
import { SubmissionGuard } from '../../services/pdfLearning/submissionGuard';
type MarksSelection = 'auto'|'7'|'15'| '2' | '5' | '10' | 'custom';
interface PdfQuestionPanelProps {
  subjectId: string;
  selectedDocument: PdfDocument | null;
  onSelectDocument?:(id:string)=>void;
}
export const PdfQuestionPanel: React.FC<PdfQuestionPanelProps> = ({ subjectId, selectedDocument,onSelectDocument }) => {
  const [history, setHistory] = useState<PdfQuestionHistory[]>([]);
  const [freshDiagramId,setFreshDiagramId]=useState<string>();
  const [activeHistory, setActiveHistory] = useState<PdfQuestionHistory | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [followUp, setFollowUp] = useState('');
  const [followUpMarks, setFollowUpMarks] = useState('5');
  const [thread, setThread] = useState<PdfQuestionHistory[]>([]);
  const [shared,setShared]=useState(false);
  const conversationId=activeHistory && chatId(activeHistory);
  useEffect(()=>setShared(false),[subjectId,selectedDocument?.id,conversationId]);
  const voiceScope = [shared,subjectId, selectedDocument?.id, activeHistory?.id].join(':');
  const voice = usePdfVoice(voiceScope);
  const [question, setQuestion] = useState('');
  const [marksSelection, setMarksSelection] = useState<MarksSelection>('5');
  const [customMarks, setCustomMarks] = useState('');
  const [marksError, setMarksError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const conversations=React.useMemo(()=>chats(history),[history]);
  const [questionError, setQuestionError] = useState('');
  const [draft,setDraft] = useState<{id:string;text:string;marks:string}|null>(null);
  const scope = useRef(0);
  const invalidateScope=React.useCallback(()=>{scope.current++},[]);
  useEffect(()=>{
    setDraft(null);
    return invalidateScope;
  },[subjectId,selectedDocument?.id,invalidateScope]);
  const submitGuard = useRef(new SubmissionGuard());
  const [submissionStatus, setSubmissionStatus] = useState('');
  const started=useRef(false);
  const resumeKey='studymate:pdf:active:'+subjectId;
  useEffect(()=>{
    if(activeHistory?.status==='answered'){
      try{sessionStorage.setItem(resumeKey,chatId(activeHistory))}catch{/* storage optional */}
    }
  },[activeHistory,resumeKey]);
  const refreshHistory = async (resume=false) => {
    if (!subjectId) { /* guarded setHistory([]) */; return; }
    setHistoryLoading(true);
    setHistoryError('');
    try {
      const saved=await listPdfQuestionHistory(subjectId);
      if(resume && started.current)return;
      setHistory(saved);
      if(resume){
        let id:string|null=null;
        try{id=sessionStorage.getItem(resumeKey)}catch{/* storage optional */}
        const tip=chats(saved).find(c=>chatId(c.tip)===id)?.tip;
        if(tip){
          if(tip.document_id)onSelectDocument?.(tip.document_id);
          setThread(branch(saved,tip).slice(0,-1));
          setActiveHistory(tip);
          setFollowUpMarks(String(tip.marks));
        }
      }
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : 'Could not load question history.');
    } finally { setHistoryLoading(false); }
  };
  useEffect(() => {
    setActiveHistory(null);
    setDraft(null);
    setThread([]);
    setFollowUp('');
    setQuestion('');
    started.current=false;
    void refreshHistory(true);
    // Subject change loads that subject's persisted history.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subjectId]);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (voice.recording || submitting || !selectedDocument || selectedDocument.processing_status !== 'ready' || !question.trim()) return;
    const parsed = marksSelection === 'custom' ? parseCustomMarks(customMarks) : null;
    if (parsed?.error) { setMarksError(parsed.error); return; }
    if (!submitGuard.current.tryAcquire()) return;
    const version = scope.current;
    started.current=true;
    const requestedMarks = parsed?.marks ?? (marksSelection==='auto'?autoMarks(question):Number(marksSelection));
    setSubmitting(true);
    setSubmissionStatus('Retrieving relevant PDF context...');
    setQuestionError('');
    setMarksError('');
    setActiveHistory(null);
    try {
      const answer = await askPdfQuestion({
        documentId: selectedDocument.id,
        subjectId,
        question: question.trim(),
        marks: requestedMarks,
      });
      setSubmissionStatus('Answer ready');
      const saved = onlyAnsweredQuestionHistory(await listPdfQuestionHistory(subjectId));
      if(version !== scope.current) return;
      const current = saved.find((item) => item.id === answer.id) || {
        id: answer.id, conversation_id:answer.conversation_id || answer.id,
        user_id: '',
        subject_id: subjectId,
        document_id: selectedDocument.id,
        document_name: selectedDocument.filename,
        question: question.trim(),
        marks: requestedMarks,
        answer: answer.answer,
        source_pages: answer.source_pages,
        status: answer.status,
        error_message: null,
        created_at: new Date().toISOString(),
      };
      setHistory(answer.status==='answered'?[current,...saved.filter(r=>r.id!==current.id)]:saved);
      setFreshDiagramId(current.id);setActiveHistory(current);
      setFollowUpMarks(String(current.marks));
    } catch (error) {
      setQuestionError(error instanceof Error ? error.message : 'Could not generate an answer. Retry in a moment.');
      void refreshHistory();
    } finally {
      submitGuard.current.release();
      setSubmitting(false);
      setSubmissionStatus('');
    }
  };
  const submitFollowUp = async (event: React.FormEvent) => {
    event.preventDefault();
    const parent = activeHistory;
    const text = followUp.trim();
    if (voice.recording || submitting || !parent?.answer || !text || !selectedDocument || selectedDocument.id !== parent.document_id || selectedDocument.processing_status !== 'ready') return;
    const parsed = parseCustomMarks(followUpMarks);
    if (parsed.error || !parsed.marks) { setQuestionError(parsed.error || 'Enter valid marks.'); return; }
    if (!submitGuard.current.tryAcquire()) return;
    const version = scope.current;
    setSubmitting(true);
    setQuestionError('');
    try {
      const prior = resolveTurn(text,[...thread,parent]);
      const result = await askPdfQuestion({ documentId: selectedDocument.id, subjectId, question: text, marks: parsed.marks,
        conversationId:chatId(parent),parentId:parent.id,
        followUpToQuestion: prior?.question, followUpToAnswer: prior?.answer ?? undefined, followUpAction: text.slice(0, 100) });
      if(version !== scope.current) return;
      const current: PdfQuestionHistory = { ...parent, conversation_id:chatId(parent),parent_id:parent.id,revision_of:null,...result, question: text, marks: parsed.marks, error_message: null, created_at: new Date().toISOString() };
      if (result.status !== 'answered') { setQuestionError(result.answer || 'The PDF could not support this follow-up.'); return; }
      setThread(previous => [...previous, parent]);
      setFreshDiagramId(current.id);setActiveHistory(current);
      setFollowUp('');
      setHistory(previous => [current, ...previous.filter(item => item.id !== current.id)]);
    } catch (error) {
      setQuestionError(error instanceof Error ? error.message : 'Could not generate the follow-up. Please retry.');
    } finally { submitGuard.current.release(); setSubmitting(false); }
  };
  const showHistory = (item: PdfQuestionHistory) => {
    if (submitting) return;
    setDraft(null);
    if(item.document_id && item.document_id!==selectedDocument?.id)onSelectDocument?.(item.document_id);
    setFreshDiagramId(undefined);
    setThread(branch(history,item).slice(0,-1));
    setFollowUp('');
    setFollowUpMarks(String(item.marks));
    setActiveHistory(item);
    setQuestion(item.question);
    if (item.marks === 2 || item.marks === 5 || item.marks === 10) setMarksSelection(String(item.marks) as MarksSelection);
    else { setMarksSelection('custom'); setCustomMarks(String(item.marks)); }
    setMarksError('');
    setQuestionError('');
  };
  const [deletingHistoryId, setDeletingHistoryId] = useState<string | null>(null);
  const [pendingDeleteItem, setPendingDeleteItem] = useState<PdfQuestionHistory | null>(null);
  const requestDeleteHistory = (item: PdfQuestionHistory) => {
    if (deletingHistoryId) return;
    setPendingDeleteItem(item);
  };
  const confirmDeleteHistory = async () => {
    if (!pendingDeleteItem || deletingHistoryId) return;
    const target = pendingDeleteItem;
    setDeletingHistoryId(target.id);
    setHistoryError('');
    try {
      await deletePdfQuestionHistory(chatId(target),!target.conversation_id);
      setHistory((prev) => prev.filter((row) => chatId(row)!==chatId(target)));
      if (activeHistory && chatId(activeHistory)===chatId(target)) {
        setThread([]);
        setActiveHistory(null);
      }
      setPendingDeleteItem(null);
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : 'Could not delete question history.');
    } finally {
      setDeletingHistoryId(null);
    }
  };
  const startNewQuestion = () => {
    try{sessionStorage.removeItem(resumeKey)}catch{/* storage optional */}
    setActiveHistory(null);
    setDraft(null);
    setThread([]);
    setFollowUp('');
    setQuestion('');
    setQuestionError('');
  };
  const editor = (item:PdfQuestionHistory) => {
    const disabled = voice.recording || submitting || selectedDocument?.id !== item.document_id;
    if(draft?.id !== item.id) return <button disabled={disabled} aria-label="Edit question" className="p-2 text-indigo-700 dark:text-indigo-300" onClick={()=>setDraft({id:item.id,text:item.question,marks:String(item.marks)})}><Pencil size={16}/></button>;
    const regenerate = async () => {
      const text = draft.text.trim();
      const parsed = parseCustomMarks(draft.marks);
      if(parsed.error || !parsed.marks || !text) return setQuestionError(parsed.error || 'Enter a question.');
      if(disabled || !selectedDocument || !submitGuard.current.tryAcquire()) return;
      const version = scope.current;
      setSubmitting(true);
      setQuestionError('');
      try {
        const index = thread.findIndex(row=>row.id===item.id);
        const before = index<0 ? thread : thread.slice(0,index);
        const prior = resolveTurn(text,before);
        const result = await askPdfQuestion({documentId:selectedDocument.id,subjectId,question:text,marks:parsed.marks,
          conversationId:chatId(item),revisionOf:item.id,
          followUpToQuestion:prior?.question,followUpToAnswer:prior?.answer ?? undefined});
        if(version!==scope.current) return;
        if(result.status!=='answered') return setQuestionError(result.answer || 'Insufficient PDF evidence.');
        const updated = {...item,conversation_id:chatId(item),revision_of:item.id,...result,question:text,marks:parsed.marks,created_at:new Date().toISOString()};
        setThread(before);
        setFreshDiagramId(updated.id);setActiveHistory(updated);
        setHistory(rows=>[updated,...rows.filter(row=>row.id!==updated.id)]);
        setFollowUp('');
        setFollowUpMarks(draft.marks);
        setDraft(null);
      } catch(error) {
        if(version===scope.current) setQuestionError(error instanceof Error ? error.message : 'Regeneration failed.');
      } finally { submitGuard.current.release(); setSubmitting(false); }
    };
    return <div className="space-y-2 py-2">
      <PdfMic key={voiceScope} voice={voice} value={draft.text} onChange={text=>setDraft({...draft,text})} disabled={submitting || selectedDocument?.id !== item.document_id}/>
      <textarea aria-label="Edit question" disabled={disabled} className="w-full rounded border p-2 dark:bg-slate-900" maxLength={2000} value={draft.text} onChange={e=>setDraft({...draft,text:e.target.value})}/>
      <label>Marks <input disabled={disabled} className="w-20 dark:bg-slate-900" type="number" min={1} max={MAX_QUESTION_MARKS} value={draft.marks} onChange={e=>setDraft({...draft,marks:e.target.value})}/></label>
      <Button disabled={disabled} onClick={()=>void regenerate()}>Save &amp; Regenerate</Button>
      <Button disabled={submitting} variant="ghost" onClick={()=>{setDraft(null);setQuestionError('')}}>Cancel</Button>
      <p className="text-xs">Saves a new version. Later replies remain in history.</p>
    </div>;
  };
  const activeAnswer = activeHistory?.answer;
  const isReady = selectedDocument?.processing_status === 'ready';
  return (
      <>
    {activeHistory && <OwnerDiscussion key={chatId(activeHistory)} conversation={chatId(activeHistory)} open={shared} onOpen={setShared}/>}
    <div hidden={shared && !!activeHistory} className="min-w-0 w-full">
    <section className="grid w-full min-w-0 grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="min-w-0 w-full rounded-2xl border border-slate-200/90 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 space-y-4">
        <div className="min-w-0 w-full overflow-x-clip">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">Ask from this PDF</h2>
          {selectedDocument ? <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 truncate" title={selectedDocument.filename}>{selectedDocument.filename} · {selectedDocument.processing_status}</p> : <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">Select a PDF to ask a question.</p>}
        </div>
        {selectedDocument && !isReady && <div className="rounded-xl min-w-0 w-full border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-800 dark:text-amber-200 w-full min-w-0 max-w-none">
          {selectedDocument.processing_status === 'failed'
            ? selectedDocument.error_message || 'Text extraction failed. Retry processing this PDF above.'
            : selectedDocument.processing_status === 'processing'
              ? 'This PDF is still being processed. Questions are available when extraction finishes.'
              : 'Prepare this PDF before asking questions.'}
        </div>}
        {!activeHistory && <form onSubmit={(event) => void submit(event)} className="space-y-4">
          <label className="block space-y-1.5"><span className="text-xs font-semibold text-slate-700 dark:text-slate-300">Your question</span><textarea value={question} onChange={(event) => setQuestion(event.target.value)} maxLength={2000} rows={4} placeholder="Ask a question based on the selected PDF…" disabled={!isReady || submitting} className="w-full resize-y rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm text-slate-900 dark:text-white placeholder:text-slate-600 dark:placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-60" /></label>
          <PdfMic key={voiceScope} voice={voice} value={question} onChange={setQuestion} disabled={!isReady || submitting}/>
            <div className="flex flex-wrap items-end justify-between gap-4 w-full">
            <label className="space-y-1.5"><span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">Answer length</span><select value={marksSelection} onChange={(event) => { setMarksSelection(event.target.value as MarksSelection); setMarksError(''); }} disabled={submitting} className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm text-slate-900 dark:text-white"><option value="auto">Auto</option><option value="2">2 marks</option><option value="5">5 marks</option><option value="7">7 marks</option><option value="10">10 marks</option><option value="15">15 marks</option><option value="custom">Custom</option></select></label>
            {marksSelection === 'custom' && <label className="space-y-1.5"><span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">Enter marks</span><input type="number" inputMode="numeric" step="any" min="1" max={MAX_QUESTION_MARKS} value={customMarks} onChange={(event) => { setCustomMarks(event.target.value); setMarksError(''); }} disabled={submitting} aria-invalid={Boolean(marksError)} aria-describedby={marksError ? 'custom-marks-error' : undefined} className="w-full sm:w-36 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm text-slate-900 dark:text-white" /></label>}
            <Button type="submit" isLoading={submitting} disabled={voice.recording || !isReady || !question.trim()} className="sm:ml-auto">Generate answer</Button>
          </div>
          {marksError && <p id="custom-marks-error" role="alert" className="text-xs text-rose-700 dark:text-rose-300">{marksError}</p>}
          {submitting && submissionStatus && <div role="status" className="flex items-center gap-2 rounded-xl min-w-0 w-full border border-indigo-100 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 dark:bg-indigo-950 dark:text-indigo-200 w-full min-w-0 max-w-none">
            <Loader2 className="w-4 h-4 animate-spin" />{submissionStatus}
          </div>}
        </form>}
        {questionError && <div role="alert" className="flex items-start gap-2 rounded-xl min-w-0 w-full border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 p-3 text-xs text-rose-800 dark:text-rose-200 w-full min-w-0 max-w-none"><AlertCircle className="w-4 h-4 shrink-0" /><span className="flex-1">{questionError}</span><button onClick={() => void refreshHistory()} className="font-semibold underline">Retry history</button></div>}
        {activeHistory && <div className="space-y-4">
          <h2 className="font-bold">Private conversation</h2>
          {thread.map(item => <details key={item.id} className="rounded-xl border border-slate-200 dark:border-slate-700 p-3"><summary className="cursor-pointer text-sm font-semibold">{item.question} · {item.marks} marks</summary>{editor(item)}<div className="mt-3 text-sm overflow-x-auto"><AnswerActions item={item} tip={activeHistory} title={thread[0]?.question}/><PdfListen voice={voice} id={item.id} answer={item.answer || ''}/><StudyAnswer answer={item.answer || ''}/><p className="text-xs">{item.source_pages.map(p=>'PDF page '+p.page).join(' / ')}</p><PdfOriginalDiagram item={item} document={selectedDocument}/></div></details>)}
          <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl min-w-0 w-full bg-slate-50 dark:bg-slate-950 p-3">
            <div className="min-w-0 flex-auto break-words"><p className="text-[10px] uppercase tracking-wide font-bold text-slate-600 dark:text-slate-300">{activeHistory.marks}-mark question · {new Date(activeHistory.created_at).toLocaleString()}</p><p className="mt-1 text-sm font-semibold text-slate-900 dark:text-white">{activeHistory.question}</p>{editor(activeHistory)}<p className="mt-1 text-xs text-slate-600 dark:text-slate-300">Source PDF: {activeHistory.document_name}{activeHistory.document_id ? '' : ' (removed; citations are archived)'}</p></div>
            {activeHistory.status==='answered' && <ShareButton item={activeHistory} tip={activeHistory} title={thread[0]?.question}/>}
            <Button variant="ghost" size="sm" disabled={submitting} onClick={startNewQuestion}>New Chat</Button>
          </div>
          {activeHistory.status === 'pending' ? <p className="text-sm text-amber-700 dark:text-amber-300">This question is still being processed. Refresh history in a moment.</p>
            : activeHistory.status === 'failed' ? <p className="text-sm text-rose-700 dark:text-rose-300">{activeHistory.error_message || 'Answer generation failed.'}</p>
              : activeAnswer ? <>
                {activeHistory.status === 'unsupported' && <div className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">The selected PDF could not adequately support this answer.</div>}
                <AnswerActions key={activeHistory.id} item={activeHistory} tip={activeHistory} title={thread[0]?.question}/>
                <article className="pdf-answer min-w-0 space-y-3 text-sm text-slate-800 dark:text-slate-200">
                  <PdfListen voice={voice} id={activeHistory.id} answer={activeAnswer}/>
                  <StudyAnswer answer={activeAnswer}/>
                  <PdfOriginalDiagram item={activeHistory} document={selectedDocument}/>
                  <PdfReferenceDiagram key={activeHistory.id} item={activeHistory} fresh={freshDiagramId===activeHistory.id}/>
                </article>
                {activeHistory.source_pages?.length > 0 && (
                  <div className="border-t border-slate-200 dark:border-slate-800 pt-4">
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">Source References</h3>
                    <ul className="mt-2 space-y-2">
                      {activeHistory.source_pages.map((source) => (
                        <li key={source.page} className="flex items-start gap-3 text-xs text-slate-600 dark:text-slate-300">
                          <div className="min-w-0 flex-1">
                            <p className="font-semibold text-slate-800 dark:text-slate-100">Page {source.page}{source.printedPage && source.printedPage!==String(source.page) ? ' (printed '+source.printedPage+')' : ''}</p>
                            {source.excerpt && <p className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-300 line-clamp-2">{source.excerpt}</p>}
                          </div>
                          <button
                            type="button"
                            disabled={selectedDocument?.id !== activeHistory.document_id}
                            onClick={() => selectedDocument && selectedDocument.id === activeHistory.document_id && void openPdfSourcePage(selectedDocument, source.page)}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 hover:underline shrink-0"
                          >
                            <span>Open</span>
                            <ExternalLink className="w-3 h-3" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {activeHistory.status === 'answered' && !draft && <form onSubmit={event => void submitFollowUp(event)} className="space-y-3 border-t border-slate-200 dark:border-slate-700 pt-4">
                  <label className="block text-sm font-semibold">Ask a follow-up question<textarea className="mt-2 w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent p-3 text-sm" rows={3} maxLength={2000} value={followUp} onChange={event => setFollowUp(event.target.value)} placeholder="Explain this in simpler words, give an example, or ask another question…" disabled={submitting} /></label>
                  <PdfMic key={voiceScope} voice={voice} value={followUp} onChange={setFollowUp} disabled={submitting || !isReady || selectedDocument?.id !== activeHistory.document_id}/>
                  <label className="block text-xs">Marks <input type="number" min={1} max={MAX_QUESTION_MARKS} step={1} value={followUpMarks} onChange={event => setFollowUpMarks(event.target.value)} disabled={submitting} className="ml-2 w-24 rounded border bg-transparent p-2" /></label>
                  {selectedDocument?.id !== activeHistory.document_id && <p className="text-xs text-amber-600">Select the original PDF to continue this conversation.</p>}
                  <Button type="submit" isLoading={submitting} disabled={voice.recording || submitting || !followUp.trim() || selectedDocument?.id !== activeHistory.document_id || !isReady}>Send private follow-up</Button>
                </form>}
                </>
                : null}
          </div>
        }



        </div>

      </div>

      <aside className="w-full min-w-0 rounded-2xl border border-slate-200/90 bg-white p-5 shadow-sm lg:w-[360px] lg:sticky lg:top-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-4 flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-slate-700 dark:text-slate-200" />
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Conversations
              </h3>
            </div>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">Most recent first</p>
          </div>
          <button
            type="button"
            onClick={() => void refreshHistory()}
            disabled={historyLoading}
            title="Refresh history"
            className="rounded-lg p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-50 dark:hover:bg-slate-800"
          >
            <RotateCw className={`h-4 w-4 ${historyLoading ? "animate-spin" : ""}`} />
          </button>
        </div>
        {historyError ? (
          <div className="flex items-start gap-2 rounded-xl min-w-0 w-full border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-200 w-full min-w-0 max-w-none">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{historyError}</span>
          </div>
        ) : historyLoading && history.length === 0 ? (
          <div className="flex items-center gap-2 py-8 text-xs text-slate-600 dark:text-slate-300">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Loading saved questions...</span>
          </div>
        ) : history.length === 0 ? (
          <p className="py-8 text-xs text-slate-600 dark:text-slate-300">No saved questions for this subject yet.</p>
        ) : (
          <ul className="max-h-[720px] divide-y divide-slate-200/70 overflow-y-auto dark:divide-slate-800">
            {conversations.map(({tip:item,title,count,versions}) => {
              const isSelected = activeHistory && chatId(activeHistory)===chatId(item);
              const isDeleting = deletingHistoryId === item.id;
              const rec = item as unknown as Record<string, unknown>;
              const createdLabel =
                typeof rec.created_at === "string"
                  ? new Date(rec.created_at).toLocaleDateString()
                  : "";
              const pdfName =
                (typeof rec.pdf_name === "string" && rec.pdf_name) ||
                (typeof rec.document_name === "string" && rec.document_name) ||
                (typeof rec.file_name === "string" && rec.file_name) ||
                "";
              return (
                <li
                  key={item.id}
                  className={`py-3 transition ${
                    isSelected ? "rounded-xl bg-indigo-50/70 px-3 dark:bg-indigo-950/30" : "px-1"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => showHistory(item)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                        {createdLabel && <span>{createdLabel}</span>}
                        <span>{count} {count===1?'answer':'answers'}</span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-sm font-medium text-slate-900 dark:text-slate-100">
                        {title || 'Saved question'}
                      </p>
                      {pdfName && (
                        <p className="mt-0.5 truncate text-xs text-slate-600 dark:text-slate-300">{pdfName}</p>
                      )}
                    </button>
                    <div className="flex shrink-0 flex-col items-end gap-1.5">
                      <span className="text-[10px] font-semibold tracking-wide text-emerald-700 dark:text-emerald-300 uppercase">
                        Answered
                      </span>
                      <button
                        type="button"
                        onClick={() => setPendingDeleteItem(item)}
                        disabled={isDeleting}
                        title="Delete conversation"
                        className="rounded-lg p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                      >
                        {isDeleting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                  {versions.length>1 && <select aria-label="Open saved version" className="w-full bg-transparent text-xs" value={activeHistory && isSelected ? activeHistory.id : item.id} onChange={e=>showHistory(versions.find(v=>v.id===e.target.value) || item)}>
                    {versions.map(v=><option key={v.id} value={v.id}>{new Date(v.created_at).toLocaleString()} &middot; {v.question.slice(0,36)}</option>)}
                  </select>}
                  {pendingDeleteItem?.id===item.id && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/20 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-question-modal-title"
          onClick={() => {
            if (!deletingHistoryId) setPendingDeleteItem(null);
          }}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-rose-50 text-rose-600 dark:bg-rose-950/50 dark:text-rose-400">
                <Trash2 className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3
                  id="delete-question-modal-title"
                  className="text-base font-semibold text-slate-900 dark:text-white"
                >
                  Delete this conversation permanently?
                </h3>
                <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-300">
                  All turns and saved versions in this chat will be deleted. The share links for this conversation will also stop working.
                </p>
                {pendingDeleteItem.question && (
                  <p className="mt-2.5 line-clamp-2 rounded-lg bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 dark:bg-slate-800/70 dark:text-slate-200">
                    {pendingDeleteItem.question}
                  </p>
                )}
              </div>
            </div>

            <div className="mt-6 flex items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={Boolean(deletingHistoryId)}
                onClick={() => setPendingDeleteItem(null)}
                className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(deletingHistoryId)}
                onClick={() => void confirmDeleteHistory()}
                className="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {deletingHistoryId === pendingDeleteItem.id ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Trash2 className="h-4 w-4" />
                )}
                Delete Permanently
              </button>
            </div>
          </div>
        </div>
      )}
                </li>
              );
            })}
          </ul>
        )}
      </aside>
    </section>
    </div>
      </>


    );
};
