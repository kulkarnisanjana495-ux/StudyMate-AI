import { TutorFigure } from '../components/aiTutor/TutorFigure';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown, Bot, Check, CheckCircle2, ChevronLeft, ChevronRight, FileText, History, Loader2, Pause, Pencil, Play, Plus, Share2, Sparkles, Square, Trash2, UploadCloud, Volume2, VolumeX, X } from 'lucide-react';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Modal } from '../components/ui/Modal';
import { useAuth } from '../hooks/useAuth';
import { isQuizDifficultyLocked } from '../services/aiTutor/quizDifficulty';
import { TutorPromptComposer } from '../components/aiTutor/TutorPromptComposer';
import { TutorClarificationCard } from '../components/aiTutor/TutorClarificationCard';
import { TutorShareModal } from '../components/aiTutor/TutorShareModal';
import { TutorCitationInspectorModal } from '../components/aiTutor/TutorCitationInspectorModal';
import { TutorCopyMenu, type TutorCopiedState } from '../components/aiTutor/TutorCopyMenu';
import { useTutorSpeechSynthesis } from '../hooks/useTutorVoice';
import { AssistantMarkdown } from '../services/aiTutor/AssistantMarkdown';
import { copyTextLinkToClipboard, copyTutorAnswerToClipboard } from '../services/aiTutor/answerClipboard';
import {
  findLatestAssistantMessage,
  findPairedAssistantMessage,
  getTutorAnswerElementId,
  getTutorQuestionElementId,
  scrollToTutorAnswerById,
} from '../services/aiTutor/answerNavigation';
import { buildAiTutorShareUrl } from '../services/aiTutor/shareUrl';
import { getTutorPdfReadinessBlockReason, resolveTutorConversationDocument } from '../services/aiTutor/conversationPdfContext';
import {
  countMcqsInAssistantMessage,
  detectDirectMcqRequest,
  extractExplicitDirectMcqCount,
  isMarksRelevantPrompt,
  parseExplicitMarksFromPrompt,
  resolveTutorMarksSelection,
  shouldPreserveEditedMcqIntent,
  type DirectMcqAnswerStyle,
} from '../../supabase/functions/_shared/aiTutorDirectMcq';
import {
  extractExplicitDifficultyFromPrompt,
  extractStudentFirstName,
  getTutorQuizTopic,
  hasExplicitExplanationIntent,
  resolvePendingClarificationReply,
  resolveTutorConditionalActionPlan,
  type TutorDifficulty,
  type TutorOutputIntent,
  type TutorPendingClarification,
} from '../services/aiTutor/intentDetection';
import {
  askTutor, cleanupIncompleteTutorConversations, countIncompleteTutorConversations, createTutorConversationShareLink,
  deleteTutorDocument, deleteAllTutorHistory, editTutorQuestion, previewDeleteAllTutorHistory,
  createTutorConversation, deleteTutorConversation, generateTutorQuiz, getTutorConversationShareStatus,
  listTutorAttempts, listTutorConversations, listTutorDocuments, listTutorMessages, listTutorQuizzes,
  loadTutorReview, processTutorPdf, resolveTutorEditMarks, revokeTutorConversationShareLink, saveTutorAnswers, startTutorAttempt,
  saveTutorMessages, submitTutorAttempt, updateTutorConversation, uploadTutorPdf,
} from '../services/aiTutor/aiTutorService';
import type {
  TutorAttempt, TutorConversation, TutorDocument, TutorExpertise, TutorMessage,
  TutorMode, TutorQuestion, TutorQuiz, TutorReviewKey,
} from '../services/aiTutor/aiTutorService';
import { TutorPersistencePendingError } from '../services/aiTutor/aiTutorService';

const levels: Array<{ value: TutorExpertise; description: string }> = [
  { value: 'beginner', description: 'Clear language and foundational ideas.' },
  { value: 'intermediate', description: 'Core concepts with useful technical detail.' },
  { value: 'expert', description: 'Precise terminology and deeper reasoning.' },
];

