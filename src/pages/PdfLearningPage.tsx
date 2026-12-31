import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, BookOpen, Check, ChevronDown, FileText, FolderPlus, Loader2, RefreshCw, Trash2, UploadCloud, X } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { Button } from '../components/ui/Button';
import { Modal } from '../components/ui/Modal';
import { PdfQuestionPanel } from '../components/rag/PdfQuestionPanel';
import {
  createPdfSubject,
  deletePdfDocument,
  listPdfDocuments,
  listPdfSubjects,
  type PdfDocument,
  type PdfSubject,
  uploadPdf,
} from '../services/pdfLearning/pdfLearningService';
import { processPdfDocument } from '../services/pdfLearning/questionService';

type UploadState = { name: string; progress: number; status: 'uploading' | 'preparing' | 'done' | 'error'; message?: string };

const formatSize = (bytes: number) => bytes < 1024 * 1024
  ? `${Math.max(1, Math.round(bytes / 1024))} KB`
  : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

const formatDate = (value: string) => new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium', timeStyle: 'short',
}).format(new Date(value));

export const PdfLearningPage: React.FC = () => {
  const { user } = useAuth();
  const inputRef = useRef<HTMLInputElement>(null);
  const [subjects, setSubjects] = useState<PdfSubject[]>([]);
  const [selectedSubject, setSelectedSubject] = useState('');
  const [documents, setDocuments] = useState<PdfDocument[]>([]);
  const [selectedDocumentId, setSelectedDocumentId] = useState('');
  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState('');
  const [uploadStates, setUploadStates] = useState<UploadState[]>([]);
  const [dragging, setDragging] = useState(false);
  const [subjectModalOpen, setSubjectModalOpen] = useState(false);
  const [newSubjectName, setNewSubjectName] = useState('');
  const [creatingSubject, setCreatingSubject] = useState(false);
  const [deletingDocument, setDeletingDocument] = useState<PdfDocument | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [processing, setProcessing] = useState(false);
  const uploadLock = useRef(false);
  const uploading = uploadStates.some((item) => item.status !== 'error');

  const refresh = useCallback(async (isRefresh = false) => {
    if (!user?.id) return;
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setPageError('');
    try {
      const nextSubjects = await listPdfSubjects();
      setSubjects(nextSubjects);
      const validSubject = nextSubjects.some((subject) => subject.id === selectedSubject);
      const nextSubjectId = validSubject ? selectedSubject : nextSubjects[0]?.id || '';
      setSelectedSubject(nextSubjectId);
      const nextDocuments = await listPdfDocuments(nextSubjectId || undefined);
      setDocuments(nextDocuments);
    } catch (error) {
      setPageError(error instanceof Error ? error.message : 'Could not load your PDF library.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.id, selectedSubject]);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    let cancelled = false;
    if (!selectedSubject) { setDocuments([]); return; }
    setLoading(true);
    setPageError('');
    listPdfDocuments(selectedSubject)
      .then((result) => { if (!cancelled) setDocuments(result); })
      .catch((error: unknown) => { if (!cancelled) setPageError(error instanceof Error ? error.message : 'Could not load your documents.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [selectedSubject]);

  useEffect(() => {
    if (!documents.some((document) => document.id === selectedDocumentId)) {
      setSelectedDocumentId(documents.find((document) => document.processing_status === 'ready')?.id || documents[0]?.id || '');
    }
  }, [documents, selectedDocumentId]);

  const handleCreateSubject = async (event: React.FormEvent) => {
    event.preventDefault();
    if (creatingSubject) return;
    setCreatingSubject(true);
    setPageError('');
    try {
      const subject = await createPdfSubject(newSubjectName);
      setSubjects((current) => [...current, subject].sort((a, b) => a.name.localeCompare(b.name)));
      setSelectedSubject(subject.id);
      setNewSubjectName('');
      setSubjectModalOpen(false);
    } catch (error) {
      setPageError(error instanceof Error ? error.message : 'Could not create this subject.');
    } finally { setCreatingSubject(false); }
  };

  const handleFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (!files.length) return;
    if (!selectedSubject) { setPageError('Choose or create a subject before uploading PDFs.'); return; }
    if (uploadLock.current || processing) return;
    uploadLock.current = true;
    setPageError('');
    setUploadStates(files.map((file) => ({ name: file.name, progress: 0, status: 'uploading' })));
    for (const [index, file] of files.entries()) {
      try {
        const document = await uploadPdf(file, selectedSubject, (progress) => {
          setUploadStates((current) => current.map((item, i) => i === index ? { ...item, progress } : item));
        });
        setDocuments((current) => [document, ...current.filter((item) => item.id !== document.id)]);
        setSelectedDocumentId(document.id);
        setUploadStates(current => current.map((item,i) => i === index ? { ...item, status:'preparing', progress:100 } : item));
        await processPdfDocument(document.id);
        setUploadStates(current => current.map((item,i) => i === index ? { ...item, status:'done' } : item));
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Upload failed. Please retry.';
        setUploadStates((current) => current.map((item, i) => i === index ? { ...item, status: 'error', message } : item));
      }
    }
    uploadLock.current = false;
    setUploadStates((current) => current.filter((item) => item.status === 'error'));
    if (inputRef.current) inputRef.current.value = '';
    await refresh(true);
  };

  const confirmDelete = async () => {
    if (!deletingDocument || deleting) return;
    setDeleting(true);
    setDeleteError('');
    try {
      await deletePdfDocument(deletingDocument);
      setDocuments((current) => current.filter((item) => item.id !== deletingDocument.id));
      setDeletingDocument(null);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : 'Could not remove this document.');
    } finally { setDeleting(false); }
  };

  const openPicker = () => {
    if (!selectedSubject) setPageError('Choose or create a subject before uploading PDFs.');
    else inputRef.current?.click();
  };

  const selectedDocument = documents.find((document) => document.id === selectedDocumentId) || null;
  const [, checkClaim] = useState(0);
  useEffect(() => {
    if (selectedDocument?.processing_status !== 'processing' || !selectedDocument.processing_started_at) return;
    const remaining = Date.parse(selectedDocument.processing_started_at) + 15 * 60_000 - Date.now();
    if (remaining > 0) {
      const timer = window.setTimeout(() => checkClaim(n => n + 1), remaining + 100);
      return () => window.clearTimeout(timer);
    }
  }, [selectedDocument]);
  const processingIsStale = selectedDocument?.processing_status === 'processing'
    && Boolean(selectedDocument.processing_started_at)
    && Date.now() - new Date(selectedDocument.processing_started_at as string).getTime() > 15 * 60 * 1000;
  const canProcess = selectedDocument && ['uploaded', 'failed','ready'].includes(selectedDocument.processing_status) || processingIsStale;

  const handleProcessDocument = async () => {
    if (!selectedDocument || processing || !canProcess) return;
    setProcessing(true);
    setPageError('');
    try {
      await processPdfDocument(selectedDocument.id, selectedDocument.processing_status==='ready');
      const refreshed = await listPdfDocuments(selectedSubject);
      setDocuments(refreshed);
      setUploadStates(current => current.filter(item => item.name !== selectedDocument.filename));
    } catch (error) {
      setPageError(error instanceof Error ? error.message : 'Could not process this PDF. Retry in a moment.');
      try { setDocuments(await listPdfDocuments(selectedSubject)); } catch { /* Keep the original status visible. */ }
    } finally { setProcessing(false); }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <section className="rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 sm:p-8 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-5">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-2xl bg-indigo-600 text-white flex items-center justify-center"><BookOpen className="w-6 h-6" /></div>
            <div>
              <span className="text-[11px] uppercase tracking-wider font-bold text-indigo-600 dark:text-indigo-400">Your study library</span>
              <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">AI PDF Learning</h1>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Organize course PDFs by subject and keep them in your private library.</p>
            </div>
          </div>
          <Button variant="outline" onClick={() => void refresh(true)} disabled={refreshing || uploading} leftIcon={<RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />}>Refresh library</Button>
        </div>
      </section>

      {pageError && <div role="alert" className="flex items-start gap-3 rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 p-4 text-sm text-rose-800 dark:text-rose-200"><AlertCircle className="w-5 h-5 shrink-0" /><span className="flex-1">{pageError}</span><button onClick={() => void refresh(true)} className="font-semibold underline">Retry</button></div>}

      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-end gap-3">
          <label className="flex-1 space-y-2">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Organize by subject</span>
            <span className="relative block">
              <select disabled={uploading || processing} value={selectedSubject} onChange={(event) => setSelectedSubject(event.target.value)} className="w-full appearance-none rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-4 py-3 pr-10 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500">
                <option value="">Select a subject</option>
                {subjects.map((subject) => <option key={subject.id} value={subject.id}>{subject.name}</option>)}
              </select>
              <ChevronDown className="pointer-events-none absolute right-3 top-3.5 w-4 h-4 text-slate-400" />
            </span>
          </label>
          <Button variant="outline" onClick={() => setSubjectModalOpen(true)} leftIcon={<FolderPlus className="w-4 h-4" />}>Create subject</Button>
        </div>

        <input ref={inputRef} type="file" accept=".pdf,application/pdf" multiple className="sr-only" onChange={(event) => event.target.files && void handleFiles(event.target.files)} />
        <div
          onDragEnter={(event) => { event.preventDefault(); setDragging(true); }}
          onDragOver={(event) => event.preventDefault()}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }}
          onDrop={(event) => { event.preventDefault(); setDragging(false); if (event.dataTransfer.files.length) void handleFiles(event.dataTransfer.files); }}
          className={`rounded-2xl border-2 border-dashed p-7 sm:p-10 text-center transition-colors ${dragging ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/30' : 'border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/40'}`}
        >
          <div className="mx-auto mb-3 w-12 h-12 rounded-2xl bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shadow-xs"><UploadCloud className="w-6 h-6" /></div>
          <h2 className="font-bold text-slate-900 dark:text-white">Drop PDFs here to upload</h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Multiple PDFs supported · Up to 25 MB each</p>
          <Button className="mt-4" onClick={openPicker} disabled={uploading || processing} leftIcon={<FileText className="w-4 h-4" />}>Choose PDF files</Button>
          {!selectedSubject && <p className="mt-3 text-xs text-amber-700 dark:text-amber-300">Select or create a subject first.</p>}
        </div>

        {uploadStates.length > 0 && <div className="space-y-2" aria-live="polite">{uploadStates.map((item, index) => (
          <div key={`${item.name}-${index}`} className={`rounded-xl border p-3 ${item.status === 'error' ? 'border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30' : 'border-indigo-100 dark:border-indigo-900 bg-indigo-50/60 dark:bg-indigo-950/20'}`}>
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200"><FileText className="w-4 h-4 shrink-0" /><span className="flex-1 truncate">{item.name}</span>{item.status === 'error' ? <X className="w-4 h-4 text-rose-500" /> : <span className="shrink-0">{item.status === 'done' ? 'Ready' : item.status === 'preparing' ? 'Extracting and indexing?' : item.progress+'%'}</span>}</div>
            {item.status === 'error' ? <p className="mt-1 pl-6 text-xs text-rose-700 dark:text-rose-300">{item.message}</p> : <div className="mt-2 ml-6 h-1.5 rounded-full bg-indigo-100 dark:bg-slate-800 overflow-hidden"><div className="h-full bg-indigo-600 transition-all" style={{ width: `${item.progress}%` }} /></div>}
          </div>
        ))}</div>}
      </section>

      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="flex items-center justify-between gap-3 p-5 border-b border-slate-100 dark:border-slate-800">
          <div><h2 className="font-bold text-slate-900 dark:text-white">Uploaded documents</h2><p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{subjects.find((subject) => subject.id === selectedSubject)?.name || 'Choose a subject to view its PDFs'}</p></div>
          {loading && <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />}
        </div>
        {loading ? <div className="p-10 text-center text-sm text-slate-500">Loading your documents…</div>
          : !selectedSubject ? <div className="p-10 text-center"><BookOpen className="w-8 h-8 mx-auto text-slate-300 dark:text-slate-700" /><p className="mt-3 text-sm font-semibold text-slate-700 dark:text-slate-300">Create a subject to start your library</p><p className="mt-1 text-xs text-slate-500">Subjects help keep your course material organized.</p></div>
            : documents.length === 0 ? <div className="p-10 text-center"><FileText className="w-8 h-8 mx-auto text-slate-300 dark:text-slate-700" /><p className="mt-3 text-sm font-semibold text-slate-700 dark:text-slate-300">No PDFs in this subject yet</p><p className="mt-1 text-xs text-slate-500">Upload your first course document above.</p></div>
              : <div className="divide-y divide-slate-100 dark:divide-slate-800">{documents.map((document) => <DocumentRow key={document.id} document={document} onDelete={() => { setDeleteError(''); setDeletingDocument(document); }} />)}</div>}
      </section>

      <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-end gap-3">
          <label className="flex-1 space-y-1.5"><span className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Select a PDF</span><select value={selectedDocumentId} onChange={(event) => setSelectedDocumentId(event.target.value)} disabled={!documents.length} className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm text-slate-900 dark:text-white disabled:opacity-60"><option value="">Choose a document</option>{documents.map((document) => <option key={document.id} value={document.id}>{document.filename} · {document.processing_status}</option>)}</select></label>
          {canProcess && <Button onClick={() => void handleProcessDocument()} isLoading={processing} disabled={processing || uploading}>{selectedDocument?.processing_status === 'failed' || processingIsStale ? 'Retry text extraction' : selectedDocument?.processing_status==='ready' ? 'Refresh PDF index' : 'Prepare for questions'}</Button>}
        </div>
        {selectedDocument?.error_message && <div role="status" className={`rounded-xl p-3 text-xs ${selectedDocument.processing_status === 'ready' ? 'border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200' : 'border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-200'}`}>{selectedDocument.error_message}</div>}
      </section>

      {selectedSubject && <PdfQuestionPanel key={selectedSubject} subjectId={selectedSubject} selectedDocument={selectedDocument} onSelectDocument={setSelectedDocumentId} />}

      <Modal isOpen={subjectModalOpen} onClose={() => !creatingSubject && setSubjectModalOpen(false)} title="Create a subject" description="Use a course or subject name to organize your PDFs.">
        <form onSubmit={(event) => void handleCreateSubject(event)} className="space-y-4">
          <label className="block space-y-1.5"><span className="text-xs font-semibold text-slate-700 dark:text-slate-300">Subject name</span><input autoFocus maxLength={100} value={newSubjectName} onChange={(event) => setNewSubjectName(event.target.value)} placeholder="e.g. Data Structures" className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" /></label>
          <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setSubjectModalOpen(false)} disabled={creatingSubject}>Cancel</Button><Button type="submit" isLoading={creatingSubject} disabled={!newSubjectName.trim()}>Create subject</Button></div>
        </form>
      </Modal>

      <Modal isOpen={Boolean(deletingDocument)} onClose={() => !deleting && setDeletingDocument(null)} title="Remove this PDF?" description="The file and its library record will be removed from your account.">
        {deleteError && <p role="alert" className="mb-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 p-3 text-xs text-rose-700 dark:text-rose-300">{deleteError}</p>}
        <p className="mb-5 text-sm text-slate-600 dark:text-slate-300">{deletingDocument?.filename}</p>
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setDeletingDocument(null)} disabled={deleting}>Cancel</Button><Button variant="danger" onClick={() => void confirmDelete()} isLoading={deleting} leftIcon={<Trash2 className="w-4 h-4" />}>Remove PDF</Button></div>
      </Modal>
    </div>
  );
};

const DocumentRow: React.FC<{ document: PdfDocument; onDelete: () => void }> = ({ document, onDelete }) => {
  const status = document.processing_status;
  return <div className="flex items-center gap-3 sm:gap-4 p-4 sm:px-5">
    <div className="w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0"><FileText className="w-5 h-5" /></div>
    <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold text-slate-900 dark:text-white" title={document.filename}>{document.filename}</p><p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">{formatSize(document.file_size)} <span className="px-1">·</span> {formatDate(document.created_at)}</p>{document.error_message && <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">{document.error_message}</p>}</div>
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-bold capitalize ${status === 'uploaded' || status === 'ready' ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300' : status === 'failed' ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300' : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'}`}>{status === 'uploaded' || status === 'ready' ? <Check className="w-3 h-3" /> : status === 'failed' ? <AlertCircle className="w-3 h-3" /> : <Loader2 className="w-3 h-3 animate-spin" />}{status}</span>
    <button type="button" onClick={onDelete} aria-label={`Remove ${document.filename}`} className="rounded-lg p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 transition-colors"><Trash2 className="w-4 h-4" /></button>
  </div>;
};
