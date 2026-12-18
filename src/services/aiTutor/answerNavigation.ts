export interface NavigableTutorMessage {
  id: string;
  role: 'user' | 'assistant';
  content?: string;
}

/**
 * Returns the stable DOM element ID for a user question card.
 */
export function getTutorQuestionElementId(messageId: string): string {
  return `tutor-question-${messageId}`;
}

/**
 * Returns the stable DOM element ID for an assistant answer card.
 */
export function getTutorAnswerElementId(messageId: string): string {
  return `tutor-answer-${messageId}`;
}

/**
 * Resolves the paired assistant answer message immediately following a given user question.
 */
export function findPairedAssistantMessage<T extends NavigableTutorMessage>(
  messages: T[],
  userMessageId: string,
): T | null {
  const index = messages.findIndex((item) => item.id === userMessageId && item.role === 'user');
  if (index === -1) return null;
  const next = messages[index + 1];
  return next && next.role === 'assistant' ? next : null;
}

/**
 * Resolves the most recent non-empty assistant answer in the conversation.
 */
export function findLatestAssistantMessage<T extends NavigableTutorMessage>(messages: T[]): T | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'assistant') {
      return messages[i];
    }
  }
  return null;
}

/**
 * Smoothly scrolls to a rendered AI Tutor message element by its stable DOM ID and moves focus safely.
 */
export function scrollToTutorAnswerById(
  assistantMessageId: string,
  options?: { behavior?: ScrollBehavior; doc?: Pick<Document, 'getElementById'> },
): boolean {
  const targetDoc = options?.doc ?? (typeof document !== 'undefined' ? document : null);
  if (!targetDoc || !assistantMessageId) return false;
  const element = targetDoc.getElementById(getTutorAnswerElementId(assistantMessageId));
  if (!element) return false;
  if (typeof element.scrollIntoView === 'function') {
    element.scrollIntoView({ behavior: options?.behavior ?? 'smooth', block: 'start' });
  }
  if (typeof element.focus === 'function') {
    element.focus({ preventScroll: true });
  }
  return true;
}
