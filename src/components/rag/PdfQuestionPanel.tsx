import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { AlertCircle, ExternalLink, History, Loader2, RotateCw, Trash2 } from 'lucide-react';
import { Button } from '../ui/Button';
import { askPdfQuestion, deletePdfQuestionHistory, listPdfQuestionHistory, onlyAnsweredQuestionHistory, type PdfQuestionHistory } from '../../services/pdfLearning/questionService';
import { openPdfSourcePage, type PdfDocument } from '../../services/pdfLearning/pdfLearningService';
import { parseCustomMarks, MAX_QUESTION_MARKS } from '../../services/pdfLearning/marks';
import { SubmissionGuard } from '../../services/pdfLearning/submissionGuard';
import { splitPdfAnswerForDisplay } from '../../../server/pdfLearning/answerFormat';
type MarksSelection = '2' | '5' | '10' | 'custom';
interface PdfQuestionPanelProps {
  subjectId: string;
  selectedDocument: PdfDocument | null;
}
export const PdfQuestionPanel: React.FC<PdfQuestionPanelProps> = ({ subjectId, selectedDocument }) => {
  const [history, setHistory] = useState<PdfQuestionHistory[]>([]);
  const [activeHistory, setActiveHistory] = useState<PdfQuestionHistory | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [question, setQuestion] = useState('');
  const [marksSelection, setMarksSelection] = useState<MarksSelection>('5');
  const [customMarks, setCustomMarks] = useState('');
  const [marksError, setMarksError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [questionError, setQuestionError] = useState('');
  const submitGuard = useRef(new SubmissionGuard());
  const [submissionStatus, setSubmissionStatus] = useState('');
  const refreshHistory = async () => {
    if (!subjectId) { /* guarded setHistory([]) */; return; }
    setHistoryLoading(true);
    setHistoryError('');
    try {
      setHistory((await listPdfQuestionHistory(subjectId) as PdfQuestionHistory[]));
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : 'Could not load question history.');
    } finally { setHistoryLoading(false); }
  };
  useEffect(() => {
    setActiveHistory(null);
    setQuestion('');
    void refreshHistory();
    // Subject change loads that subject's persisted history.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subjectId]);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting || !selectedDocument || selectedDocument.processing_status !== 'ready' || !question.trim()) return;
    const parsed = marksSelection === 'custom' ? parseCustomMarks(customMarks) : null;
    if (parsed?.error) { setMarksError(parsed.error); return; }
    if (!submitGuard.current.tryAcquire()) return;
    const requestedMarks = parsed?.marks ?? Number(marksSelection);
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
      const current = saved.find((item) => item.id === answer.id) || {
        id: answer.id,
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
      setHistory(saved);
      setActiveHistory(current);
    } catch (error) {
      setQuestionError(error instanceof Error ? error.message : 'Could not generate an answer. Retry in a moment.');
      void refreshHistory();
    } finally {
      submitGuard.current.release();
      setSubmitting(false);
      setSubmissionStatus('');
    }
  };
  const showHistory = (item: PdfQuestionHistory) => {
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
      await deletePdfQuestionHistory(target.id);
      setHistory((prev) => prev.filter((row) => row.id !== target.id));
      if (activeHistory?.id === target.id) {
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
    setActiveHistory(null);
    setQuestion('');
    setQuestionError('');
  };
  const activeAnswer = activeHistory?.answer;
  const answerSections = (() => {
    if (!activeAnswer) return null;
    try {
      return splitPdfAnswerForDisplay(String(activeAnswer));
    } catch {
      return { sections: [{ heading: '', body: String(activeAnswer) }] };
    }
  })();
  const isReady = selectedDocument?.processing_status === 'ready';
  return (
      <>
    <section className="grid w-full min-w-0 grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="min-w-0 w-full rounded-2xl border border-slate-200/90 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 space-y-4">
        <div className="min-w-0 w-full overflow-x-clip">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">Ask from this PDF</h2>
          {selectedDocument ? <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 truncate" title={selectedDocument.filename}>{selectedDocument.filename} · {selectedDocument.processing_status}</p> : <p className="mt-1 text-xs text-slate-500">Select a PDF to ask a question.</p>}
        </div>
        {selectedDocument && !isReady && <div className="rounded-xl min-w-0 w-full border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-800 dark:text-amber-200 w-full min-w-0 max-w-none">
          {selectedDocument.processing_status === 'failed'
            ? selectedDocument.error_message || 'Text extraction failed. Retry processing this PDF above.'
            : selectedDocument.processing_status === 'processing'
              ? 'This PDF is still being processed. Questions are available when extraction finishes.'
              : 'Prepare this PDF before asking questions.'}
        </div>}
        {!activeHistory && <form onSubmit={(event) => void submit(event)} className="space-y-4">
          <label className="block space-y-1.5"><span className="text-xs font-semibold text-slate-700 dark:text-slate-300">Your question</span><textarea value={question} onChange={(event) => setQuestion(event.target.value)} maxLength={2000} rows={4} placeholder="Ask a question based on the selected PDF…" disabled={!isReady || submitting} className="w-full resize-y rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-60" /></label>
            <div className="flex flex-wrap items-end justify-between gap-4 w-full">
            <label className="space-y-1.5"><span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">Answer length</span><select value={marksSelection} onChange={(event) => { setMarksSelection(event.target.value as MarksSelection); setMarksError(''); }} disabled={submitting} className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm text-slate-900 dark:text-white"><option value="2">2 marks</option><option value="5">5 marks</option><option value="10">10 marks</option><option value="custom">Custom</option></select></label>
            {marksSelection === 'custom' && <label className="space-y-1.5"><span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">Enter marks</span><input type="number" inputMode="numeric" step="any" min="1" max={MAX_QUESTION_MARKS} value={customMarks} onChange={(event) => { setCustomMarks(event.target.value); setMarksError(''); }} disabled={submitting} aria-invalid={Boolean(marksError)} aria-describedby={marksError ? 'custom-marks-error' : undefined} className="w-full sm:w-36 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm text-slate-900 dark:text-white" /></label>}
            <Button type="submit" isLoading={submitting} disabled={!isReady || !question.trim()} className="sm:ml-auto">Generate answer</Button>
          </div>
          {marksError && <p id="custom-marks-error" role="alert" className="text-xs text-rose-700 dark:text-rose-300">{marksError}</p>}
          {submitting && submissionStatus && <div role="status" className="flex items-center gap-2 rounded-xl min-w-0 w-full border border-indigo-100 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 w-full min-w-0 max-w-none">
            <Loader2 className="w-4 h-4 animate-spin" />{submissionStatus}
          </div>}
        </form>}
        {questionError && <div role="alert" className="flex items-start gap-2 rounded-xl min-w-0 w-full border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 p-3 text-xs text-rose-800 dark:text-rose-200 w-full min-w-0 max-w-none"><AlertCircle className="w-4 h-4 shrink-0" /><span className="flex-1">{questionError}</span><button onClick={() => void refreshHistory()} className="font-semibold underline">Retry history</button></div>}
        {activeHistory && <div className="space-y-4">
          <div className="flex items-start justify-between gap-3 rounded-xl min-w-0 w-full bg-slate-50 dark:bg-slate-950 p-3 w-full min-w-0 max-w-none">
            <div><p className="text-[10px] uppercase tracking-wide font-bold text-slate-500">{activeHistory.marks}-mark question · {new Date(activeHistory.created_at).toLocaleString()}</p><p className="mt-1 text-sm font-semibold text-slate-900 dark:text-white">{activeHistory.question}</p><p className="mt-1 text-xs text-slate-500">Source PDF: {activeHistory.document_name}{activeHistory.document_id ? '' : ' (removed; citations are archived)'}</p></div>
            <Button variant="ghost" size="sm" onClick={startNewQuestion}>New question</Button>
          </div>
          {activeHistory.status === 'pending' ? <p className="text-sm text-amber-700 dark:text-amber-300">This question is still being processed. Refresh history in a moment.</p>
            : activeHistory.status === 'failed' ? <p className="text-sm text-rose-700 dark:text-rose-300">{activeHistory.error_message || 'Answer generation failed.'}</p>
              : activeAnswer ? <>
                {activeHistory.status === 'unsupported' && <div className="rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">The selected PDF could not adequately support this answer.</div>}
                <article className="pdf-answer space-y-3 text-sm leading-6 text-slate-800 dark:text-slate-200">
                  <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
                    h1: ({ children }) => <h1 className="text-xl font-bold text-slate-900 dark:text-white">{children}</h1>,
                    h2: ({ children }) => <h2 className="pt-2 text-lg font-bold text-slate-900 dark:text-white">{children}</h2>,
                    h3: ({ children }) => <h3 className="pt-1 text-base font-bold text-slate-900 dark:text-white">{children}</h3>,
                    p: ({ children }) => <p>{children}</p>,
                    ul: ({ children }) => <ul className="list-disc space-y-1 pl-5">{children}</ul>,
                    ol: ({ children }) => <ol className="list-decimal space-y-1 pl-5">{children}</ol>,
                    li: ({ children }) => <li className="pl-1">{children}</li>,
                    table: ({ children }) => <div className="my-3 overflow-x-auto"><table className="w-full border-collapse text-left text-xs">{children}</table></div>,
                    thead: ({ children }) => <thead className="bg-slate-100 dark:bg-slate-800">{children}</thead>,
                    th: ({ children }) => <th className="border border-slate-200 dark:border-slate-700 px-3 py-2 font-bold">{children}</th>,
                    td: ({ children }) => <td className="border border-slate-200 dark:border-slate-700 px-3 py-2 align-top">{children}</td>,
                    blockquote: ({ children }) => <blockquote className="border-l-2 border-indigo-400 pl-3 text-slate-600 dark:text-slate-300">{children}</blockquote>,
                    code: ({ children }) => <code className="rounded bg-slate-100 dark:bg-slate-800 px-1 py-0.5 text-xs">{children}</code>,
                    a: ({ children }) => <span className="text-indigo-700 dark:text-indigo-300">{children}</span>,
                  }}>{(answerSections && 'answer' in answerSections ? answerSections.answer : activeAnswer)}</ReactMarkdown>
                </article>
                {activeHistory.source_pages?.length > 0 && (
                  <div className="border-t border-slate-200 dark:border-slate-800 pt-4">
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">Source References</h3>
                    <ul className="mt-2 space-y-2">
                      {activeHistory.source_pages.map((source) => (
                        <li key={source.page} className="flex items-start gap-3 text-xs text-slate-600 dark:text-slate-300">
                          <div className="min-w-0 flex-1">
                            <p className="font-semibold text-slate-800 dark:text-slate-100">Page {source.page}</p>
                            {source.excerpt && <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2">{source.excerpt}</p>}
                          </div>
                          <button
                            type="button"
                            onClick={() => selectedDocument && void openPdfSourcePage(selectedDocument, source.page)}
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
                Subject question history
              </h3>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">Most recent first</p>
          </div>
          <button
            type="button"
            onClick={() => void refreshHistory()}
            disabled={historyLoading}
            title="Refresh history"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-50 dark:hover:bg-slate-800"
          >
            <RotateCw className={`h-4 w-4 ${historyLoading ? "animate-spin" : ""}`} />
          </button>
        </div>
        {historyError ? (
          <div className="flex items-start gap-2 rounded-xl min-w-0 w-full border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 w-full min-w-0 max-w-none">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{historyError}</span>
          </div>
        ) : historyLoading && history.length === 0 ? (
          <div className="flex items-center gap-2 py-8 text-xs text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Loading saved questions...</span>
          </div>
        ) : history.length === 0 ? (
          <p className="py-8 text-xs text-slate-500">No saved questions for this subject yet.</p>
        ) : (
          <ul className="max-h-[720px] divide-y divide-slate-200/70 overflow-y-auto dark:divide-slate-800">
            {history.map((item) => {
              const isSelected = activeHistory?.id === item.id;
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
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                        {createdLabel && <span>{createdLabel}</span>}
                        {typeof item.marks === "number" && (
                          <span>· {item.marks} marks</span>
                        )}
                      </div>
                      <p className="mt-1 line-clamp-2 text-sm font-medium text-slate-900 dark:text-slate-100">
                        {item.question || "Saved question"}
                      </p>
                      {pdfName && (
                        <p className="mt-0.5 truncate text-xs text-slate-500">{pdfName}</p>
                      )}
                    </button>
                    <div className="flex shrink-0 flex-col items-end gap-1.5">
                      <span className="text-[10px] font-semibold tracking-wide text-emerald-600 uppercase">
                        Answered
                      </span>
                      <button
                        type="button"
                        onClick={() => setPendingDeleteItem(item)}
                        disabled={isDeleting}
                        title="Delete question"
                        className="rounded-lg p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                      >
                        {isDeleting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  {pendingDeleteItem && (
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
                  Delete question permanently?
                </h3>
                <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-300">
                  This question and its saved answer will be deleted permanently and cannot be recovered.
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
    </div>
                </li>
              );
            })}
          </ul>
        )}
      </aside>
    </section>
                          {pendingDeleteItem?.marks}
      </>
  
      
    );
};