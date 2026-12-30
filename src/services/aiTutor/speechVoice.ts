import { decodeStructuredDiagramToken } from '../../../supabase/functions/_shared/aiTutorDiagram';
import { upgradeAsciiDiagramsToStructuredMarkdown } from '../../../supabase/functions/_shared/aiTutorVisuals';

export interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence?: number;
}

export interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

export interface SpeechRecognitionEventLike {
  resultIndex?: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

export interface SpeechRecognitionErrorEventLike {
  error?: string;
  message?: string;
}

export interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
}

export type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

interface WindowWithSpeech {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
  speechSynthesis?: SpeechSynthesis;
}

export function getSpeechRecognitionConstructor(
  win: unknown = typeof window !== 'undefined' ? window : undefined
): SpeechRecognitionConstructor | null {
  if (!win || typeof win !== 'object') return null;
  const candidate = win as WindowWithSpeech;
  return candidate.SpeechRecognition || candidate.webkitSpeechRecognition || null;
}

export function isSpeechRecognitionSupported(
  win: unknown = typeof window !== 'undefined' ? window : undefined
): boolean {
  return Boolean(getSpeechRecognitionConstructor(win));
}

export function isSpeechSynthesisSupported(
  win: unknown = typeof window !== 'undefined' ? window : undefined
): boolean {
  if (!win || typeof win !== 'object') return false;
  const candidate = win as WindowWithSpeech & { SpeechSynthesisUtterance?: unknown };
  return (
    Boolean(candidate.speechSynthesis) &&
    typeof candidate.speechSynthesis?.speak === 'function' &&
    typeof candidate.SpeechSynthesisUtterance === 'function'
  );
}

export function mapSpeechRecognitionError(errorCode?: string): string {
  switch (errorCode) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone access was denied. Allow microphone permission in your browser settings and try again, or type your question instead.';
    case 'audio-capture':
      return 'No working microphone was detected. Check your microphone connection and try again.';
    case 'no-speech':
      return 'No speech was detected. Try speaking clearly closer to your microphone.';
    case 'network':
      return 'Voice recognition failed due to a network error. Please try again or type your question.';
    case 'aborted':
      return '';
    default:
      return 'Voice input could not capture speech cleanly. You can try again or type your question.';
  }
}

export function extractSpeechTranscript(event: SpeechRecognitionEventLike): {
  finalTranscript: string;
  interimTranscript: string;
} {
  const finalParts: string[] = [];
  const interimParts: string[] = [];

  for (let index = 0; index < event.results.length; index += 1) {
    const result = event.results[index];
    const segment = result?.[0]?.transcript?.trim();
    if (!segment) continue;
    if (result.isFinal) {
      finalParts.push(segment);
    } else {
      interimParts.push(segment);
    }
  }

  return {
    finalTranscript: finalParts.join(' '),
    interimTranscript: interimParts.join(' '),
  };
}

export function mergePromptWithTranscript(baseText: string, spokenText: string, maxLength = 1500): string {
  const trimmedBase = baseText.trimEnd();
  const trimmedSpoken = spokenText.trim();
  if (!trimmedSpoken) return baseText.slice(0, maxLength);
  const combined = trimmedBase ? `${trimmedBase} ${trimmedSpoken}` : trimmedSpoken;
  return combined.slice(0, maxLength);
}

export function formatMarkdownForSpeech(markdown: string): string {
  return upgradeAsciiDiagramsToStructuredMarkdown(markdown)
    .replace(/\[\[PDF_DIAGRAM:[a-zA-Z0-9_-]+\]\]/g, ' Diagram displayed from the uploaded PDF. ')
    .replace(/\[\[STRUCTURED_DIAGRAM:[A-Za-z0-9_-]+\]\]/g, (token) => {
      const spec = decodeStructuredDiagramToken(token);
      return spec ? ` Visual diagram: ${spec.title}. ` : ' Visual diagram displayed. ';
    })
    .replace(/```[\s\S]*?```/g, ' code block omitted. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/gm, '')
    .replace(/\|/g, ', ')
    .replace(/(\*\*|__|\*|_)/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{2,}/g, '. ')
    .replace(/\n/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
