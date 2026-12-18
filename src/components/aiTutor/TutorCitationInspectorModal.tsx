import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpenCheck, CheckCircle2, ExternalLink, FileText, Loader2, ZoomIn, ZoomOut } from 'lucide-react';
import { Modal } from '../ui/Modal';
import {
  fetchTutorPageCitationDetail,
  getTutorPdfSignedUrl,
  type TutorDocument,
  type TutorMessage,
  type TutorSourceCitation,
} from '../../services/aiTutor/aiTutorService';

interface TutorCitationInspectorModalProps {
  isOpen: boolean;
  onClose: () => void;
  userId?: string;
  document: TutorDocument | null;
  message: TutorMessage | null;
  activePage: number | null;
  onSelectPage: (pageNumber: number) => void;
}

export const TutorCitationInspectorModal: React.FC<TutorCitationInspectorModalProps> = ({
  isOpen,
  onClose,
  userId,
  document,
  message,
  activePage,
  onSelectPage,
}) => {
  const [loadedCitation, setLoadedCitation] = useState<TutorSourceCitation | null>(null);
  const [citationLoading, setCitationLoading] = useState(false);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfRenderStatus, setPdfRenderStatus] = useState<'idle' | 'loading' | 'ready' | 'unavailable'>('idle');
  const [zoom, setZoom] = useState(1.15);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const pagesList = useMemo(
    () => (message?.source_pages || []).slice().sort((a, b) => a - b),
    [message?.source_pages],
  );

  const inlineCitations = useMemo(() => {
    if (!activePage || !message?.source_citations) return [];
    return message.source_citations.filter((c) => c.page_number === activePage);
  }, [activePage, message?.source_citations]);

  const effectiveCitations = useMemo(() => {
    if (inlineCitations.length > 0) return inlineCitations;
    return loadedCitation ? [loadedCitation] : [];
  }, [inlineCitations, loadedCitation]);

  const printedPageLabel = useMemo(
    () => effectiveCitations.find((c) => c.printed_page)?.printed_page || null,
    [effectiveCitations],
  );

  useEffect(() => {
    if (!isOpen || !activePage || !userId || !document?.id) {
      setLoadedCitation(null);
      return;
    }
    if (inlineCitations.length > 0) {
      setLoadedCitation(null);
      return;
    }

    let cancelled = false;
    setCitationLoading(true);
    void fetchTutorPageCitationDetail({
      userId,
      documentId: document.id,
      pageNumber: activePage,
      answerText: message?.content,
    })
      .then((detail) => {
        if (!cancelled) setLoadedCitation(detail);
      })
      .catch(() => {
        if (!cancelled) setLoadedCitation(null);
      })
      .finally(() => {
        if (!cancelled) setCitationLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, activePage, userId, document?.id, message?.content, inlineCitations.length]);

  useEffect(() => {
    if (!isOpen || !document?.storage_path) {
      setPdfUrl(null);
      setPdfRenderStatus('idle');
      return;
    }

    let cancelled = false;
    setPdfRenderStatus('loading');
    void getTutorPdfSignedUrl(document.storage_path)
      .then((url) => {
        if (!cancelled) {
          setPdfUrl(url);
          if (!url) setPdfRenderStatus('unavailable');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPdfUrl(null);
          setPdfRenderStatus('unavailable');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, document?.storage_path]);

  useEffect(() => {
    if (!isOpen || !pdfUrl || !activePage) return;

    let cancelled = false;
    let pdfProxy: { destroy: () => Promise<void> } | null = null;
    setPdfRenderStatus('loading');

    void (async () => {
      try {
        const [pdfjsLib, workerModule] = await Promise.all([
          import('pdfjs-dist'),
          import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
        ]);
        if (workerModule?.default) {
          pdfjsLib.GlobalWorkerOptions.workerSrc = workerModule.default;
        }
        const doc = await pdfjsLib.getDocument({
          url: pdfUrl,
          useSystemFonts: true,
          isEvalSupported: false,
        }).promise;
        pdfProxy = doc;
        if (cancelled) return;

        if (activePage < 1 || activePage > doc.numPages) {
          setPdfRenderStatus('unavailable');
          return;
        }

        const page = await doc.getPage(activePage);
        if (cancelled) return;

        const canvas = canvasRef.current;
        if (!canvas) {
          setPdfRenderStatus('unavailable');
          return;
        }
        const viewport = page.getViewport({ scale: zoom });
        const context = canvas.getContext('2d', { alpha: false });
        if (!context) {
          setPdfRenderStatus('unavailable');
          return;
        }

        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({ canvasContext: context, viewport }).promise;
        if (!cancelled) {
          setPdfRenderStatus('ready');
        }
      } catch {
        if (!cancelled) {
          setPdfRenderStatus('unavailable');
        }
      }
    })();

    return () => {
      cancelled = true;
      void pdfProxy?.destroy().catch(() => undefined);
    };
  }, [isOpen, pdfUrl, activePage, zoom]);

  const handleOpenPdfPageInNewTab = async (pageNumber: number) => {
    if (!Number.isInteger(pageNumber) || pageNumber < 1) return;
    let targetUrl = pdfUrl;
    if (!targetUrl && document?.storage_path) {
      targetUrl = await getTutorPdfSignedUrl(document.storage_path);
      if (targetUrl) setPdfUrl(targetUrl);
    }
    if (!targetUrl) return;
    const baseUrl = targetUrl.split('#')[0];
    const pageUrl = `${baseUrl}#page=${pageNumber}`;
    window.open(pageUrl, '_blank', 'noopener,noreferrer');
  };

  if (!isOpen || !activePage) return null;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={document ? `${document.title} — PDF Evidence` : 'PDF Source Evidence'}
      description="Inspect the retrieved supporting textbook passage alongside the original PDF page."
      maxWidth="xl"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleOpenPdfPageInNewTab(activePage)}
              disabled={!pdfUrl && !document?.storage_path}
              title={`Open uploaded PDF at page ${activePage} in a new tab`}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-bold text-white transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
            >
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              PDF Page {activePage}
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </button>
            {printedPageLabel && (
              <span className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 dark:border-amber-700/70 dark:bg-amber-950/50 dark:text-amber-200">
                Printed Book Page {printedPageLabel}
              </span>
            )}
          </div>

          {pagesList.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Cited pages:</span>
              {pagesList.map((pageNum) => (
                <button
                  key={pageNum}
                  type="button"
                  onClick={() => onSelectPage(pageNum)}
                  className={
                    'rounded-md px-2 py-1 text-xs font-semibold transition-colors cursor-pointer ' +
                    (pageNum === activePage
                      ? 'bg-indigo-600 text-white'
                      : 'border border-slate-200 bg-white text-slate-700 hover:bg-indigo-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-indigo-950/40')
                  }
                >
                  p{pageNum}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <section className="flex flex-col space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between gap-2">
              <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                Supporting Extracted Passage
              </h4>
              {effectiveCitations[0] && (
                <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                  {effectiveCitations[0].verification_status === 'visual_verified'
                    ? 'Verified Diagram / OCR'
                    : 'Verified Chunk Passage'}
                </span>
              )}
            </div>

            {citationLoading ? (
              <div className="flex items-center gap-2 py-8 text-xs text-slate-500 dark:text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
                Loading verified PDF passage...
              </div>
            ) : effectiveCitations.length > 0 ? (
              <div className="max-h-[52vh] space-y-3 overflow-y-auto pr-1">
                {effectiveCitations.map((citation) => (
                  <div
                    key={`${citation.page_number}-${citation.chunk_index}`}
                    className="space-y-2 rounded-lg border border-slate-200/80 bg-slate-50/70 p-3 dark:border-slate-700/70 dark:bg-slate-800/50"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                      <span>{citation.heading || `PDF Page ${citation.page_number}`}</span>
                      {citation.chunk_index >= 0 && (
                        <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10px] text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                          Chunk c{citation.chunk_index}
                        </span>
                      )}
                    </div>

                    {citation.supported_claims.length > 0 && (
                      <div className="rounded-md bg-emerald-50/80 p-2 dark:bg-emerald-950/30">
                        <p className="text-[10px] font-bold uppercase tracking-wide text-emerald-800 dark:text-emerald-300">
                          Verified Answer Points From This Page
                        </p>
                        <ul className="mt-1 list-disc space-y-1 pl-4 text-xs text-emerald-900 dark:text-emerald-100">
                          {citation.supported_claims.slice(0, 4).map((claim, idx) => (
                            <li key={idx}>{claim}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <blockquote className="border-l-2 border-indigo-400 pl-3 text-xs leading-relaxed text-slate-700 whitespace-pre-wrap dark:text-slate-200">
                      {citation.excerpt}
                    </blockquote>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-slate-300 p-4 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
                No indexed passage snippet was returned for PDF page {activePage}. Inspect the original page preview on the right.
              </div>
            )}
          </section>

          <section className="flex flex-col space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between gap-2">
              <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-indigo-700 dark:text-indigo-400">
                <BookOpenCheck className="h-4 w-4" aria-hidden="true" />
                Original PDF Page Preview
              </h4>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(0.75, Number((z - 0.15).toFixed(2))))}
                  aria-label="Zoom out PDF page"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <span className="px-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(2.0, Number((z + 0.15).toFixed(2))))}
                  aria-label="Zoom in PDF page"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="relative flex max-h-[52vh] min-h-60 items-start justify-center overflow-auto rounded-lg border border-slate-200 bg-slate-100/80 p-2 dark:border-slate-800 dark:bg-slate-950/70">
              {pdfRenderStatus === 'loading' && (
                <div className="flex items-center gap-2 self-center py-10 text-xs text-slate-500 dark:text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
                  Rendering PDF page {activePage}...
                </div>
              )}
              {pdfRenderStatus === 'unavailable' && (
                <div className="self-center p-4 text-center text-xs text-slate-500 dark:text-slate-400">
                  Original PDF preview could not be loaded for this page. Use the extracted supporting passage on the left to verify the text.
                </div>
              )}
              <canvas
                ref={canvasRef}
                className={
                  pdfRenderStatus === 'ready'
                    ? 'mx-auto h-auto max-w-full rounded shadow-sm'
                    : 'hidden'
                }
              />
            </div>
          </section>
        </div>
      </div>
    </Modal>
  );
};
