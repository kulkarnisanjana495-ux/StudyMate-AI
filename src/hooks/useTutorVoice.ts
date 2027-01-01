import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  createSpeechTranscript, speechKey, extendsSpeech, joinSpeech,
  formatMarkdownForSpeech,
  getSpeechRecognitionConstructor,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  mapSpeechRecognitionError,
  mergePromptWithTranscript,
  type SpeechRecognitionInstance,
} from '../services/aiTutor/speechVoice';

interface UseVoiceRecognitionOptions {
  value: string;
  onChange: (nextValue: string) => void;
  disabled?: boolean;
  maxLength?: number;
}

// A tab can mount several composers, but the microphone has one owner.
let releaseMicrophone: (()=>void)|null=null;

export function useVoiceRecognition({
  value,
  onChange,
  disabled = false,
  maxLength = 1500,
}: UseVoiceRecognitionOptions) {
  const [isListening, setIsListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [voiceError, setVoiceError] = useState('');

  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const draft=useRef({before:'',speech:'',after:'',displayed:'',cancelBase:''});
  const previous=useRef({speech:'',displayed:'',before:''});
  const onChangeRef=useRef(onChange);
  const isSupported=isSpeechRecognitionSupported();

  const close=useCallback((abort=false)=>{
    const active=recognitionRef.current;
    if(!active)return;
    recognitionRef.current=null;
    releaseMicrophone=null;
    active.onstart=active.onresult=active.onerror=active.onend=null;
    if(abort){
      try{if(active.abort)active.abort();else active.stop()}catch{/* already ended */}
    }
    setIsListening(false);
    setInterimTranscript('');
  },[]);
  const stopRecording=useCallback(()=>{
    const active=recognitionRef.current;
    if(!active)return;
    const {before,speech,displayed,after}=draft.current;
    if(!after)previous.current={before,speech,displayed};
    close();
    try{active.stop()}catch{try{active.abort?.()}catch{/* already ended */}}
  },[close]);
  const cancelRecording=useCallback(()=>{
    if(!recognitionRef.current)return;
    close(true);
    onChangeRef.current(draft.current.cancelBase+draft.current.after);
    setVoiceError('');
  },[close]);

  useLayoutEffect(()=>{
    onChangeRef.current=onChange;
    if(!recognitionRef.current)return;
    if(disabled){close(true);return}
    const d=draft.current;
    if(value===d.displayed)return;
    // Track keyboard edits outside the dictated span. If the user rewrites
    // speech itself, hand control to the keyboard rather than undoing it.
    const anchor=d.displayed.slice(d.before.length,d.displayed.length-d.after.length);
    const at=anchor ? (value.startsWith(d.before+anchor)?d.before.length:value.lastIndexOf(anchor)) : -1;
    if(!d.speech)d.cancelBase=d.before=value;
    else if(at>=0){
      if(d.before!==value.slice(0,at))d.cancelBase=value.slice(0,at);
      d.before=value.slice(0,at);
      d.after=value.slice(at+anchor.length);
    }else{close(true);return}
    d.displayed=value;
  },[value,onChange,disabled,close]);

  const startRecording=useCallback(()=>{
    if(disabled||recognitionRef.current)return;
    setVoiceError('');
    const Constructor=getSpeechRecognitionConstructor();
    if(!Constructor){setVoiceError('Voice input is unavailable. Type your question instead.');return}
    releaseMicrophone?.();
    try{
      const active=new Constructor();
      recognitionRef.current=active;
      releaseMicrophone=()=>close(true);
      const d=draft.current={before:value,speech:'',after:'',displayed:value,cancelBase:value};
      const read=createSpeechTranscript();
      const current=()=>recognitionRef.current===active;
      let started=false;
      active.continuous=true;
      active.interimResults=true;
      active.lang=navigator.language||'en-US';
      active.onstart=()=>{
        if(!current())return;
        if(started)read({results:[]});
        started=true;
      };
      active.onresult=event=>{
        if(!current())return;
        const {finalTranscript,interimTranscript:interim}=read(event);
        setInterimTranscript(interim);
        const spoken=joinSpeech(finalTranscript,interim);
        const last=previous.current;
        if(d.before===last.displayed && last.speech.includes(' ') &&
          extendsSpeech(speechKey(spoken),speechKey(last.speech)))d.before=last.before;
        d.speech=spoken;
        const next=mergePromptWithTranscript(d.before,spoken,Math.max(0,maxLength-d.after.length))+d.after;
        if(next!==d.displayed){d.displayed=next;onChangeRef.current(next)}
      };
      active.onerror=event=>{
        if(!current())return;
        close();
        setVoiceError(mapSpeechRecognitionError(event.error));
      };
      active.onend=()=>{
        if(!current())return;
        if(!d.after)previous.current={before:d.before,speech:d.speech,displayed:d.displayed};
        close();
      };
      setIsListening(true);
      active.start();
    }catch{
      close(true);
      setVoiceError('Voice recording could not start. Check microphone permissions and try again.');
    }
  },[close,disabled,maxLength,value]);

  useLayoutEffect(()=>{
    const leave=()=>close(true);
    window.addEventListener('pagehide',leave);
    return ()=>{window.removeEventListener('pagehide',leave);leave()};
  },[close]);

  return {
    isSupported,
    isListening,
    interimTranscript,
    voiceError,
    clearVoiceError: () => setVoiceError(''),
    startRecording,
    stopRecording,
    cancelRecording,
  };
}

export function useTutorSpeechSynthesis() {
  const isSupported = isSpeechSynthesisSupported();
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [isPaused, setIsPaused] = useState(false);
  const [ttsError, setTtsError] = useState('');
  const activeUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);

  const stopSpeaking = useCallback(() => {
    activeUtteranceRef.current = null;
    if (isSupported && typeof window !== 'undefined') {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore synthesis cancel errors
      }
    }
    setSpeakingMessageId(null);
    setIsPaused(false);
  }, [isSupported]);

  const togglePause = useCallback(() => {
    if (!isSupported || !speakingMessageId || typeof window === 'undefined') return;
    try {
      if (isPaused) {
        window.speechSynthesis.resume();
        setIsPaused(false);
      } else {
        window.speechSynthesis.pause();
        setIsPaused(true);
      }
    } catch {
      setTtsError('Audio playback pause/resume is not available in this browser.');
    }
  }, [isPaused, isSupported, speakingMessageId]);

  const speakMessage = useCallback(
    (messageId: string, markdownContent: string) => {
      setTtsError('');
      if (!isSupported || typeof window === 'undefined') {
        setTtsError('Text-to-speech playback is not supported in this browser.');
        return;
      }

      if (speakingMessageId === messageId) {
        togglePause();
        return;
      }

      const readableText = formatMarkdownForSpeech(markdownContent);
      if (!readableText) return;

      try {
        window.speechSynthesis.cancel();
        const utterance = new window.SpeechSynthesisUtterance(readableText);
        utterance.lang =
          (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
        utterance.rate = 1;

        utterance.onend = () => {
          if (activeUtteranceRef.current === utterance) {
            activeUtteranceRef.current = null;
            setSpeakingMessageId(null);
            setIsPaused(false);
          }
        };

        utterance.onerror = () => {
          if (activeUtteranceRef.current === utterance) {
            activeUtteranceRef.current = null;
            setSpeakingMessageId(null);
            setIsPaused(false);
          }
        };

        activeUtteranceRef.current = utterance;
        setSpeakingMessageId(messageId);
        setIsPaused(false);
        window.speechSynthesis.speak(utterance);
      } catch {
        activeUtteranceRef.current = null;
        setSpeakingMessageId(null);
        setIsPaused(false);
        setTtsError('Could not play this response aloud.');
      }
    },
    [isSupported, speakingMessageId, togglePause]
  );

  useEffect(() => {
    return () => {
      activeUtteranceRef.current = null;
      if (isSupported && typeof window !== 'undefined') {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // Ignore unmount cancel error
        }
      }
    };
  }, [isSupported]);

  return {
    isSupported,
    speakingMessageId,
    isPaused,
    ttsError,
    clearTtsError: () => setTtsError(''),
    speakMessage,
    togglePause,
    stopSpeaking,
  };
}
