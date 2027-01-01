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

// Results are a mutable snapshot. Some recognizers return cumulative
// hypotheses in adjacent slots or restart numbering within one recording.
export function createSpeechTranscript() {
  type Slot = { text:string; final:boolean };
  let slots: Slot[] = [];
  let previousFinal = '';
  let completed = '';
  const join = (a:string,b:string) => [a,b].filter(Boolean).join(' ');
  const expands = (text:string, prefix:string) =>
    !!prefix && text.toLowerCase().startsWith(prefix.toLowerCase()+' ');

  return (event: SpeechRecognitionEventLike) => {
    if (!event.results.length) {
      completed=previousFinal;
      slots=[];
      return {finalTranscript:completed,interimTranscript:''};
    }
    const from = Math.min(event.resultIndex ?? 0, slots.length, event.results.length);
    const next = slots.slice(0,from);
    for (let i=from;i<event.results.length;i++) {
      const row = event.results[i];
      next.push({text:row?.[0]?.transcript?.trim() || '',final:!!row?.isFinal});
    }
    const first = next[0];
    if (from===0 && slots[0]?.final && first &&
        first.text!==slots[0].text && !expands(first.text,previousFinal)) {
      completed=previousFinal;
    }
    if (first && (first.text===completed || expands(first.text,completed))) completed='';
    slots=next;
    let finalTranscript=completed, interimTranscript='';
    for (const {text,final} of slots) {
      if (!text) continue;
      if (final) {
        // Distinct finalized slots can intentionally contain identical words.
        finalTranscript=expands(text,finalTranscript) ? text : join(finalTranscript,text);
        interimTranscript='';
      } else {
        const revised = expands(text,finalTranscript) ? text.slice(finalTranscript.length+1) : text;
        if (revised===finalTranscript || revised===interimTranscript) continue;
        interimTranscript=expands(revised,interimTranscript) ? revised : join(interimTranscript,revised);
      }
    }
    previousFinal=finalTranscript;
    return {finalTranscript,interimTranscript};
  };
}

export function extractSpeechTranscript(event: SpeechRecognitionEventLike) {
  return createSpeechTranscript()(event);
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
