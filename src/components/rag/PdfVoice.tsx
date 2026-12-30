import { useEffect, useState } from 'react';
import { Mic, Pause, Play, Square, Volume2, X } from 'lucide-react';
import { useTutorSpeechSynthesis, useVoiceRecognition } from '../../hooks/useTutorVoice';

const button = 'inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-indigo-800 hover:bg-indigo-50 focus-visible:outline-2 focus-visible:outline-indigo-500 disabled:cursor-not-allowed dark:border-slate-600 dark:text-indigo-200 dark:hover:bg-slate-800';

export function spokenPdfAnswer(markdown: string) {
  // Tutor handles headings, lists, diagrams and table separators.
  return markdown
    .replace(/(?:~~~|\x60{3})[\s\S]*?(?:~~~|\x60{3}|$)/g, ' Code example on screen. ')
    .replace(/<\/?[a-zA-Z][^>\n]*>/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/(?:https?:\/\/|www\.)\S+/gi, '')
    .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '$1 over $2')
    .replace(/\\sqrt\{([^{}]+)\}/g, 'square root of $1')
    .replace(/\\(?:times|cdot)\b|×/g, ' times ')
    .replace(/\^\{?2\}?(?!\d)/g, ' squared ')
    .replace(/\^/g, ' to the power of ')
    .replace(/\\(?:left|right)\b|[{}$\\]/g, ' ')
    .replace(/=/g, ' equals ');
}

export function usePdfVoice(scope: string) {
  const speech = useTutorSpeechSynthesis();
  const [recording, setRecording] = useState(false);
  const { stopSpeaking } = speech;
  useEffect(() => {
    window.addEventListener('pagehide', stopSpeaking);
    return () => {
      window.removeEventListener('pagehide', stopSpeaking);
      stopSpeaking();
    };
  }, [scope, stopSpeaking]);
  return { speech, recording, setRecording };
}

type Voice = ReturnType<typeof usePdfVoice>;

export function PdfMic({voice, value, onChange, disabled, maxLength = 2000}: {
  voice: Voice; maxLength?: number; value: string; onChange: (text: string) => void; disabled: boolean;
}) {
  const mic = useVoiceRecognition({value, onChange, disabled, maxLength});
  const [processing, setProcessing] = useState(false);
  const {setRecording} = voice;
  useEffect(() => {
    setRecording(mic.isListening);
    if (!mic.isListening) setProcessing(false);
    return () => setRecording(false);
  }, [mic.isListening, setRecording]);
  useEffect(() => {
    if (!mic.isListening) return;
    window.addEventListener('pagehide', mic.cancelRecording);
    return () => window.removeEventListener('pagehide', mic.cancelRecording);
  }, [mic.isListening, mic.cancelRecording]);

  if (!mic.isSupported) return <p className="text-xs">Voice input unavailable in this browser. Type your question instead.</p>;
  return <div className="flex flex-wrap items-center gap-2">
    {mic.isListening ? <>
      <button className={button} type="button" disabled={processing} onClick={() => { setProcessing(true); mic.stopRecording(); }}><Square size={15}/>Stop recording</button>
      <button className={button} type="button" onClick={mic.cancelRecording}><X size={15}/>Cancel recording</button>
      <span role="status">{processing ? 'Processing speech…' : 'Listening…'}</span>
    </> : <button className={button} type="button" disabled={disabled || voice.recording}
      title="Your browser may process speech online. Review the text before sending."
      onClick={() => {voice.speech.stopSpeaking(); mic.startRecording();}}><Mic size={16}/>Dictate question</button>}
    {!mic.isListening && <span className="text-xs text-slate-600 dark:text-slate-300">Your browser may process speech online.</span>}
    {mic.voiceError && <span role="alert" className="text-sm text-rose-800 dark:text-rose-200">{mic.voiceError}</span>}
  </div>;
}

export function PdfListen({voice, id, answer}: {voice: Voice; id: string; answer: string}) {
  const {speech, recording} = voice;
  const active = speech.speakingMessageId === id;
  if (!speech.isSupported) return <p className="text-xs">Audio playback unavailable in this browser.</p>;
  const canPause = typeof window.speechSynthesis.pause === 'function' && typeof window.speechSynthesis.resume === 'function';
  return <div className="my-2 flex flex-wrap items-center gap-2 print:hidden">
    {active ? <>
      {canPause && <button className={button} type="button" onClick={speech.togglePause}>{speech.isPaused ? <><Play size={16}/>Resume</> : <><Pause size={16}/>Pause</>}</button>}
      <button className={button} type="button" onClick={speech.stopSpeaking}><Square size={16}/>Stop playback</button>
    </> : <button className={button} type="button" disabled={recording}
      onClick={() => speech.speakMessage(id, spokenPdfAnswer(answer))}><Volume2 size={16}/>Listen</button>}
    {speech.ttsError && <span role="alert">{speech.ttsError}</span>}
  </div>;
}
