import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createSpeechTranscript,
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
  const baseTextRef = useRef('');
  const cancelledRef = useRef(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const isSupported = isSpeechRecognitionSupported();

  const cleanupRecognition = useCallback(() => {
    const active = recognitionRef.current;
    recognitionRef.current = null;
    if (active) {
      active.onstart = null;
      active.onresult = null;
      active.onerror = null;
      active.onend = null;
    }
    setIsListening(false);
    setInterimTranscript('');
  }, []);

  const stopRecording = useCallback(() => {
    const active = recognitionRef.current;
    if (!active) {
      setIsListening(false);
      setInterimTranscript('');
      return;
    }
    cancelledRef.current = false;
    try {
      active.stop();
    } catch {
      cleanupRecognition();
    }
  }, [cleanupRecognition]);

  const cancelRecording = useCallback(() => {
    const active = recognitionRef.current;
    cancelledRef.current = true;
    onChangeRef.current(baseTextRef.current);
    if (active) {
      try {
        if (typeof active.abort === 'function') {
          active.abort();
        } else {
          active.stop();
        }
      } catch {
        // Ignore abort errors
      }
    }
    cleanupRecognition();
    setVoiceError('');
  }, [cleanupRecognition]);

  const startRecording = useCallback(() => {
    if (disabled) return;
    setVoiceError('');

    const RecognitionCtor = getSpeechRecognitionConstructor();
    if (!RecognitionCtor) {
      setVoiceError(
        'Voice input is not supported in this browser. You can type your question or use Chrome, Edge, or Safari.'
      );
      return;
    }

    if (recognitionRef.current) {
      stopRecording();
      return;
    }

    baseTextRef.current = value;
    cancelledRef.current = false;

    try {
      const recognition = new RecognitionCtor();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang =
        (typeof navigator !== 'undefined' && navigator.language) || 'en-US';

      recognition.onstart = () => {
        if (recognitionRef.current === recognition) {
          setIsListening(true);
        }
      };

      const transcript = createSpeechTranscript();
      let displayed = value;
      recognition.onresult = (event) => {
        if (cancelledRef.current || recognitionRef.current !== recognition) return;
        const { finalTranscript, interimTranscript: currentInterim } =
          transcript(event);
        setInterimTranscript(currentInterim);
        const spokenCombined = [finalTranscript, currentInterim]
          .filter(Boolean)
          .join(' ');
        const next = mergePromptWithTranscript(baseTextRef.current, spokenCombined, maxLength);
        if (next !== displayed) {
          displayed = next;
          onChangeRef.current(next);
        }
      };

      recognition.onerror = (event) => {
        if (cancelledRef.current || recognitionRef.current !== recognition) return;
        const friendly = mapSpeechRecognitionError(event.error);
        if (friendly) {
          setVoiceError(friendly);
        }
        if (
          event.error === 'not-allowed' ||
          event.error === 'service-not-allowed' ||
          event.error === 'audio-capture'
        ) {
          onChangeRef.current(baseTextRef.current);
          cleanupRecognition();
        }
      };

      recognition.onend = () => {
        if (recognitionRef.current === recognition) {
          cleanupRecognition();
        }
      };

      recognitionRef.current = recognition;
      setIsListening(true);
      recognition.start();
    } catch (startError) {
      cleanupRecognition();
      setVoiceError(
        startError instanceof Error && startError.message
          ? startError.message
          : 'Voice recording could not start. Check microphone permissions and try again.'
      );
    }
  }, [cleanupRecognition, disabled, maxLength, stopRecording, value]);

  useEffect(() => {
    return () => {
      const active = recognitionRef.current;
      if (active) {
        cancelledRef.current = true;
        active.onstart = null;
        active.onresult = null;
        active.onerror = null;
        active.onend = null;
        try {
          if (active.abort) active.abort(); else active.stop();
        } catch {
          // Ignore cleanup errors
        }
        recognitionRef.current = null;
      }
    };
  }, []);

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
