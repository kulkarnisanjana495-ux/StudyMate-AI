import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowDown, ArrowRight, Bot, Check, Copy, Loader2, Lock } from 'lucide-react';
import { Alert } from '../components/ui/Alert';
import { AssistantMarkdown } from '../services/aiTutor/AssistantMarkdown';
import { copyTutorAnswerToClipboard } from '../services/aiTutor/answerClipboard';
import {
  findPairedAssistantMessage,
  getTutorAnswerElementId,
  getTutorQuestionElementId,
  scrollToTutorAnswerById,
} from '../services/aiTutor/answerNavigation';
import {
  getSharedTutorConversation,
  type SharedTutorConversation,
} from '../services/aiTutor/aiTutorService';

export const SharedAITutorPage: React.FC = () => {
  const { shareToken = '' } = useParams<{ shareToken: string }>();
  const [conversation, setConversation] = useState<SharedTutorConversation | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const [copyError, setCopyError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');

    void getSharedTutorConversation(shareToken)
      .then((data) => {
        if (!cancelled) setConversation(data);
      })
      .catch((loadError) => {
        if (!cancelled) {
          setConversation(null);
          setError(
            loadError instanceof Error
              ? loadError.message
              : 'This shared conversation link is invalid or has been revoked.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [shareToken]);

  const handleCopyAnswer = async (messageId: string, content: string, sourcePages: number[]) => {
    setCopyError('');
    const result = await copyTutorAnswerToClipboard(content, sourcePages);
    if (!result.ok) {
      setCopyError(result.error || 'Could not copy this response.');
      return;
    }
    setCopiedMessageId(messageId);
    window.setTimeout(() => {
      setCopiedMessageId((current) => (current === messageId ? null : current));
    }, 2000);
  };

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-3">
          <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400">
            <Bot className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-base font-bold text-slate-900 dark:text-white">
                {conversation ? conversation.title : 'Shared AI Tutor Conversation'}
              </h1>
              <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                <Lock className="h-3 w-3" aria-hidden="true" />
                Read-only
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {conversation
                ? `${conversation.expertise_level} level · Shared ${new Date(conversation.shared_at).toLocaleDateString()}`
                : 'StudyMate AI Tutor shared notes'}
            </p>
          </div>
        </div>
        <Link
          to="/modules/ai-tutor"
          className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-indigo-700"
        >
          Open StudyMate AI
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </div>

      {copyError && (
        <div className="mb-4">
          <Alert variant="warning" title="Clipboard" onDismiss={() => setCopyError('')}>
            {copyError}
          </Alert>
        </div>
      )}

      {loading && (
        <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-slate-200 bg-white py-16 text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
          <Loader2 className="h-6 w-6 animate-spin text-indigo-500" />
          Loading shared conversation...
        </div>
      )}

      {!loading && error && (
        <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-8 text-center dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">Conversation unavailable</h2>
          <p className="mx-auto max-w-md text-sm text-slate-600 dark:text-slate-400">{error}</p>
          <div>
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              Return to StudyMate AI
            </Link>
          </div>
        </div>
      )}

      {!loading && conversation && (
        <section
          aria-label="Shared conversation messages"
          className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 dark:border-slate-800 dark:bg-slate-900"
        >
          {conversation.messages.length === 0 ? (
            <p className="text-center text-sm text-slate-500 dark:text-slate-400">
              No messages were found in this shared conversation.
            </p>
          ) : (
            conversation.messages.map((message) => {
              const isCopied = copiedMessageId === message.id;
              const pairedAssistant = message.role === 'user'
                ? findPairedAssistantMessage(conversation.messages, message.id)
                : null;
              return (
                <article
                  key={message.id}
                  id={message.role === 'assistant' ? getTutorAnswerElementId(message.id) : getTutorQuestionElementId(message.id)}
                  tabIndex={message.role === 'assistant' ? -1 : undefined}
                  className={
                    'rounded-xl p-4 scroll-mt-4 focus:outline-none ' +
                    (message.role === 'user'
                      ? 'bg-indigo-50 dark:bg-indigo-950/30'
                      : 'border border-slate-200 dark:border-slate-800')
                  }
                >
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-indigo-600 dark:text-indigo-400">
                      {message.role === 'user' ? 'Student Question' : 'AI Tutor'}
                      {message.marks_requested && (
                        <span className="ml-2 font-medium normal-case text-slate-500 dark:text-slate-400">
                          {message.marks_requested}
                        </span>
                      )}
                    </p>
                    {message.role === 'user' && pairedAssistant && (
                      <button
                        type="button"
                        onClick={() => scrollToTutorAnswerById(pairedAssistant.id)}
                        aria-label="Go to Answer"
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-indigo-200/80 bg-white/90 px-2 text-[11px] font-medium text-indigo-700 transition-colors hover:border-indigo-300 hover:bg-indigo-100/70 dark:border-indigo-800/70 dark:bg-slate-900/90 dark:text-indigo-300 cursor-pointer"
                      >
                        <ArrowDown className="h-3 w-3" aria-hidden="true" />
                        <span>Go to Answer</span>
                      </button>
                    )}
                    {message.role === 'assistant' && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopyAnswer(message.id, message.content, message.source_pages)
                        }
                        aria-label={isCopied ? 'Copied response' : 'Copy AI Tutor response'}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-indigo-700 dark:hover:bg-indigo-950/40 dark:hover:text-indigo-300 cursor-pointer"
                      >
                        {isCopied ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                            <span>Copied!</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" aria-hidden="true" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                  {message.role === 'assistant' ? (
                    <div className="text-sm text-slate-700 dark:text-slate-300">
                      <AssistantMarkdown content={message.content} />
                    </div>
                  ) : (
                    <div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700 dark:text-slate-300">
                      {message.content}
                    </div>
                  )}
                  {message.role === 'assistant' && message.source_pages.length > 0 && (
                    <p className="mt-3 text-xs font-medium text-slate-500 dark:text-slate-400">
                      Source pages: {message.source_pages.join(', ')}
                    </p>
                  )}
                </article>
              );
            })
          )}
        </section>
      )}
    </div>
  );
};