export const AITutorPage: React.FC = () => {
  const { user, profile } = useAuth();
  const studentDisplayName =
    profile?.name ||
    (typeof user?.user_metadata?.full_name === 'string' ? user.user_metadata.full_name : null) ||
    (typeof user?.user_metadata?.name === 'string' ? user.user_metadata.name : null);
  const [conversations, setConversations] = useState<TutorConversation[]>([]);
  const [documents, setDocuments] = useState<TutorDocument[]>([]);
  const [conversation, setConversation] = useState<TutorConversation | null>(null);
  const [messages, setMessages] = useState<TutorMessage[]>([]);
  const [preChatTurns, setPreChatTurns] = useState<Array<{ id: string; role: 'user' | 'assistant'; content: string }>>([]);
  const [transientMessageIds, setTransientMessageIds] = useState<Set<string>>(new Set());
  const hasGreetedWithNameRef = useRef(false);
  const [pendingSaveMessages, setPendingSaveMessages] = useState<TutorMessage[] | null>(null);
  const [quizzes, setQuizzes] = useState<TutorQuiz[]>([]);
  const [quiz, setQuiz] = useState<TutorQuiz | null>(null);
  const [attempt, setAttempt] = useState<TutorAttempt | null>(null);
  const [attempts, setAttempts] = useState<TutorAttempt[]>([]);
  const [questionIndex, setQuestionIndex] = useState(0);
  const [expertise, setExpertise] = useState<TutorExpertise | null>(null);
  const [mode, setMode] = useState<TutorMode | null>(null);
  const [prompt, setPrompt] = useState('');
  const [pendingClarification, setPendingClarification] = useState<TutorPendingClarification | null>(null);
  const inFlightSubmitRef = useRef(false);
  const [marks, setMarks] = useState('');
  const [customMarks, setCustomMarks] = useState('');
  const [topic, setTopic] = useState('');
  const [countChoice, setCountChoice] = useState('5');
  const [customCount, setCustomCount] = useState('');
  const [pendingDocument, setPendingDocument] = useState<TutorDocument | null>(null);
  const [pageLoading, setPageLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [uploadStatus, setUploadStatus] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [conversationToDelete, setConversationToDelete] = useState<TutorConversation | null>(null);
  const [documentToDelete, setDocumentToDelete] = useState<TutorDocument | null>(null);
  const [deletingConversationId, setDeletingConversationId] = useState<string | null>(null);
  const [deletingDocumentId, setDeletingDocumentId] = useState<string | null>(null);
  const [incompleteConversationCount, setIncompleteConversationCount] = useState<number | null>(null);
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [allHistoryCounts, setAllHistoryCounts] = useState<{ conversations: number; messages: number } | null>(null);
  const [deleteAllHistoryBusy, setDeleteAllHistoryBusy] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [copiedState, setCopiedState] = useState<TutorCopiedState | null>(null);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [shareLoading, setShareLoading] = useState(false);
  const [shareActionBusy, setShareActionBusy] = useState(false);
  const [activeShareToken, setActiveShareToken] = useState<string | null>(null);
  const [shareLinkCopied, setShareLinkCopied] = useState(false);
  const [shareError, setShareError] = useState('');
  const [citationInspector, setCitationInspector] = useState<{ message: TutorMessage; page: number } | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [editMarks, setEditMarks] = useState('');
  const [editCustomMarks, setEditCustomMarks] = useState('');
  const [editDifficulty, setEditDifficulty] = useState<TutorDifficulty>('intermediate');
  const [editOutputIntent, setEditOutputIntent] = useState<TutorOutputIntent>('explanation');
  const [editOriginalOutputIntent, setEditOriginalOutputIntent] = useState<TutorOutputIntent>('explanation');
  const [editMcqCount, setEditMcqCount] = useState('');
  const [editOriginalMcqCount, setEditOriginalMcqCount] = useState<number | null>(null);
  const [editValidationError, setEditValidationError] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const saveEditInFlightRef = useRef(false);
  const [highlightedAnswerId, setHighlightedAnswerId] = useState<string | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const conversationLoadSequence = useRef(0);
  const conversationDocument = resolveTutorConversationDocument(conversation, documents, user?.id || '');
  const pdfReadinessBlockReason = getTutorPdfReadinessBlockReason({
    isUploadInProgress: Boolean(uploadStatus),
    conversationDocument,
    pendingDocument: conversation ? null : pendingDocument,
  });
  const {
    isSupported: speechSynthesisSupported,
    speakingMessageId,
    isPaused: speechPaused,
    ttsError,
    clearTtsError,
    speakMessage,
    togglePause,
    stopSpeaking,
  } = useTutorSpeechSynthesis();

  const refreshLists = useCallback(async () => {
    if (!user?.id) {
      setConversations([]);
      setDocuments([]);
      setPageLoading(false);
      return;
    }
    setPageLoading(true);
    try {
      const [conversationRows, documentRows] = await Promise.all([
        listTutorConversations(user.id), listTutorDocuments(user.id),
      ]);
      setConversations(conversationRows);
      setDocuments(documentRows);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'AI Tutor could not load your saved work.');
    } finally {
      setPageLoading(false);
    }
  }, [user?.id]);

  useEffect(() => { void refreshLists(); }, [refreshLists]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  const handleGoToAnswer = useCallback((assistantMessageId: string) => {
    if (!scrollToTutorAnswerById(assistantMessageId)) return;
    setHighlightedAnswerId(assistantMessageId);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedAnswerId((current) => (current === assistantMessageId ? null : current));
    }, 1800);
  }, []);

  const clearActive = () => {
    if (inFlightSubmitRef.current) return;
    stopSpeaking();
    conversationLoadSequence.current += 1;
    setConversation(null);
    setMessages([]);
    setPreChatTurns([]);
    setTransientMessageIds(new Set());
    hasGreetedWithNameRef.current = false;
    setPendingSaveMessages(null);
    setQuizzes([]);
    setQuiz(null);
    setAttempt(null);
    setAttempts([]);
    setQuestionIndex(0);
    setExpertise(null);
    setMode(null);
    setPrompt('');
    setPendingClarification(null);
    inFlightSubmitRef.current = false;
    setPendingDocument(null);
    setMarks('');
    setCustomMarks('');
    setTopic('');
    setCountChoice('5');
    setCustomCount('');
    setError('');
    setNotice('');
    setCopiedState(null);
    setShareModalOpen(false);
    setActiveShareToken(null);
    setShareLinkCopied(false);
    setShareError('');
    setCitationInspector(null);
    setEditingMessageId(null);
    setEditDraft('');
    setEditMarks('');
    setEditCustomMarks('');
    setEditOutputIntent('explanation');
    setEditOriginalOutputIntent('explanation');
    setEditMcqCount('');
    setEditOriginalMcqCount(null);
    setEditValidationError('');
  };

  const startEditingQuestion = (message: TutorMessage) => {
    if (message.role !== 'user' || busy || savingEdit) return;
    setError('');
    setNotice('');
    setEditValidationError('');
    setEditingMessageId(message.id);
    setEditDraft(message.content);
    const targetIdx = messages.findIndex((item) => item.id === message.id);
    const priorForTarget = (targetIdx >= 0 ? messages.slice(0, targetIdx) : messages).map(
      ({ role, content }) => ({ role, content }),
    );
    const pairedAssistant = findPairedAssistantMessage(messages, message.id);
    const pairedMcqCount = pairedAssistant ? countMcqsInAssistantMessage(pairedAssistant.content) : 0;
    const directMcq = detectDirectMcqRequest(message.content, priorForTarget);
    const wasOriginalMcq =
      message.output_intent === 'mcq' ||
      (!message.marks_requested && (pairedMcqCount > 0 || directMcq.isDirectMcq));

    if (wasOriginalMcq) {
      const preservedCount = directMcq.hasExplicitCount
        ? directMcq.count
        : pairedMcqCount > 0
          ? pairedMcqCount
          : directMcq.count;
      setEditOutputIntent('mcq');
      setEditOriginalOutputIntent('mcq');
      setEditMcqCount(String(preservedCount));
      setEditOriginalMcqCount(preservedCount);
      setEditMarks('');
      setEditCustomMarks('');
      return;
    }

    setEditOutputIntent('explanation');
    setEditOriginalOutputIntent('explanation');
    setEditMcqCount('');
    setEditOriginalMcqCount(null);
    setEditDifficulty(message.difficulty_level || expertise || conversation?.expertise_level || 'intermediate');

    const marksApplicable = isMarksRelevantPrompt(message.content, priorForTarget, {
      originalMarksRequested: message.marks_requested,
      originalOutputIntent: 'explanation',
    });
    if (!marksApplicable) {
      setEditMarks('');
      setEditCustomMarks('');
      return;
    }
    const explicitPromptMarks = !message.marks_requested
      ? parseExplicitMarksFromPrompt(message.content)
      : null;
    const resolved = explicitPromptMarks
      ? { marks: explicitPromptMarks.marks, customMarks: explicitPromptMarks.customMarks }
      : resolveTutorEditMarks(message.marks_requested, null);
    setEditMarks(resolved.marks || '');
    setEditCustomMarks(
      resolved.marks === 'custom' && resolved.customMarks ? String(resolved.customMarks) : '',
    );
  };

  const cancelEditingQuestion = () => {
    if (savingEdit) return;
    setEditingMessageId(null);
    setEditDraft('');
    setEditMarks('');
    setEditCustomMarks('');
    setEditDifficulty(expertise || conversation?.expertise_level || 'intermediate');
    setEditOutputIntent('explanation');
    setEditOriginalOutputIntent('explanation');
    setEditMcqCount('');
    setEditOriginalMcqCount(null);
    setEditValidationError('');
  };

  const saveEditedQuestion = async (message: TutorMessage) => {
    if (!user || !conversation || saveEditInFlightRef.current || savingEdit) return;
    const trimmed = editDraft.trim();
    if (!trimmed) {
      setEditValidationError('Question cannot be empty.');
      return;
    }
    if (trimmed.length > 1500) {
      setEditValidationError('Enter a question of up to 1,500 characters.');
      return;
    }

    const targetIdx = messages.findIndex((item) => item.id === message.id);
    const priorForTarget = (targetIdx >= 0 ? messages.slice(0, targetIdx) : messages).map(
      ({ role, content }) => ({ role, content }),
    );
    const editContext = {
      originalQuestion: message.content,
      originalMarksRequested: message.marks_requested,
      originalOutputIntent: editOriginalOutputIntent,
      originalMcqCount: editOriginalMcqCount,
    };
    const editedDirectMcq = detectDirectMcqRequest(trimmed, priorForTarget, editContext);
    const switchedToExplanation =
      editOriginalOutputIntent === 'mcq' &&
      !editedDirectMcq.isDirectMcq &&
      hasExplicitExplanationIntent(trimmed) &&
      !shouldPreserveEditedMcqIntent(trimmed, priorForTarget, editContext);

    const resolvedOutputIntent: TutorOutputIntent =
      switchedToExplanation
        ? 'explanation'
        : editedDirectMcq.isDirectMcq || editOriginalOutputIntent === 'mcq'
          ? 'mcq'
          : 'explanation';

    if (resolvedOutputIntent === 'mcq') {
      const explicitCountInText = extractExplicitDirectMcqCount(trimmed);
      const countSource = editMcqCount.trim()
        ? Number(editMcqCount.trim())
        : explicitCountInText ?? editOriginalMcqCount ?? 5;
      if (!Number.isInteger(countSource) || countSource < 1 || countSource > 30) {
        setEditValidationError('MCQ count must be a positive whole number from 1 to 30.');
        return;
      }

      saveEditInFlightRef.current = true;
      setSavingEdit(true);
      setBusy(true);
      setEditValidationError('');
      setError('');
      setNotice('');
      stopSpeaking();

      try {
        if (pendingSaveMessages && pendingSaveMessages[0]?.conversation_id === conversation.id) {
          const saved = await saveTutorMessages(user.id, conversation.id, pendingSaveMessages);
          const savedById = new Map(saved.map((item) => [item.id, item]));
          setMessages((current) => current.map((item) => savedById.get(item.id) || item));
          setPendingSaveMessages(null);
        }

        const editResponse = await editTutorQuestion({
          conversationId: conversation.id,
          messageId: message.id,
          question: trimmed,
          marks: null,
          intent: 'mcq',
          mcqCount: countSource,
          mcqAnswerStyle: editedDirectMcq.answerStyle,
        });

        if (editResponse.mode === 'incremental') {
          const { editedMessage, regeneratedReply } = editResponse;
          setMessages((current) => {
            const targetIndex = current.findIndex((item) => item.id === editedMessage.id);
            if (targetIndex === -1) return [...current, editedMessage, regeneratedReply];
            return [...current.slice(0, targetIndex), editedMessage, regeneratedReply];
          });
        } else {
          setMessages(editResponse.messages);
        }
        cancelEditingQuestion();
        setConversations((current) => current.map((item) =>
          item.id === conversation.id ? { ...item, updated_at: new Date().toISOString() } : item));
        setNotice(`MCQ request updated (${countSource} questions regenerated).`);
      } catch (editError) {
        setError(
          (editError instanceof Error ? editError.message : 'Could not save the edited MCQ request.') +
          ' Your edited text has been preserved so you can retry.',
        );
      } finally {
        saveEditInFlightRef.current = false;
        setSavingEdit(false);
        setBusy(false);
      }
      return;
    }

    const marksApplicableForEdit = isMarksRelevantPrompt(trimmed, priorForTarget, editContext);
    const normalizedEditMarks = marksApplicableForEdit ? editMarks.trim().toLowerCase() : '';
    let parsedCustomMarks: number | undefined;
    if (marksApplicableForEdit && normalizedEditMarks === 'custom') {
      const numeric = Number(editCustomMarks);
      if (!Number.isInteger(numeric) || numeric < 1 || numeric > 100) {
        setEditValidationError('Custom marks must be a whole number from 1 to 100.');
        return;
      }
      parsedCustomMarks = numeric;
    } else if (
      marksApplicableForEdit &&
      normalizedEditMarks &&
      !['2', '5', '7', '10', '15'].includes(normalizedEditMarks)
    ) {
      setEditValidationError('Select 2, 5, 7, 10, 15, custom marks, or auto.');
      return;
    }

    const resolvedEdit = resolveTutorMarksSelection({
      prompt: trimmed,
      selectedMarks: normalizedEditMarks || null,
      customMarks: parsedCustomMarks ?? null,
      priorMessages: priorForTarget,
      originalQuestion: message.content,
      originalMarksRequested: message.marks_requested,
      originalOutputIntent: 'explanation',
    });

    saveEditInFlightRef.current = true;
    setSavingEdit(true);
    setBusy(true);
    setEditValidationError('');
    setError('');
    setNotice('');
    stopSpeaking();

    try {
      // If the conversation's latest message pair has not yet persisted, persist it first
      if (pendingSaveMessages && pendingSaveMessages[0]?.conversation_id === conversation.id) {
        const saved = await saveTutorMessages(user.id, conversation.id, pendingSaveMessages);
        const savedById = new Map(saved.map((item) => [item.id, item]));
        setMessages((current) => current.map((item) => savedById.get(item.id) || item));
        setPendingSaveMessages(null);
      }

      const editResponse = await editTutorQuestion({
        conversationId: conversation.id,
        messageId: message.id,
        question: trimmed,
        marks: resolvedEdit.marks,
        customMarks: resolvedEdit.customMarks,
        difficulty: editDifficulty,
        intent: 'explanation',
      });

      if (editResponse.mode === 'incremental') {
        const { editedMessage, regeneratedReply } = editResponse;
        setMessages((current) => {
          const targetIndex = current.findIndex((item) => item.id === editedMessage.id);
          if (targetIndex === -1) return [...current, editedMessage, regeneratedReply];
          return [...current.slice(0, targetIndex), editedMessage, regeneratedReply];
        });
      } else {
        setMessages(editResponse.messages);
      }
      setEditingMessageId(null);
      setEditDraft('');
      setEditMarks('');
      setEditCustomMarks('');
      setEditOutputIntent('explanation');
      setEditOriginalOutputIntent('explanation');
      setEditMcqCount('');
      setEditOriginalMcqCount(null);
      setConversations((current) => current.map((item) =>
        item.id === conversation.id ? { ...item, updated_at: new Date().toISOString() } : item));
      setNotice(
        resolvedEdit.marksApplicable && resolvedEdit.marks
          ? 'Question and marks updated; a fresh answer was generated.'
          : 'Question updated; a fresh answer was generated.',
      );
    } catch (editError) {
      // Preserve the student's edited question and marks so they can retry cleanly
      setError(
        (editError instanceof Error ? editError.message : 'Could not save the edited question.') +
        ' Your edited text has been preserved so you can retry.',
      );
    } finally {
      saveEditInFlightRef.current = false;
      setSavingEdit(false);
      setBusy(false);
    }
  };

  const handleCopyAnswer = async (
    message: TutorMessage,
    includeReferences: boolean,
  ): Promise<boolean> => {
    setError('');
    const result = await copyTutorAnswerToClipboard(message.content, message.source_pages, {
      includeReferences,
      sourceCitations: message.source_citations,
      sourceVisuals: message.source_visuals,
    });
    if (!result.ok) {
      setError(result.error || 'Could not copy the AI response.');
      return false;
    }
    const mode: TutorCopiedState['mode'] = includeReferences
      ? 'with_references'
      : 'without_references';
    setCopiedState({ messageId: message.id, mode });
    window.setTimeout(() => {
      setCopiedState((current) =>
        current?.messageId === message.id && current.mode === mode ? null : current,
      );
    }, 2500);
    return true;
  };

  const openShareModal = async () => {
    if (!user || !conversation) return;
    setShareModalOpen(true);
    setShareLoading(true);
    setShareError('');
    setCitationInspector(null);
    setShareLinkCopied(false);
    setActiveShareToken(null);
    try {
      if (pendingSaveMessages && pendingSaveMessages[0]?.conversation_id === conversation.id) {
        const saved = await saveTutorMessages(user.id, conversation.id, pendingSaveMessages);
        const savedById = new Map(saved.map((message) => [message.id, message]));
        setMessages((current) => current.map((message) => savedById.get(message.id) || message));
        setPendingSaveMessages(null);
      }
      const status = await getTutorConversationShareStatus(user.id, conversation.id);
      setActiveShareToken(status.isShared ? status.shareToken : null);
    } catch (statusError) {
      setShareError(statusError instanceof Error ? statusError.message : 'Could not check share status.');
    } finally {
      setShareLoading(false);
    }
  };

  const handleCreateShareLink = async () => {
    if (!user || !conversation || shareActionBusy) return;
    setShareActionBusy(true);
    setShareError('');
    setCitationInspector(null);
    try {
      if (pendingSaveMessages && pendingSaveMessages[0]?.conversation_id === conversation.id) {
        const saved = await saveTutorMessages(user.id, conversation.id, pendingSaveMessages);
        const savedById = new Map(saved.map((message) => [message.id, message]));
        setMessages((current) => current.map((message) => savedById.get(message.id) || message));
        setPendingSaveMessages(null);
      }
      const created = await createTutorConversationShareLink(user.id, conversation.id);
      setActiveShareToken(created.shareToken);
    } catch (createError) {
      setShareError(createError instanceof Error ? createError.message : 'Share link could not be created.');
    } finally {
      setShareActionBusy(false);
    }
  };

  const shareUrl = activeShareToken ? buildAiTutorShareUrl(activeShareToken) : null;

  const handleCopyShareLink = async () => {
    if (!shareUrl) return;
    setShareError('');
    setCitationInspector(null);
    const result = await copyTextLinkToClipboard(shareUrl);
    if (!result.ok) {
      setShareError(result.error || 'Could not copy the share link.');
      return;
    }
    setShareLinkCopied(true);
    window.setTimeout(() => setShareLinkCopied(false), 2000);
  };

  const handleNativeShare = async () => {
    if (!shareUrl || typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
      await handleCopyShareLink();
      return;
    }
    setShareError('');
    setCitationInspector(null);
    try {
      await navigator.share({
        title: conversation?.title || 'StudyMate AI Tutor Conversation',
        text: 'Read this StudyMate AI Tutor conversation:',
        url: shareUrl,
      });
    } catch (nativeError) {
      if (nativeError instanceof Error && nativeError.name === 'AbortError') return;
      await handleCopyShareLink();
    }
  };

  const handleRevokeShareLink = async () => {
    if (!user || !conversation || shareActionBusy) return;
    setShareActionBusy(true);
    setShareError('');
    setCitationInspector(null);
    try {
      await revokeTutorConversationShareLink(user.id, conversation.id);
      setActiveShareToken(null);
      setShareLinkCopied(false);
      setNotice('Share link revoked. Anyone holding the previous link can no longer view this chat.');
    } catch (revokeError) {
      setShareError(revokeError instanceof Error ? revokeError.message : 'Share link could not be revoked.');
    } finally {
      setShareActionBusy(false);
    }
  };

  const openConversation = async (item: TutorConversation) => {
    if (!user) return;
    if (pendingSaveMessages) {
      setError(pendingSaveMessages[0]?.conversation_id === item.id
        ? 'Save the generated response before reloading this conversation.'
        : 'Save the generated response before switching conversations.');
      return;
    }
    if (inFlightSubmitRef.current) return;
    const loadSequence = ++conversationLoadSequence.current;
    stopSpeaking();
    setError('');
    setNotice('');
    setPageLoading(true);
    setConversation(item);
    setExpertise(item.expertise_level);
    setMode(item.active_mode);
    setPendingClarification(null);
    inFlightSubmitRef.current = false;
    setMarks('');
    setCustomMarks('');
    setQuiz(null);
    setAttempt(null);
    setAttempts([]);
    setPrompt('');
    setTopic('');
    setPendingDocument(null);
    setEditingMessageId(null);
    setEditDraft('');
    setEditMarks('');
    setEditCustomMarks('');
    setEditValidationError('');
    try {
      const [savedMessages, savedQuizzes] = await Promise.all([
        listTutorMessages(user.id, item.id), listTutorQuizzes(user.id, item.id),
      ]);
      if (loadSequence !== conversationLoadSequence.current) return;
      setMessages(savedMessages);
      setPreChatTurns([]);
      setTransientMessageIds(new Set());
      hasGreetedWithNameRef.current = false;
      setQuizzes(savedQuizzes);
    } catch (loadError) {
      if (loadSequence === conversationLoadSequence.current) {
        setError(loadError instanceof Error ? loadError.message : 'This AI Tutor conversation could not be restored.');
      }
    } finally {
      if (loadSequence === conversationLoadSequence.current) {
        setPageLoading(false);
        setShowHistory(false);
      }
    }
  };

  const deleteConversation = async () => {
    if (!user || !conversationToDelete || deletingConversationId) return;
    const target = conversationToDelete;
    if (pendingSaveMessages?.[0]?.conversation_id === target.id) {
      setError('Save the generated response before deleting this conversation.');
      return;
    }
    setDeletingConversationId(target.id);
    setError('');
    try {
      await deleteTutorConversation(user.id, target.id);
      setConversations((current) => current.filter((item) => item.id !== target.id));
      if (conversation?.id === target.id) clearActive();
      setConversationToDelete(null);
      setNotice('Conversation deleted successfully.');
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'The conversation could not be deleted. Please retry.');
    } finally {
      setDeletingConversationId(null);
    }
  };

  const deleteDocument = async () => {
    if (!user || !documentToDelete || deletingDocumentId) return;
    const target = documentToDelete;
    const linkedConversation = conversation?.document_id === target.id
      ? conversation
      : conversations.find((item) => item.document_id === target.id) || null;
    setDeletingDocumentId(target.id);
    setError('');
    setNotice('');
    try {
      const result = await deleteTutorDocument(user.id, linkedConversation?.id || null, target.id);
      if (result.deleted) {
        setDocuments((current) => current.filter((item) => item.id !== target.id));
        setConversations((current) => current.map((item) => item.document_id === target.id
          ? { ...item, document_id: null } : item));
        setPendingDocument((current) => current?.id === target.id ? null : current);
      } else if (result.detached && linkedConversation) {
        setConversations((current) => current.map((item) => item.id === linkedConversation.id
          ? { ...item, document_id: null } : item));
      }
      setConversation((current) => current && linkedConversation && current.id === linkedConversation.id
        ? { ...current, document_id: null } : current);
      setDocumentToDelete(null);
      setNotice(result.deleted
        ? 'PDF attachment deleted successfully. Its file and extracted page data were removed.'
        : 'PDF removed from this conversation. The file was kept because another conversation still uses it.');
      await refreshLists();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'The AI Tutor PDF could not be deleted.');
      void refreshLists();
    } finally {
      setDeletingDocumentId(null);
    }
  };

  const previewIncompleteCleanup = async () => {
    if (!user || cleanupBusy) return;
    setCleanupBusy(true);
    setError('');
    try {
      setIncompleteConversationCount(await countIncompleteTutorConversations(user.id));
    } catch (previewError) {
      setError(previewError instanceof Error ? previewError.message : 'Incomplete conversations could not be checked.');
    } finally {
      setCleanupBusy(false);
    }
  };

  const cleanupIncompleteChats = async () => {
    if (!user || incompleteConversationCount === null || cleanupBusy) return;
    setCleanupBusy(true);
    setError('');
    try {
      const deletedIds = await cleanupIncompleteTutorConversations(user.id);
      const deletedSet = new Set(deletedIds);
      setConversations((current) => current.filter((item) => !deletedSet.has(item.id)));
      if (conversation && deletedSet.has(conversation.id)) clearActive();
      setIncompleteConversationCount(null);
      await refreshLists();
      const count = deletedIds.length;
      setNotice(count === 0 ? 'No incomplete conversations were found.' :
        count + ' incomplete ' + (count === 1 ? 'conversation' : 'conversations') + ' deleted.');
    } catch (cleanupError) {
      setError(cleanupError instanceof Error ? cleanupError.message : 'Incomplete conversations could not be deleted.');
      void refreshLists();
    } finally {
      setCleanupBusy(false);
    }
  };

  const previewAllHistoryDeletion = async () => {
    if (!user || deleteAllHistoryBusy) return;
    setDeleteAllHistoryBusy(true);
    setError('');
    try {
      setAllHistoryCounts(await previewDeleteAllTutorHistory(user.id));
    } catch (previewError) {
      setError(previewError instanceof Error ? previewError.message : 'AI Tutor history could not be checked.');
    } finally {
      setDeleteAllHistoryBusy(false);
    }
  };

  const confirmDeleteAllHistory = async () => {
    if (!user || !allHistoryCounts || deleteAllHistoryBusy) return;
    setDeleteAllHistoryBusy(true);
    setError('');
    try {
      const deleted = await deleteAllTutorHistory(user.id);
      setAllHistoryCounts(null);
      setConversations([]);
      if (conversation) clearActive();
      await refreshLists();
      setNotice('Deleted ' + deleted.conversations + ' conversations and ' + deleted.messages +
        ' messages. Your AI Tutor history is empty. Uploaded PDFs were kept.');
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'AI Tutor history could not be deleted. Please retry.');
      void refreshLists();
    } finally {
      setDeleteAllHistoryBusy(false);
    }
  };

  const dispatchQuestionRequest = async (input: {
    question: string;
    marks: string | null;
    customMarks?: number;
    difficulty?: TutorDifficulty;
    intent?: TutorOutputIntent;
    mcqCount?: number;
    mcqAnswerStyle?: DirectMcqAnswerStyle;
    quizMode?: 'direct' | 'interactive';
    quizTopic?: string;
  }) => {
    if (!user || inFlightSubmitRef.current || busy) return;
    if (pdfReadinessBlockReason) {
      setError(pdfReadinessBlockReason);
      return;
    }
    if (
      input.intent !== 'mcq' &&
      input.marks === 'custom' &&
      (!Number.isInteger(input.customMarks) || (input.customMarks ?? 0) < 1 || (input.customMarks ?? 0) > 100)
    ) {
      setError('Custom marks must be a positive whole number from 1 to 100.');
      return;
    }

    const activeExpertise: TutorExpertise = input.difficulty || expertise || conversation?.expertise_level || 'intermediate';
    const isInteractiveQuizLaunch = input.quizMode === 'interactive';
    inFlightSubmitRef.current = true;
    const previousChoice = pendingClarification;
    setPendingClarification(null);
    setBusy(true);
    setError('');
    setNotice('');

    let targetConversation = conversation;
    try {
      if (!targetConversation) {
        targetConversation = await createTutorConversation({
          userId: user.id,
          title: isInteractiveQuizLaunch
            ? (input.quizTopic || getTutorQuizTopic(input.question))
            : input.question,
          expertise: activeExpertise,
          mode: isInteractiveQuizLaunch ? 'quiz' : 'explanation',
          documentId: pendingDocument?.id || null,
        });
        setConversation(targetConversation);
        setConversations((current) => [targetConversation!, ...current]);
        setExpertise(activeExpertise);
        setMode(isInteractiveQuizLaunch ? 'quiz' : 'explanation');
        setPreChatTurns([]);
      } else if (isInteractiveQuizLaunch && targetConversation.active_mode !== 'quiz') {
        await updateTutorConversation(user.id, targetConversation.id, { active_mode: 'quiz' });
        setMode('quiz');
        setConversation((current) => current ? { ...current, active_mode: 'quiz' } : current);
      }

      if (isInteractiveQuizLaunch) {
        const resolvedTopic = (input.quizTopic || getTutorQuizTopic(input.question)).trim();
        setTopic(resolvedTopic);
        if (input.mcqCount && input.mcqCount >= 1 && input.mcqCount <= 30) {
          if (input.mcqCount === 5 || input.mcqCount === 10) {
            setCountChoice(String(input.mcqCount));
            setCustomCount('');
          } else {
            setCountChoice('custom');
            setCustomCount(String(input.mcqCount));
          }
          const generated = await generateTutorQuiz({
            conversationId: targetConversation.id,
            topic: resolvedTopic,
            questionCount: input.mcqCount,
          });
          const firstAttempt = await startTutorAttempt(user.id, generated.id);
          setQuizzes((current) => [generated, ...current]);
          setQuiz(generated);
          setAttempt(firstAttempt);
          setAttempts([firstAttempt]);
          setQuestionIndex(0);
          setPrompt('');
          setMarks('');
          setCustomMarks('');
          setPendingClarification(null);
          setNotice('Quiz created. Correct answers and explanations stay hidden until submission.');
        } else {
          setPrompt('');
          setMarks('');
          setCustomMarks('');
          setPendingClarification(null);
          setNotice('Quiz request detected. Choose the question count to continue.');
        }
        return;
      }

      const savedMessages = await askTutor({
        conversationId: targetConversation.id,
        question: input.question,
        marks: input.intent === 'mcq' ? null : input.marks,
        customMarks: input.intent === 'mcq' ? undefined : input.customMarks,
        difficulty: input.intent === 'mcq' ? undefined : input.difficulty,
        intent: input.intent,
        mcqCount: input.mcqCount,
        mcqAnswerStyle: input.mcqAnswerStyle,
      });

      setMessages((current) => [...current, ...savedMessages]);
      setPendingSaveMessages(null);
      setPendingClarification(null);
      setPrompt('');
      setMarks('');
      setCustomMarks('');
      setConversations((current) =>
        current.map((item) =>
          item.id === targetConversation?.id ? { ...item, updated_at: new Date().toISOString() } : item,
        ),
      );
    } catch (askError) {
      if (askError instanceof TutorPersistencePendingError && targetConversation) {
        setPendingSaveMessages(askError.messages);
        setMessages((current) => {
          const existingIds = new Set(current.map((message) => message.id));
          return [...current, ...askError.messages.filter((message) => !existingIds.has(message.id))];
        });
        setPendingClarification(null);
        setPrompt('');
        setMarks('');
        setCustomMarks('');
        setError('The answer was generated and is shown below, but history did not save it. Retry saving without generating it again.');
      } else {
        if (previousChoice) setPendingClarification(previousChoice);
        setError(
          (askError instanceof Error ? askError.message : 'AI Tutor could not answer.') +
            (targetConversation ? ' Your question is still preserved; please retry.' : ''),
        );
      }
    } finally {
      inFlightSubmitRef.current = false;
      setBusy(false);
    }
  };

  const appendLocalConversationalTurn = (userText: string, replyText: string) => {
    const turnSeed = Date.now();
    if (!conversation) {
      setPreChatTurns((current) => [
        ...current,
        { id: `pre-u-${turnSeed}`, role: 'user', content: userText },
        { id: `pre-a-${turnSeed}`, role: 'assistant', content: replyText },
      ]);
      setPrompt('');
      setError('');
      return;
    }
    const nowIso = new Date().toISOString();
    const userTurnId = `transient-u-${turnSeed}`;
    const assistantTurnId = `transient-a-${turnSeed + 1}`;
    const localPair: TutorMessage[] = [
      {
        id: userTurnId,
        conversation_id: conversation.id,
        user_id: user?.id || '',
        role: 'user',
        content: userText,
        source_pages: [],
        marks_requested: null,
        created_at: nowIso,
      },
      {
        id: assistantTurnId,
        conversation_id: conversation.id,
        user_id: user?.id || '',
        role: 'assistant',
        content: replyText,
        source_pages: [],
        marks_requested: null,
        created_at: nowIso,
      },
    ];
    setTransientMessageIds((current) => {
      const next = new Set(current);
      next.add(userTurnId);
      next.add(assistantTurnId);
      return next;
    });
    setMessages((current) => [...current, ...localPair]);
    setPrompt('');
    setError('');
  };

  const handleClarificationOutputType = (outputIntent: TutorOutputIntent) => {
    if (!pendingClarification || busy || inFlightSubmitRef.current) return;
    setError('');
    const originalQuestion = pendingClarification.question;

    if (outputIntent === 'explanation') {
      const explicitMarks = parseExplicitMarksFromPrompt(originalQuestion);
      const explicitDifficulty =
        (pendingClarification.stage === 'choose_output_type' ? pendingClarification.presetDifficulty : undefined) ||
        extractExplicitDifficultyFromPrompt(originalQuestion) ||
        undefined;
      if (explicitMarks && explicitDifficulty) {
        void dispatchQuestionRequest({
          question: originalQuestion,
          marks: explicitMarks.marks,
          customMarks: explicitMarks.customMarks,
          difficulty: explicitDifficulty,
          intent: 'explanation',
        });
        return;
      }
      if (explicitMarks) {
        setPendingClarification({
          stage: 'choose_difficulty',
          question: originalQuestion,
          marks: explicitMarks.marks,
          customMarks: explicitMarks.customMarks,
        });
        return;
      }
      setPendingClarification({
        stage: 'choose_marks',
        question: originalQuestion,
        ...(explicitDifficulty ? { presetDifficulty: explicitDifficulty } : {}),
      });
      return;
    }

    const explicitCount = extractExplicitDirectMcqCount(originalQuestion);
    if (explicitCount !== undefined) {
      void dispatchQuestionRequest({
        question: originalQuestion,
        marks: null,
        intent: 'mcq',
        mcqCount: explicitCount,
        mcqAnswerStyle: 'with_answers',
      });
      return;
    }
    setPendingClarification({
      stage: 'choose_mcq_count',
      question: originalQuestion,
      mcqAnswerStyle: 'with_answers',
      quizMode: 'direct',
    });
  };

  const handleClarificationMarks = (selectedMarks: string | null, selectedCustomMarks?: number) => {
    if (!pendingClarification || busy || inFlightSubmitRef.current) return;
    if (
      selectedMarks === 'custom' &&
      (!Number.isInteger(selectedCustomMarks) || (selectedCustomMarks ?? 0) < 1 || (selectedCustomMarks ?? 0) > 100)
    ) {
      setError('Custom marks must be a positive whole number from 1 to 100.');
      return;
    }
    const presetDifficulty =
      (pendingClarification.stage === 'choose_marks' ? pendingClarification.presetDifficulty : undefined) ||
      extractExplicitDifficultyFromPrompt(pendingClarification.question) ||
      undefined;
    if (presetDifficulty) {
      void dispatchQuestionRequest({
        question: pendingClarification.question,
        marks: selectedMarks,
        customMarks: selectedCustomMarks,
        difficulty: presetDifficulty,
        intent: 'explanation',
      });
      return;
    }
    setError('');
    setPendingClarification({
      stage: 'choose_difficulty',
      question: pendingClarification.question,
      marks: selectedMarks,
      customMarks: selectedCustomMarks,
    });
  };

  const handleClarificationDifficulty = (selectedDifficulty: TutorDifficulty) => {
    if (!pendingClarification || pendingClarification.stage !== 'choose_difficulty' || busy || inFlightSubmitRef.current) {
      return;
    }
    void dispatchQuestionRequest({
      question: pendingClarification.question,
      marks: pendingClarification.marks,
      customMarks: pendingClarification.customMarks,
      difficulty: selectedDifficulty,
      intent: 'explanation',
    });
  };

  const handleClarificationMcqCount = (count: number) => {
    if (!pendingClarification || busy || inFlightSubmitRef.current) return;
    if (!Number.isInteger(count) || count < 1 || count > 30) {
      setError('Enter a positive whole number of MCQs from 1 to 30.');
      return;
    }
    const quizMode =
      pendingClarification.stage === 'choose_mcq_count' ? pendingClarification.quizMode : 'direct';
    const mcqAnswerStyle =
      pendingClarification.stage === 'choose_mcq_count'
        ? pendingClarification.mcqAnswerStyle
        : 'with_answers';
    const quizTopic =
      pendingClarification.stage === 'choose_mcq_count' ? pendingClarification.topic : undefined;
    void dispatchQuestionRequest({
      question: pendingClarification.question,
      marks: null,
      intent: 'mcq',
      mcqCount: count,
      mcqAnswerStyle,
      quizMode,
      quizTopic,
    });
  };

  const handleClarificationCancel = () => {
    if (!pendingClarification || busy) return;
    setPrompt(pendingClarification.question);
    setPendingClarification(null);
    setError('');
  };

  const processSubmittedPrompt = async (rawValue: string) => {
    if (!user || busy || inFlightSubmitRef.current) return;
    const trimmed = rawValue.trim();
    if (!trimmed) return;

    if (pendingClarification) {
      const resolution = resolvePendingClarificationReply(trimmed, pendingClarification);
      if (resolution.type === 'output_type_selected') {
        setPrompt('');
        handleClarificationOutputType(resolution.outputIntent);
        return;
      }
      if (resolution.type === 'marks_selected') {
        setPrompt('');
        handleClarificationMarks(resolution.marks, resolution.customMarks);
        return;
      }
      if (resolution.type === 'difficulty_selected') {
        setPrompt('');
        handleClarificationDifficulty(resolution.difficulty);
        return;
      }
      if (resolution.type === 'mcq_count_selected') {
        setPrompt('');
        handleClarificationMcqCount(resolution.count);
        return;
      }
      if (resolution.type === 'invalid') {
        setError(resolution.error);
        return;
      }
      setPendingClarification(null);
    }

    const activeHistory = conversation
      ? messages.map(({ role, content }) => ({ role, content }))
      : preChatTurns.map(({ role, content }) => ({ role, content }));

    const actionPlan = resolveTutorConditionalActionPlan(trimmed, {
      hasConversationHistory: activeHistory.length > 0,
      priorMessages: activeHistory,
      hasPdf: Boolean(conversation ? conversationDocument : pendingDocument),
      displayName: studentDisplayName,
      greetingAlreadyUsed: hasGreetedWithNameRef.current,
      selectedComposerMarks: conversation ? marks || null : null,
      selectedComposerCustomMarks:
        conversation && marks === 'custom' && customMarks.trim()
          ? Number(customMarks)
          : null,
    });

    if (actionPlan.action === 'reply_locally') {
      if (extractStudentFirstName(studentDisplayName)) {
        hasGreetedWithNameRef.current = true;
      }
      appendLocalConversationalTurn(trimmed, actionPlan.reply || 'Hello! How can I help you today?');
      return;
    }

    if (pdfReadinessBlockReason) {
      setError(pdfReadinessBlockReason);
      return;
    }

    if (actionPlan.action === 'launch_quiz') {
      await dispatchQuestionRequest({
        question: trimmed,
        marks: null,
        intent: 'mcq',
        mcqCount: actionPlan.mcqCount,
        quizMode: 'interactive',
        quizTopic: actionPlan.quizTopic,
      });
      return;
    }

    if (actionPlan.action === 'generate_mcq') {
      await dispatchQuestionRequest({
        question: trimmed,
        marks: null,
        intent: 'mcq',
        mcqCount: actionPlan.mcqCount,
        mcqAnswerStyle: actionPlan.mcqAnswerStyle,
        quizMode: 'direct',
        quizTopic: actionPlan.quizTopic,
      });
      return;
    }

    if (actionPlan.action === 'ask_mcq_count') {
      setPrompt('');
      setError('');
      setPendingClarification({
        stage: 'choose_mcq_count',
        question: trimmed,
        mcqAnswerStyle: actionPlan.mcqAnswerStyle || 'with_answers',
        quizMode: 'direct',
        topic: actionPlan.quizTopic,
      });
      return;
    }

    if (actionPlan.action === 'generate_explanation') {
      if (
        marks === 'custom' &&
        !actionPlan.customMarks &&
        (!Number.isInteger(Number(customMarks)) || Number(customMarks) < 1 || Number(customMarks) > 100)
      ) {
        setError('Custom marks must be a positive whole number from 1 to 100.');
        return;
      }
      const latestTurnDifficulty = actionPlan.isFollowUp
        ? ([...messages].reverse().find((item) => item.difficulty_level)?.difficulty_level ??
            expertise ??
            conversation?.expertise_level ??
            'intermediate')
        : undefined;
      await dispatchQuestionRequest({
        question: trimmed,
        marks: actionPlan.marks ?? null,
        customMarks: actionPlan.customMarks,
        difficulty: actionPlan.difficulty ?? latestTurnDifficulty,
        intent: 'explanation',
      });
      return;
    }

    if (actionPlan.action === 'ask_difficulty') {
      setPrompt('');
      setError('');
      setPendingClarification({
        stage: 'choose_difficulty',
        question: trimmed,
        marks: actionPlan.marks ?? null,
        customMarks: actionPlan.customMarks,
      });
      return;
    }

    if (actionPlan.action === 'ask_marks') {
      setPrompt('');
      setError('');
      setPendingClarification({
        stage: 'choose_marks',
        question: trimmed,
        ...(actionPlan.difficulty ? { presetDifficulty: actionPlan.difficulty } : {}),
      });
      return;
    }

    setPrompt('');
    setError('');
    setPendingClarification({
      stage: 'choose_output_type',
      question: trimmed,
      ...(actionPlan.difficulty ? { presetDifficulty: actionPlan.difficulty } : {}),
    });
  };

  const continueFromQuestion = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    await processSubmittedPrompt(prompt);
  };

  const chooseExpertise = async (level: TutorExpertise) => {
    setExpertise(level);
    if (conversation) {
      setBusy(true);
      try {
        await updateTutorConversation(conversation.user_id, conversation.id, { expertise_level: level });
        setConversation((current) => current ? { ...current, expertise_level: level } : current);
      } catch (updateError) {
        setError(updateError instanceof Error ? updateError.message : 'The expertise level could not be saved.');
      } finally {
        setBusy(false);
      }
    }
  };

  const chooseMode = async (selectedMode: TutorMode) => {
    setMode(selectedMode);
    setPendingClarification(null);
    setError('');
    if (conversation && user) {
      setBusy(true);
      try {
        await updateTutorConversation(user.id, conversation.id, { active_mode: selectedMode });
        setConversation((current) => current ? { ...current, active_mode: selectedMode } : current);
      } catch (modeError) {
        setError(modeError instanceof Error ? modeError.message : 'The learning mode could not be saved.');
      } finally {
        setBusy(false);
      }
    }
  };

  const attachDocument = async (document: TutorDocument | null): Promise<boolean> => {
    if (document && document.status !== 'ready') {
      setError('Wait until this PDF finishes indexing before attaching it.');
      return false;
    }
    if (conversation && user) {
      setBusy(true);
      try {
        await updateTutorConversation(user.id, conversation.id, { document_id: document?.id || null });
        setConversation((current) => current?.id === conversation.id
          ? { ...current, document_id: document?.id || null } : current);
        setNotice(document ? 'PDF attached. New answers can use its text and page numbers.' : 'PDF detached. You can continue with general AI chat.');
        return true;
      } catch (attachError) {
        setError(attachError instanceof Error ? attachError.message : 'The PDF could not be attached.');
        return false;
      } finally {
        setBusy(false);
      }
    } else {
      setPendingDocument(document);
      if (document) setNotice('PDF selected. It will be attached to the next conversation.');
      return true;
    }
  };

  const handleRetryDocumentProcessing = async (document: TutorDocument) => {
    if (!user || uploadStatus) return;
    setError('');
    setNotice('');
    setUploadStatus(`Re-indexing ${document.title}...`);
    try {
      const processed = await processTutorPdf(document.id, {
        storagePath: document.storage_path,
        userId: user.id,
        onProgress: setUploadStatus,
      });
      const ready: TutorDocument = {
        ...document,
        status: 'ready',
        page_count: processed.pageCount ?? document.page_count,
        visual_count: processed.visualCount,
        has_scanned_pages: processed.hasScannedPages,
        error_message: null,
      };
      setDocuments((current) => current.map((item) => item.id === ready.id ? ready : item));
      setNotice(`${document.title} is indexed and ready for questions.`);
      await refreshLists();
    } catch (retryError) {
      setError(retryError instanceof Error ? retryError.message : 'PDF indexing could not be completed.');
      await refreshLists();
    } finally {
      setUploadStatus('');
    }
  };

  const handleUpload = async (file?: File) => {
    if (!user || !file) return;
    setError('');
    setNotice('');
    setUploadStatus('Uploading PDF...');
    try {
      const uploading = await uploadTutorPdf(user.id, file);
      setDocuments((current) => [uploading, ...current]);
      setUploadStatus('Extracting PDF text and visual diagrams...');
      const processed = await processTutorPdf(uploading.id, {
        file,
        userId: user.id,
        onProgress: setUploadStatus,
      });
      const ready: TutorDocument = {
        ...uploading,
        status: 'ready',
        page_count: processed.pageCount ?? uploading.page_count,
        visual_count: processed.visualCount,
        has_scanned_pages: processed.hasScannedPages,
      };
      setDocuments((current) => current.map((item) => item.id === ready.id ? ready : item));
      const attached = await attachDocument(ready);
      if (!attached) {
        setError('The PDF is ready, but could not be attached to this conversation. You can continue with general AI chat.');
        await refreshLists();
        return;
      }
      setNotice(
        processed.visualCount > 0
          ? `PDF ready with ${processed.visualCount} extracted diagram${processed.visualCount === 1 ? '' : 's'}. AI Tutor can use its text, visuals, and page citations.`
          : 'PDF ready. AI Tutor can use its extracted content and cite page numbers.',
      );
      await refreshLists();
    } catch (uploadError) {
      const message = uploadError instanceof Error ? uploadError.message : 'The AI Tutor PDF could not be uploaded or processed.';
      setUploadStatus('Failed');
      setError(message + ' You can continue chatting without the PDF.');
      await refreshLists();
    } finally {
      setUploadStatus('');
    }
  };

  const sendExplanation = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!conversation) return;
    await processSubmittedPrompt(prompt);
  };

  const retrySaveGeneratedAnswer = async () => {
    if (!user || !pendingSaveMessages || busy) return;
    setBusy(true);
    setError('');
    try {
      const saved = await saveTutorMessages(user.id, pendingSaveMessages[0].conversation_id, pendingSaveMessages);
      const savedById = new Map(saved.map((message) => [message.id, message]));
      setMessages((current) => current.map((message) => savedById.get(message.id) || message));
      setPendingSaveMessages(null);
      setNotice('Generated response saved to conversation history.');
      setConversations((current) => current.map((item) => item.id === pendingSaveMessages[0].conversation_id
        ? { ...item, updated_at: new Date().toISOString() } : item));
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'The generated response could not be saved. Please retry.');
    } finally {
      setBusy(false);
    }
  };

  const makeQuiz = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!user || !conversation || !topic.trim()) return;
    const count = countChoice === 'custom' ? Number(customCount) : Number(countChoice);
    if (!Number.isInteger(count) || count < 1 || count > 30) {
      setError('Choose a whole number from 1 to 30.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const selectedExpertise = expertise || conversation.expertise_level;
      await updateTutorConversation(user.id, conversation.id, { expertise_level: selectedExpertise });
      setExpertise(selectedExpertise);
      setConversation((current) => current ? { ...current, expertise_level: selectedExpertise } : current);
      const generated = await generateTutorQuiz({ conversationId: conversation.id, topic: topic.trim(), questionCount: count });
      const firstAttempt = await startTutorAttempt(user.id, generated.id);
      setQuizzes((current) => [generated, ...current]);
      setQuiz(generated);
      setAttempt(firstAttempt);
      setAttempts([firstAttempt]);
      setQuestionIndex(0);
      setNotice('Quiz created. Correct answers and explanations stay hidden until submission.');
      setConversations((current) => current.map((item) => item.id === conversation.id
        ? { ...item, updated_at: new Date().toISOString() } : item));
    } catch (quizError) {
      setError(quizError instanceof Error ? quizError.message : 'The quiz could not be generated. Please retry.');
    } finally {
      setBusy(false);
    }
  };

  const openQuiz = async (item: TutorQuiz) => {
    if (!user) return;
    setError('');
    setQuiz(item);
    setQuestionIndex(0);
    setAttempt(null);
    try {
      const found = await listTutorAttempts(user.id, item.id);
      setAttempts(found);
      if (found.length && found[0].status === 'submitted') {
        const review = await loadTutorReview(user.id, found[0].id);
        setAttempt(review.attempt);
        setQuizzes((current) => current.map((saved) => saved.id === item.id
          ? { ...saved, questions: saved.questions.map((question, index) => ({ ...question, ...review.answer_keys[index] })) }
          : saved));
        setQuiz({ ...item, questions: item.questions.map((question, index) => ({ ...question, ...review.answer_keys[index] })) });
      } else if (found.length) {
        setAttempt(found[0]);
      } else {
        const created = await startTutorAttempt(user.id, item.id);
        setAttempts([created]);
        setAttempt(created);
      }
    } catch (quizError) {
      setError(quizError instanceof Error ? quizError.message : 'The saved quiz could not be opened.');
    }
  };

  const retryQuiz = async () => {
    if (!user || !quiz) return;
    try {
      const created = await startTutorAttempt(user.id, quiz.id);
      setAttempt(created);
      setAttempts((current) => [created, ...current]);
      setQuestionIndex(0);
      setQuiz((current) => current ? { ...current, questions: current.questions.map(({ question, options, source_pages }) => ({ question, options, source_pages })) } : current);
    } catch (retryError) {
      setError(retryError instanceof Error ? retryError.message : 'A new quiz attempt could not be started.');
    }
  };

  const startNewQuiz = () => {
    if (attempt?.status !== 'submitted') return;
    setQuiz(null);
    setAttempt(null);
    setAttempts([]);
    setQuestionIndex(0);
    setError('');
  };

  const chooseAnswer = async (index: number, selected: number) => {
    if (!user || !attempt || attempt.status !== 'in_progress') return;
    const answers = { ...attempt.answers, [String(index)]: selected };
    try {
      await saveTutorAnswers(user.id, attempt.id, answers);
      setAttempt((current) => current ? { ...current, answers } : current);
      setAttempts((current) => current.map((item) => item.id === attempt.id ? { ...item, answers } : item));
      setError('');
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Your answer could not be saved.');
    }
  };

  const submitAttempt = async () => {
    if (!user || !attempt || attempt.status !== 'in_progress') return;
    setBusy(true);
    setError('');
    try {
      const result = await submitTutorAttempt(user.id, attempt.id);
      setAttempt(result.attempt);
      setAttempts((current) => current.map((item) => item.id === result.attempt.id ? result.attempt : item));
      setQuiz((current) => current ? {
        ...current,
        questions: current.questions.map((item, index) => ({ ...item, ...result.answer_keys[index] })),
      } : current);
      setQuizzes((current) => current.map((item) => item.id === quiz?.id ? {
        ...item,
        questions: item.questions.map((question, index) => ({ ...question, ...result.answer_keys[index] })),
      } : item));
      setConfirmSubmit(false);
      setNotice('Quiz submitted. Review your score and explanations below.');
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'The quiz could not be submitted.');
    } finally {
      setBusy(false);
    }
  };

  const selectedQuestion: TutorQuestion | undefined = quiz?.questions[questionIndex];
  const answeredCount = attempt ? Object.keys(attempt.answers).length : 0;
  const quizDifficultyLocked = isQuizDifficultyLocked(mode, Boolean(quiz), busy && mode === 'quiz' && !quiz);

  return (
    <div className="space-y-5">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-indigo-600 dark:text-indigo-400"><Sparkles className="h-4 w-4" /> YOUR PERSONAL STUDY CHAT</div>
          <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">AI Tutor</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Ask anything. Add a PDF when you want answers grounded in your notes.</p>
        </div>
        <Button type="button" variant="outline" disabled={busy || Boolean(pendingSaveMessages)} leftIcon={<Plus className="h-4 w-4" />} onClick={clearActive}>New conversation</Button>
      </header>
      {error && <Alert variant="error" title="AI Tutor issue" onDismiss={() => setError('')}>{error}</Alert>}
      {pendingSaveMessages && <div className="flex justify-end"><Button type="button" size="sm" isLoading={busy} disabled={busy} onClick={() => void retrySaveGeneratedAnswer()}>Retry saving response</Button></div>}
      {notice && <Alert variant="success" title="Updated" onDismiss={() => setNotice('')}>{notice}</Alert>}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[18rem_minmax(0,1fr)]">
        <aside className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between gap-2"><h2 className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white"><History className="h-4 w-4 text-indigo-500" /> Conversations</h2><button type="button" className="rounded-lg px-2 py-1 text-xs font-semibold text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950/40 xl:hidden" onClick={() => setShowHistory((current) => !current)} aria-expanded={showHistory}>{showHistory ? 'Hide' : 'Show'}</button></div>
          <div className={(showHistory ? 'block ' : 'hidden ') + 'max-h-[65vh] space-y-2 overflow-y-auto xl:block'}>
            <Button type="button" variant="outline" size="sm" className="w-full" leftIcon={<Plus className="h-3.5 w-3.5" />} onClick={() => { clearActive(); setShowHistory(false); }}>New conversation</Button>
            <Button type="button" variant="ghost" size="sm" className="w-full justify-start text-slate-500 hover:text-rose-600 dark:text-slate-400 dark:hover:text-rose-400" leftIcon={cleanupBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />} disabled={cleanupBusy || pageLoading} onClick={() => void previewIncompleteCleanup()}>Clean up incomplete chats</Button>
            <Button type="button" variant="ghost" size="sm" className="w-full justify-start text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40" leftIcon={deleteAllHistoryBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />} disabled={deleteAllHistoryBusy || pageLoading} onClick={() => void previewAllHistoryDeletion()}>Delete all AI Tutor chats</Button>
            {pageLoading && <div className="flex justify-center py-4"><Loader2 className="h-4 w-4 animate-spin text-indigo-500" /></div>}
            {!pageLoading && conversations.length === 0 && <p className="rounded-xl bg-slate-50 p-3 text-xs text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">Your saved conversations will appear here.</p>}
            {conversations.map((item) => <div key={item.id} className={'group flex items-start gap-1 rounded-xl border p-1 transition-colors ' + (conversation?.id === item.id ? 'border-indigo-300 bg-indigo-50 dark:border-indigo-800 dark:bg-indigo-950/40' : 'border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/60')}>
              <button type="button" disabled={Boolean(deletingConversationId)} onClick={() => void openConversation(item)} className="min-w-0 flex-1 rounded-lg p-2 text-left disabled:opacity-60">
              <span className="block truncate text-xs font-semibold text-slate-800 dark:text-slate-100">{item.title}</span><span className="mt-1 block text-[11px] capitalize text-slate-500 dark:text-slate-400">{item.active_mode} · {item.expertise_level}</span><span className="mt-1 block text-[10px] text-slate-400">{new Date(item.updated_at).toLocaleString()}</span>
              </button>
              <button type="button" disabled={Boolean(deletingConversationId)} onClick={() => { setError(''); setConversationToDelete(item); }} aria-label={'Delete conversation ' + item.title} title="Delete conversation" className="mt-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 opacity-100 transition-colors hover:bg-rose-50 hover:text-rose-600 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 disabled:opacity-40 sm:opacity-0 sm:group-hover:opacity-100 dark:hover:bg-rose-950/40 dark:hover:text-rose-400">
                <Trash2 className="h-4 w-4" />
              </button>
            </div>)}
          </div>
          {documents.length > 0 && <div className="space-y-2 border-t border-slate-200 pt-3 dark:border-slate-800"><h3 className="text-xs font-bold text-slate-700 dark:text-slate-300">Your PDF attachments</h3>{documents.map((document) => <div key={document.id} className="flex items-center gap-2 text-xs"><FileText className="h-3.5 w-3.5 shrink-0 text-indigo-500" /><span className="min-w-0 flex-1 truncate text-slate-600 dark:text-slate-300">{document.title}</span><span className={document.status === 'ready' ? 'text-emerald-600' : document.status === 'failed' ? 'text-rose-600' : 'text-amber-600'}>{document.status}</span>{document.status === 'ready' && <button type="button" disabled={Boolean(uploadStatus)} className="text-indigo-600 hover:underline disabled:opacity-50 dark:text-indigo-400" onClick={() => void attachDocument(document)}>Attach</button>}{document.status === 'failed' && <button type="button" disabled={Boolean(uploadStatus)} className="text-amber-600 hover:underline disabled:opacity-50 dark:text-amber-400" onClick={() => void handleRetryDocumentProcessing(document)}>Retry</button>}<button type="button" aria-label={'Delete PDF ' + document.title} title="Remove PDF from a conversation; its file is deleted when no other conversation uses it" disabled={Boolean(deletingDocumentId)} onClick={() => setDocumentToDelete(document)} className="rounded-md p-1 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50 dark:hover:bg-rose-950/30 dark:hover:text-rose-400"><Trash2 className="h-3.5 w-3.5" /></button></div>)}</div>}
        </aside>

        <main className="min-w-0 space-y-5">
          {!conversation && <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-start justify-between gap-3"><div><h2 className="text-base font-bold text-slate-900 dark:text-white">{pendingClarification?.stage === 'choose_output_type' ? 'What would you like to generate?' : pendingClarification?.stage === 'choose_marks' ? 'Select the answer format:' : pendingClarification?.stage === 'choose_difficulty' ? 'Select Difficulty Level:' : pendingClarification?.stage === 'choose_mcq_count' ? 'How many MCQs would you like to generate?' : 'What would you like to learn?'}</h2><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{pendingClarification ? 'Choose an option below to continue.' : 'Start with a question or topic. A PDF is optional.'}</p></div></div>
            {preChatTurns.length > 0 && (
              <div className="space-y-3">
                {preChatTurns.map((turn) => (
                  <article
                    key={turn.id}
                    className={'rounded-xl p-4 ' + (turn.role === 'user' ? 'bg-indigo-50 dark:bg-indigo-950/30' : 'border border-slate-200 dark:border-slate-800')}
                  >
                    <p className="mb-1 text-[10px] font-bold uppercase tracking-wide text-indigo-600 dark:text-indigo-400">
                      {turn.role === 'user' ? 'You' : 'AI Tutor'}
                    </p>
                    {turn.role === 'assistant' ? (
                      <div className="text-sm text-slate-700 dark:text-slate-300">
                        <AssistantMarkdown content={turn.content} />
                      </div>
                    ) : (
                      <div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700 dark:text-slate-300">
                        {turn.content}
                      </div>
                    )}
                  </article>
                ))}
              </div>
            )}
            {pendingClarification && (
              <TutorClarificationCard
                key={`${pendingClarification.stage}:${pendingClarification.question}`}
                pending={pendingClarification}
                busy={busy}
                onSelectOutputType={handleClarificationOutputType}
                onSelectMarks={handleClarificationMarks}
                onSelectDifficulty={handleClarificationDifficulty}
                onSelectMcqCount={handleClarificationMcqCount}
                onCancel={handleClarificationCancel}
              />
            )}
            {busy && inFlightSubmitRef.current && <p role="status" className="rounded-xl bg-indigo-50 p-4 font-medium text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200">Generating your answer...</p>}
            {!pendingClarification && !inFlightSubmitRef.current && (
              <TutorPromptComposer
                value={prompt}
                onChange={setPrompt}
                onSubmit={(event) => void continueFromQuestion(event)}
                placeholder="Ask a study question, say hello, or enter a topic"
                rows={4}
                busy={busy}
              />
            )}
            <div className="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-800"><div className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Optional PDF attachment</p><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Supports text, embedded diagrams, flowcharts, circuits, graphs, and scanned PDFs.</p></div><label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"><UploadCloud className="h-4 w-4" /> Upload PDF<input type="file" accept="application/pdf,.pdf" className="sr-only" disabled={Boolean(uploadStatus)} onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void handleUpload(file); }} /></label></div>
              {uploadStatus && <p role="status" className="flex items-center gap-2 rounded-lg bg-indigo-50 p-3 text-xs text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300"><Loader2 className="h-4 w-4 animate-spin" />{uploadStatus}</p>}
              {pendingDocument && <p className="flex items-center gap-2 rounded-lg bg-emerald-50 p-3 text-xs text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"><CheckCircle2 className="h-4 w-4" />{pendingDocument.title} ready · {pendingDocument.page_count || 'PDF'} pages</p>}
            </div>
          </section>}

          {conversation && (() => {
            const latestAssistantMessage = findLatestAssistantMessage(messages);
            return <section className="space-y-4">
            <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800 dark:bg-slate-900"><div className="min-w-0"><p className="text-[11px] font-semibold uppercase tracking-wide text-indigo-600 dark:text-indigo-400">AI Tutor conversation</p><h2 className="truncate text-sm font-bold text-slate-900 dark:text-white">{conversation.title}</h2><p className="mt-1 text-xs capitalize text-slate-500 dark:text-slate-400">{expertise || conversation.expertise_level} · {mode || conversation.active_mode}{conversationDocument ? ' · ' + conversationDocument.title : ' · General AI chat'}</p></div><div className="flex flex-wrap items-center gap-2">{mode === 'explanation' && latestAssistantMessage && <Button type="button" variant="outline" size="sm" onClick={() => handleGoToAnswer(latestAssistantMessage.id)} leftIcon={<ArrowDown className="h-3.5 w-3.5" />} title="Jump to the latest answer">Go to Answer</Button>}<label className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"><UploadCloud className="h-4 w-4" /> Add PDF<input type="file" accept="application/pdf,.pdf" className="sr-only" disabled={Boolean(uploadStatus)} onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void handleUpload(file); }} /></label><Button type="button" variant="outline" size="sm" disabled={messages.length === 0} onClick={() => void openShareModal()} leftIcon={<Share2 className="h-3.5 w-3.5" />} title={messages.length === 0 ? 'Send a message before sharing this chat' : 'Share read-only conversation link'}>Share chat</Button><Button type="button" variant="outline" size="sm" disabled={Boolean(pendingSaveMessages)} onClick={clearActive}>New chat</Button></div></div>
            {uploadStatus && <p role="status" className="flex items-center gap-2 rounded-lg bg-indigo-50 p-3 text-xs text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300"><Loader2 className="h-4 w-4 animate-spin" />{uploadStatus}</p>}
            {conversationDocument?.status === 'ready' && <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 p-3 text-xs dark:bg-slate-800/60"><span className="flex items-center gap-2 text-slate-700 dark:text-slate-200"><FileText className="h-4 w-4 text-indigo-500" />{conversationDocument.title} · {conversationDocument.page_count || 'PDF'} pages</span><button type="button" onClick={() => void attachDocument(null)} className="font-semibold text-indigo-600 hover:underline dark:text-indigo-400">Remove attachment</button></div>}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900"><div className="flex flex-wrap gap-2"><Button type="button" size="sm" variant={mode === 'explanation' ? 'primary' : 'outline'} onClick={() => void chooseMode('explanation')}>Explanation</Button><Button type="button" size="sm" variant={mode === 'quiz' ? 'primary' : 'outline'} onClick={() => void chooseMode('quiz')}>MCQ Quiz</Button></div><label className="flex items-center gap-2 text-xs font-medium capitalize text-slate-600 dark:text-slate-300">Level<select disabled={quizDifficultyLocked} value={expertise || conversation.expertise_level} onChange={(event) => void chooseExpertise(event.target.value as TutorExpertise)} className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 capitalize text-slate-800 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-white">{levels.map((level) => <option key={level.value} value={level.value}>{level.value}</option>)}</select></label></div>

            {mode === 'explanation' && <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
              {ttsError && (
                <Alert variant="warning" title="Audio playback" onDismiss={clearTtsError}>
                  {ttsError}
                </Alert>
              )}
              {messages.map((message, messageIndex) => {
                const isSpeakingThis = speakingMessageId === message.id;
                const isEditingThis = editingMessageId === message.id;
                const hasLaterFollowUps = message.role === 'user' && messageIndex < messages.length - 2;
                const priorForMessage = messages.slice(0, messageIndex).map(({ role, content }) => ({ role, content }));
                const pairedUserMessage = message.role === 'assistant' && messageIndex > 0 ? messages[messageIndex - 1] : null;
                const pairedAssistantMessage = message.role === 'user' ? findPairedAssistantMessage(messages, message.id) : null;
                const isHighlightedAnswer = message.role === 'assistant' && highlightedAnswerId === message.id;
                const messageHasRelevantMarks = Boolean(message.marks_requested) && (
                  message.role === 'user'
                    ? isMarksRelevantPrompt(message.content, priorForMessage)
                    : pairedUserMessage?.role === 'user'
                      ? isMarksRelevantPrompt(
                          pairedUserMessage.content,
                          messages.slice(0, messageIndex - 1).map(({ role, content }) => ({ role, content })),
                        )
                      : true
                );
                return (
                  <article
                    key={message.id}
                    id={message.role === 'assistant' ? getTutorAnswerElementId(message.id) : getTutorQuestionElementId(message.id)}
                    tabIndex={message.role === 'assistant' ? -1 : undefined}
                    className={
                      'rounded-xl p-4 scroll-mt-4 focus:outline-none transition-shadow ' +
                      (message.role === 'user'
                        ? 'bg-indigo-50 dark:bg-indigo-950/30'
                        : 'border border-slate-200 dark:border-slate-800') +
                      (isHighlightedAnswer ? ' ring-2 ring-indigo-500/70' : '')
                    }
                  >
                    <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[10px] font-bold uppercase tracking-wide text-indigo-600 dark:text-indigo-400">
                        {message.role === 'user' ? 'You' : 'AI Tutor'}
                        {messageHasRelevantMarks && message.marks_requested && (
                          <span className="ml-2 normal-case font-medium text-slate-500 dark:text-slate-400">{message.marks_requested}</span>
                        )}
                        {message.output_intent !== 'mcq' && message.difficulty_level && (
                          <span className="ml-2 capitalize font-medium text-slate-500 dark:text-slate-400">
                            · {message.difficulty_level}
                          </span>
                        )}
                      </p>
                      {message.role === 'user' && !isEditingThis && (
                        <div className="flex items-center gap-1.5">
                          {pairedAssistantMessage && (
                            <button
                              type="button"
                              onClick={() => handleGoToAnswer(pairedAssistantMessage.id)}
                              aria-label="Go to Answer"
                              title="Scroll to this answer"
                              className="inline-flex h-7 items-center gap-1 rounded-lg border border-indigo-200/80 bg-white/90 px-2 text-[11px] font-medium text-indigo-700 transition-colors hover:border-indigo-300 hover:bg-indigo-100/70 dark:border-indigo-800/70 dark:bg-slate-900/90 dark:text-indigo-300 dark:hover:border-indigo-700 dark:hover:bg-indigo-950/60 cursor-pointer"
                            >
                              <ArrowDown className="h-3 w-3" aria-hidden="true" />
                              <span>Go to Answer</span>
                            </button>
                          )}
                          {!transientMessageIds.has(message.id) && (
                            <button
                              type="button"
                              disabled={busy || savingEdit}
                              onClick={() => startEditingQuestion(message)}
                              aria-label="Edit question"
                              title="Edit this question"
                              className="inline-flex h-7 items-center gap-1 rounded-lg border border-indigo-200/80 bg-white/90 px-2 text-[11px] font-medium text-slate-600 transition-colors hover:border-indigo-300 hover:bg-indigo-100/70 hover:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-50 dark:border-indigo-800/70 dark:bg-slate-900/90 dark:text-slate-300 dark:hover:border-indigo-700 dark:hover:bg-indigo-950/60 dark:hover:text-indigo-300 cursor-pointer"
                            >
                              <Pencil className="h-3 w-3" aria-hidden="true" />
                              <span className="sr-only sm:not-sr-only">Edit</span>
                            </button>
                          )}
                        </div>
                      )}
                      {message.role === 'assistant' && (
                        <div className="flex items-center gap-1.5">
                          <TutorCopyMenu
                            messageId={message.id}
                            copiedState={copiedState}
                            hasReferences={message.source_pages.length > 0}
                            onCopy={(includeReferences) => handleCopyAnswer(message, includeReferences)}
                          />
                          {isSpeakingThis ? (
                            <>
                              <span className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400">
                                {speechPaused ? 'Paused' : 'Reading...'}
                              </span>
                              <button
                                type="button"
                                onClick={togglePause}
                                aria-label={speechPaused ? 'Resume response audio' : 'Pause response audio'}
                                title={speechPaused ? 'Resume audio' : 'Pause audio'}
                                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-600 transition-colors hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-300 dark:hover:bg-indigo-900/60 cursor-pointer"
                              >
                                {speechPaused ? <Play className="h-3.5 w-3.5" aria-hidden="true" /> : <Pause className="h-3.5 w-3.5" aria-hidden="true" />}
                              </button>
                              <button
                                type="button"
                                onClick={stopSpeaking}
                                aria-label="Stop response audio"
                                title="Stop audio"
                                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-rose-950/40 dark:hover:text-rose-400 cursor-pointer"
                              >
                                <Square className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => speakMessage(message.id, message.content)}
                              aria-label={speechSynthesisSupported ? 'Listen to AI Tutor response' : 'Audio playback not supported in this browser'}
                              title={speechSynthesisSupported ? 'Listen to response' : 'Audio playback not supported in this browser'}
                              className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border transition-colors cursor-pointer ${
                                speechSynthesisSupported
                                  ? 'border-slate-200 bg-white text-slate-500 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400 dark:hover:border-indigo-700 dark:hover:bg-indigo-950/40 dark:hover:text-indigo-300'
                                  : 'border-slate-200 bg-slate-50 text-slate-400 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-500'
                              }`}
                            >
                              {speechSynthesisSupported ? <Volume2 className="h-3.5 w-3.5" aria-hidden="true" /> : <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    {message.role === 'assistant' ? (
                      <div className="space-y-2 text-sm text-slate-700 dark:text-slate-300">
                        <AssistantMarkdown content={message.content} />
                        <TutorFigure key={message.id} message={message} title={conversationDocument?.title}
                          documentId={conversationDocument?.id} pdfPath={conversationDocument?.storage_path}
                          save={value=>setMessages(current=>current.map(item=>item.id===message.id && item.content===message.content ? {...item,structured_diagram:value} : item))}
                          open={page=>setCitationInspector({message,page})} ask={q=>void processSubmittedPrompt(q)}/>
                      </div>
                    ) : isEditingThis ? (
                      <div className="mt-2 space-y-3">
                        <div>
                          <label
                            htmlFor={`edit-question-${message.id}`}
                            className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300"
                          >
                            Question
                          </label>
                          <textarea
                            id={`edit-question-${message.id}`}
                            rows={3}
                            maxLength={1500}
                            disabled={savingEdit}
                            value={editDraft}
                            onChange={(event) => {
                              const nextDraft = event.target.value;
                              setEditDraft(nextDraft);
                              const nextCtx = {
                                originalQuestion: message.content,
                                originalMarksRequested: message.marks_requested,
                                originalOutputIntent: editOriginalOutputIntent,
                                originalMcqCount: editOriginalMcqCount,
                              };
                              const nextMcq = detectDirectMcqRequest(nextDraft, priorForMessage, nextCtx);
                              const switchedToExplain =
                                editOriginalOutputIntent === 'mcq' &&
                                !nextMcq.isDirectMcq &&
                                hasExplicitExplanationIntent(nextDraft) &&
                                !shouldPreserveEditedMcqIntent(nextDraft, priorForMessage, nextCtx);
                              const nextIntent: TutorOutputIntent = switchedToExplain
                                ? 'explanation'
                                : nextMcq.isDirectMcq || editOriginalOutputIntent === 'mcq'
                                  ? 'mcq'
                                  : 'explanation';
                              setEditOutputIntent(nextIntent);
                              if (nextIntent === 'mcq') {
                                if (editMarks) setEditMarks('');
                                if (editCustomMarks) setEditCustomMarks('');
                                const explicitCount = extractExplicitDirectMcqCount(nextDraft);
                                if (explicitCount !== undefined) {
                                  setEditMcqCount(String(explicitCount));
                                } else if (!editMcqCount) {
                                  setEditMcqCount(String(editOriginalMcqCount ?? 5));
                                }
                              }
                              if (editValidationError) setEditValidationError('');
                            }}
                            className="w-full rounded-xl border border-indigo-300 bg-white p-3 text-sm leading-relaxed text-slate-800 shadow-xs focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-60 dark:border-indigo-700 dark:bg-slate-900 dark:text-slate-100"
                            placeholder="Edit your question..."
                          />
                        </div>
                        {editOutputIntent === 'mcq' ? (
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <Input
                              label="MCQ count (1–30)"
                              type="number"
                              required
                              min="1"
                              max="30"
                              step="1"
                              disabled={savingEdit}
                              value={editMcqCount}
                              onChange={(event) => {
                                setEditMcqCount(event.target.value);
                                if (editValidationError) setEditValidationError('');
                              }}
                            />
                          </div>
                        ) : (
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                            {isMarksRelevantPrompt(editDraft, priorForMessage, {
                              originalQuestion: message.content,
                              originalMarksRequested: message.marks_requested,
                              originalOutputIntent: editOriginalOutputIntent,
                            }) && (
                              <>
                                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                                  Marks
                                  <select
                                    value={editMarks}
                                    disabled={savingEdit}
                                    onChange={(event) => {
                                      setEditMarks(event.target.value);
                                      if (editValidationError) setEditValidationError('');
                                    }}
                                    className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white p-2.5 text-sm text-slate-800 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                                  >
                                    <option value="">Auto (not required)</option>
                                    {['2', '5', '7', '10', '15', 'custom'].map((value) => (
                                      <option key={value} value={value}>
                                        {value === 'custom' ? 'Custom Marks' : value + ' Marks'}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                {editMarks === 'custom' && (
                                  <Input
                                    label="Custom marks (1–100)"
                                    type="number"
                                    required
                                    min="1"
                                    max="100"
                                    step="1"
                                    disabled={savingEdit}
                                    value={editCustomMarks}
                                    onChange={(event) => {
                                      setEditCustomMarks(event.target.value);
                                      if (editValidationError) setEditValidationError('');
                                    }}
                                  />
                                )}
                              </>
                            )}
                            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                              Difficulty Level
                              <select
                                value={editDifficulty}
                                disabled={savingEdit}
                                onChange={(event) => setEditDifficulty(event.target.value as TutorDifficulty)}
                                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white p-2.5 text-sm capitalize text-slate-800 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                              >
                                <option value="beginner">Beginner</option>
                                <option value="intermediate">Intermediate</option>
                                <option value="expert">Expert</option>
                              </select>
                            </label>
                          </div>
                        )}
                        {hasLaterFollowUps && (
                          <p className="text-[11px] text-amber-700 dark:text-amber-300">
                            Saving regenerates this answer and clears later follow-up turns that depended on the original question.
                          </p>
                        )}
                        {editValidationError && (
                          <p role="alert" className="text-xs font-medium text-rose-600 dark:text-rose-400">
                            {editValidationError}
                          </p>
                        )}
                        {savingEdit && (
                          <div
                            role="status"
                            className="flex items-center gap-2 rounded-lg bg-indigo-50 px-3 py-2 text-xs font-medium text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300"
                          >
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            <span>Updating question and regenerating answer...</span>
                          </div>
                        )}
                        <div className="flex flex-wrap items-center justify-end gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={savingEdit}
                            onClick={cancelEditingQuestion}
                            leftIcon={<X className="h-3.5 w-3.5" />}
                          >
                            Cancel
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            isLoading={savingEdit}
                            disabled={savingEdit || !editDraft.trim()}
                            onClick={() => void saveEditedQuestion(message)}
                            leftIcon={!savingEdit ? <Check className="h-3.5 w-3.5" /> : undefined}
                          >
                            {savingEdit ? 'Regenerating...' : 'Save & regenerate'}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700 dark:text-slate-300">{message.content}</div>
                    )}
                    {message.role === 'assistant' && !transientMessageIds.has(message.id) && (message.source_pages.length > 0 || conversationDocument) && (
                      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2.5 text-xs dark:border-slate-800/80">
                        {message.source_pages.length > 0 ? (
                          <>
                            <span
                              className={
                                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ' +
                                (message.verification_summary?.status === 'partially_verified'
                                  ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300'
                                  : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300')
                              }
                            >
                              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                              {message.verification_summary?.status === 'partially_verified'
                                ? 'Partially verified in PDF'
                                : 'Verified in uploaded PDF'}
                            </span>
                            <span className="font-medium text-slate-500 dark:text-slate-400">Source pages:</span>
                            {message.source_pages.map((pageNum) => {
                              const matchingCitation = message.source_citations?.find((c) => c.page_number === pageNum);
                              const printedLabel = matchingCitation?.printed_page;
                              return (
                                <button
                                  key={pageNum}
                                  type="button"
                                  onClick={() => setCitationInspector({ message, page: pageNum })}
                                  title={`Inspect supporting passage and PDF page ${pageNum}`}
                                  className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50/70 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 transition-colors hover:border-indigo-300 hover:bg-indigo-100 dark:border-indigo-800/70 dark:bg-indigo-950/50 dark:text-indigo-300 dark:hover:bg-indigo-900/60 cursor-pointer"
                                >
                                  <span>PDF p. {pageNum}</span>
                                  {printedLabel && (
                                    <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                                      (Book p. {printedLabel})
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                            {message.content.includes('General knowledge (not from your PDF)')
                              ? 'Not in PDF · General knowledge'
                              : message.content.includes('does not provide enough')
                                ? 'No matching evidence in uploaded PDF'
                                : 'General AI response'}
                          </span>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
              {messages.length === 0 && !pendingClarification && <div className="rounded-xl border border-dashed border-slate-300 p-5 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">Enter a question or MCQ request below to begin.</div>}
              {pdfReadinessBlockReason && (
                <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                  {pdfReadinessBlockReason}
                </p>
              )}
              {pendingClarification && (
                <TutorClarificationCard
                  key={`${pendingClarification.stage}:${pendingClarification.question}`}
                  pending={pendingClarification}
                  busy={busy}
                  onSelectOutputType={handleClarificationOutputType}
                  onSelectMarks={handleClarificationMarks}
                  onSelectDifficulty={handleClarificationDifficulty}
                  onSelectMcqCount={handleClarificationMcqCount}
                  onCancel={handleClarificationCancel}
                />
              )}
              {busy && inFlightSubmitRef.current && <p role="status" className="rounded-xl bg-indigo-50 p-4 font-medium text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200">Generating your answer...</p>}
            {!pendingClarification && !inFlightSubmitRef.current && (
              <TutorPromptComposer
                label="Question"
                value={prompt}
                onChange={setPrompt}
                onSubmit={(event) => void sendExplanation(event)}
                placeholder="Ask a follow-up, a new question, or request MCQs"
                rows={3}
                disabled={Boolean(pendingSaveMessages) || Boolean(pdfReadinessBlockReason)}
                busy={busy}
                formClassName="space-y-3 rounded-xl bg-slate-50 p-4 dark:bg-slate-800/50"
                extraFields={
                  prompt.trim() &&
                  hasExplicitExplanationIntent(prompt) &&
                  !parseExplicitMarksFromPrompt(prompt) &&
                  !detectDirectMcqRequest(prompt, messages.map(({ role, content }) => ({ role, content }))).isDirectMcq &&
                  !detectDirectMcqRequest(prompt, messages.map(({ role, content }) => ({ role, content }))).isInteractiveQuiz ? (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Answer format (optional)
                        <select
                          value={marks}
                          onChange={(event) => setMarks(event.target.value)}
                          disabled={Boolean(pendingSaveMessages)}
                          className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white p-2.5 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                        >
                          <option value="">Ask after sending</option>
                          <option value="auto">Auto (marks not required)</option>
                          {['2', '5', '7', '10', 'custom'].map((value) => (
                            <option key={value} value={value}>
                              {value === 'custom' ? 'Custom Marks' : value + ' Marks'}
                            </option>
                          ))}
                        </select>
                      </label>
                      {marks === 'custom' && (
                        <Input
                          label="Custom marks (1–100)"
                          type="number"
                          required
                          min="1"
                          max="100"
                          step="1"
                          value={customMarks}
                          onChange={(event) => setCustomMarks(event.target.value)}
                        />
                      )}
                    </div>
                  ) : undefined
                }
              />
              )}
            </section>}

            {mode === 'quiz' && <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
              {!quiz && <><div><h3 className="text-base font-bold text-slate-900 dark:text-white">Create an MCQ quiz</h3><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Correct answers and explanations remain private until you submit.</p></div><form onSubmit={(event) => void makeQuiz(event)} className="space-y-3 rounded-xl bg-slate-50 p-4 dark:bg-slate-800/50"><Input label="Topic" required maxLength={200} value={topic} onChange={(event) => setTopic(event.target.value)} /><div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Question count<select value={countChoice} onChange={(event) => setCountChoice(event.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white p-2.5 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"><option value="5">5 MCQs</option><option value="10">10 MCQs</option><option value="custom">Custom</option></select></label>{countChoice === 'custom' && <Input label="Custom count (1–30)" type="number" required min="1" max="30" step="1" value={customCount} onChange={(event) => setCustomCount(event.target.value)} />}</div><div className="flex justify-end"><Button type="submit" isLoading={busy} disabled={!topic.trim()} leftIcon={<Sparkles className="h-4 w-4" />}>Generate quiz</Button></div></form></>}
              {quizzes.length > 0 && <div className="space-y-2"><h4 className="text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Saved quizzes</h4><div className="flex flex-wrap gap-2">{quizzes.map((item) => <Button key={item.id} type="button" size="sm" variant={quiz?.id === item.id ? 'secondary' : 'outline'} onClick={() => void openQuiz(item)}>{item.topic} · {item.question_count}</Button>)}</div></div>}
              {quiz && attempt && <div className="space-y-4 border-t border-slate-200 pt-4 dark:border-slate-800"><div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="text-sm font-bold text-slate-900 dark:text-white">{quiz.topic}</h3><p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{answeredCount} of {quiz.question_count} answered · {expertise} level</p></div>{attempt.status === 'submitted' && <span className="rounded-lg bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400">Score: {attempt.score}/{quiz.question_count}</span>}</div>
                {attempts.length > 1 && <label className="block max-w-sm text-xs font-semibold text-slate-600 dark:text-slate-300">Attempts<select value={attempt.id} onChange={(event) => { const found = attempts.find((item) => item.id === event.target.value); if (found) { setAttempt(found); setQuestionIndex(0); if (found.status === 'submitted') void loadTutorReview(user!.id, found.id).then((review) => { setQuiz((current) => current ? { ...current, questions: current.questions.map((item, index) => ({ ...item, ...review.answer_keys[index] })) } : current); }).catch((reviewError) => setError(reviewError.message)); } }} className="mt-1 w-full rounded-lg border border-slate-200 bg-white p-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white">{attempts.map((item) => <option key={item.id} value={item.id}>{item.status === 'submitted' ? 'Score ' + item.score + '/' + quiz.question_count : 'In progress'} · {new Date(item.started_at).toLocaleString()}</option>)}</select></label>}
                {selectedQuestion && <><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs font-semibold text-slate-500 dark:text-slate-400">Question {questionIndex + 1} of {quiz.questions.length}</p><div className="flex gap-1">{quiz.questions.map((_, index) => <button key={index} type="button" onClick={() => setQuestionIndex(index)} aria-label={'Go to question ' + (index + 1)} className={'h-8 min-w-8 rounded-lg px-2 text-xs font-semibold ' + (index === questionIndex ? 'bg-indigo-600 text-white' : attempt.answers[String(index)] !== undefined ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300')}>{index + 1}</button>)}</div></div><article className="rounded-xl border border-slate-200 p-4 dark:border-slate-800"><h4 className="text-sm font-semibold leading-relaxed text-slate-900 dark:text-white">{selectedQuestion.question}</h4><div className="mt-3 space-y-2">{selectedQuestion.options.map((option, index) => { const selected = attempt.answers[String(questionIndex)] === index; const submitted = attempt.status === 'submitted'; const correct = submitted && selectedQuestion.correct_index === index; return <button key={index} type="button" disabled={submitted || busy} onClick={() => void chooseAnswer(questionIndex, index)} className={'flex w-full items-start gap-2 rounded-lg border p-3 text-left text-xs transition-colors ' + (correct ? 'border-emerald-400 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/30' : selected ? 'border-indigo-400 bg-indigo-50 dark:border-indigo-800 dark:bg-indigo-950/30' : 'border-slate-200 hover:border-indigo-300 dark:border-slate-700')}><span className="font-bold">{String.fromCharCode(65 + index)}.</span><span>{option}</span>{correct && <CheckCircle2 className="ml-auto h-4 w-4 text-emerald-600" />}</button>; })}</div>{attempt.status === 'submitted' && selectedQuestion.correct_index !== undefined && <div className="mt-4 space-y-2 rounded-lg bg-slate-50 p-3 dark:bg-slate-800/50"><p className="text-xs font-semibold text-slate-800 dark:text-slate-100">Correct answer: {String.fromCharCode(65 + selectedQuestion.correct_index)}. {selectedQuestion.options[selectedQuestion.correct_index]}</p><p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">{selectedQuestion.explanation}</p>{selectedQuestion.source_pages.length > 0 && <p className="text-xs text-slate-500 dark:text-slate-400">PDF pages: {selectedQuestion.source_pages.join(', ')}</p>}</div>}</article><div className="flex flex-wrap items-center justify-between gap-2"><Button type="button" variant="outline" size="sm" disabled={questionIndex === 0} onClick={() => setQuestionIndex((index) => index - 1)} leftIcon={<ChevronLeft className="h-4 w-4" />}>Previous</Button><Button type="button" variant="outline" size="sm" disabled={questionIndex >= quiz.questions.length - 1} onClick={() => setQuestionIndex((index) => index + 1)} rightIcon={<ChevronRight className="h-4 w-4" />}>Next</Button></div></>}
                {attempt.status === 'in_progress' ? <div className="flex justify-end"><Button type="button" disabled={!answeredCount || busy} onClick={() => setConfirmSubmit(true)}>Submit quiz</Button></div> : <div className="flex justify-end gap-2"><Button type="button" variant="outline" onClick={() => void retryQuiz()}>Try again</Button><Button type="button" onClick={startNewQuiz}>New quiz</Button></div>}
              </div>}
            </section>}
          </section>;
          })()}
        </main>
      </div>
      <Modal isOpen={confirmSubmit} onClose={() => !busy && setConfirmSubmit(false)} title="Submit quiz?" description="You will not be able to change answers after submission. Your score and explanations will then be shown." maxWidth="sm"><div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={busy} onClick={() => setConfirmSubmit(false)}>Keep working</Button><Button type="button" isLoading={busy} onClick={() => void submitAttempt()}>Submit quiz</Button></div></Modal>
      <Modal isOpen={Boolean(conversationToDelete)} onClose={() => !deletingConversationId && setConversationToDelete(null)} title="Delete conversation?" description="This conversation and its messages will be permanently deleted. This action cannot be undone." maxWidth="sm"><div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={Boolean(deletingConversationId)} onClick={() => setConversationToDelete(null)}>Cancel</Button><Button type="button" variant="danger" isLoading={Boolean(deletingConversationId)} disabled={!conversationToDelete || Boolean(deletingConversationId)} onClick={() => void deleteConversation()}>Delete</Button></div></Modal>
      <Modal isOpen={Boolean(documentToDelete)} onClose={() => !deletingDocumentId && setDocumentToDelete(null)} title="Remove PDF attachment?" description="The PDF will be detached from its conversation. Its file and extracted text will be deleted only when no other conversation uses it." maxWidth="sm"><div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={Boolean(deletingDocumentId)} onClick={() => setDocumentToDelete(null)}>Cancel</Button><Button type="button" variant="danger" isLoading={Boolean(deletingDocumentId)} disabled={!documentToDelete || Boolean(deletingDocumentId)} onClick={() => void deleteDocument()}>Remove PDF</Button></div></Modal>
      <Modal isOpen={incompleteConversationCount !== null} onClose={() => !cleanupBusy && setIncompleteConversationCount(null)} title="Clean up incomplete chats?" description={'Found ' + incompleteConversationCount + ' incomplete ' + (incompleteConversationCount === 1 ? 'conversation' : 'conversations') + '. Only chats without a non-empty AI Tutor response will be deleted.'} maxWidth="sm"><div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={cleanupBusy} onClick={() => setIncompleteConversationCount(null)}>Cancel</Button><Button type="button" variant="danger" isLoading={cleanupBusy} disabled={!incompleteConversationCount || cleanupBusy} onClick={() => void cleanupIncompleteChats()}>Delete incomplete chats</Button></div></Modal>
      <Modal isOpen={allHistoryCounts !== null} onClose={() => !deleteAllHistoryBusy && setAllHistoryCounts(null)} title="Delete all AI Tutor chats?" description={'This will permanently delete all ' + allHistoryCounts?.conversations + ' conversations and ' + allHistoryCounts?.messages + ' messages in your AI Tutor history. This action cannot be undone. Uploaded PDFs and the separate AI PDF/RAG module will not be affected.'} maxWidth="sm"><div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={deleteAllHistoryBusy} onClick={() => setAllHistoryCounts(null)}>Cancel</Button><Button type="button" variant="danger" isLoading={deleteAllHistoryBusy} disabled={!allHistoryCounts || deleteAllHistoryBusy} onClick={() => void confirmDeleteAllHistory()}>Permanently delete all chats</Button></div></Modal>
      <TutorCitationInspectorModal
        isOpen={Boolean(citationInspector)}
        onClose={() => setCitationInspector(null)}
        userId={user?.id}
        document={conversationDocument}
        message={citationInspector?.message || null}
        activePage={citationInspector?.page || null}
        onSelectPage={(pageNum) =>
          setCitationInspector((current) => (current ? { ...current, page: pageNum } : null))
        }
      />
      <TutorShareModal
        isOpen={shareModalOpen}
        onClose={() => setShareModalOpen(false)}
        conversationTitle={conversation?.title || 'AI Tutor Conversation'}
        shareUrl={shareUrl}
        loading={shareLoading}
        actionBusy={shareActionBusy}
        copied={shareLinkCopied}
        error={shareError}
        onClearError={() => setShareError('')}
        onCreateShare={() => void handleCreateShareLink()}
        onCopyLink={() => void handleCopyShareLink()}
        onNativeShare={() => void handleNativeShare()}
        onRevokeShare={() => void handleRevokeShareLink()}
      />
    </div>
  );
};
