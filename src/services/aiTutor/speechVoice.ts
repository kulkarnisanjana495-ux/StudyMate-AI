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

// Compare recognizer hypotheses, never words within a transcript. A separate
// single-word final slot can be an intentional repetition ("very very").
export const speechKey=(s:string)=>s.normalize('NFC').toLowerCase().replace(/[\p{P}\s]+/gu,' ').trim();
export function extendsSpeech(text:string,prior:string){
  return !!prior && (text===prior || text.startsWith(prior+' ') ||
    (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]$/u.test(prior) && text.startsWith(prior)));
}
export function joinSpeech(a:string,b:string){
  if(!a || !b)return a||b;
  return a+(/^[,.;:!?%\u2026\u3002\uff0c\uff01\uff1f]/u.test(b)?'':' ')+b;
}
export function createSpeechTranscript() {
  type Slot={text:string; final:boolean; committed:string; interim:string};
  let slots:Slot[]=[];
  let completed='';
  return (event:SpeechRecognitionEventLike)=>{
    const prior=slots.at(-1)?.committed||completed;
    if(!event.results.length){
      completed=prior;
      slots=[];
      return {finalTranscript:completed,interimTranscript:''};
    }
    const offset=Math.max(0,Math.min(event.resultIndex??0,slots.length,event.results.length-1));
    const first=event.results[0]?.[0]?.transcript?.trim()||'';
    // A restarted engine can reuse slot zero, replaying the entire previous
    // transcript or beginning a distinct segment. Keep only committed speech.
    if(!offset && event.results.length===1 && speechKey(first).includes(' ') &&
      extendsSpeech(speechKey(prior),speechKey(first)) && speechKey(first)!==speechKey(prior)){
      return {finalTranscript:prior,interimTranscript:''};
    }
    if(!offset && slots[0]?.final && first && speechKey(first)!==speechKey(slots[0].text)){
      if(extendsSpeech(speechKey(first),speechKey(prior)))completed='';
      else if(!extendsSpeech(speechKey(first),speechKey(slots[0].text)))completed=prior;
    }
    if(!offset && extendsSpeech(speechKey(first),speechKey(completed)))completed='';
    slots.length=offset;
    let committed=slots.at(-1)?.committed||completed;
    let interim=slots.at(-1)?.interim||'';
    for(let i=offset;i<event.results.length;i++){
      const row=event.results[i];
      const text=(row?.[0]?.transcript||'').trim().replace(/\s+/gu,' ');
      const final=!!row?.isFinal;
      if(text){
        const key=speechKey(text),base=speechKey(committed);
        const last=slots.at(-1);
        const cumulative=extendsSpeech(key,base);
        const repeatWord=final && last?.final && key===base && !key.includes(' ');
        if(final){
          if(cumulative && !repeatWord)committed=text;
          else if(!key.includes(' ') || !extendsSpeech(base,key)){
            // A restarted recognition stream may only repeat its newest segment.
            if(last?.final && key.includes(' ') && extendsSpeech(key,speechKey(last.text)) &&
                committed.endsWith(last.text)){
              committed=committed.slice(0,-last.text.length)+text;
            }else committed=joinSpeech(committed,text);
          }
          interim='';
        }else if(cumulative){
          // The interim may repeat committed speech with case/punctuation revisions.
          const words=base.split(' ').length;
          const matches=Array.from(text.matchAll(/[^\p{P}\s]+/gu));
          const end=matches[words-1];
          const start=end ? end.index!+end[0].length : 0;
          interim=text.slice(start===text.length && key!==base ? committed.length : start).trim();
        }else if(!extendsSpeech(base,key)){
          interim=extendsSpeech(key,speechKey(interim))?text:joinSpeech(interim,text);
        }
      }
      slots.push({text,final,committed,interim});
    }
    return {finalTranscript:committed,interimTranscript:interim};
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
