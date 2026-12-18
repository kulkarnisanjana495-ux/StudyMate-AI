import React, { useId } from 'react';
import { Loader2, Mic, MicOff, Send, Square, X } from 'lucide-react';
import { Button } from '../ui/Button';
import { useVoiceRecognition } from '../../hooks/useTutorVoice';

interface TutorPromptComposerProps {
  value: string;
  onChange: (nextValue: string) => void;
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  placeholder: string;
  rows?: number;
  maxLength?: number;
  disabled?: boolean;
  busy?: boolean;
  label?: string;
  submitLabel?: string;
  extraFields?: React.ReactNode;
  formClassName?: string;
}

export const TutorPromptComposer: React.FC<TutorPromptComposerProps> = ({
  value,
  onChange,
  onSubmit,
  placeholder,
  rows = 3,
  maxLength = 1500,
  disabled = false,
  busy = false,
  label,
  submitLabel = 'Send',
  extraFields,
  formClassName = 'space-y-3',
}) => {
  const inputId = useId();
  const {
    isSupported,
    isListening,
    interimTranscript,
    voiceError,
    clearVoiceError,
    startRecording,
    stopRecording,
    cancelRecording,
  } = useVoiceRecognition({
    value,
    onChange,
    disabled: disabled || busy,
    maxLength,
  });

  const handleFormSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    if (disabled || busy) {
      event.preventDefault();
      return;
    }
    if (isListening) {
      stopRecording();
    }
    onSubmit(event);
  };

  const micLabel = isListening
    ? 'Stop voice recording'
    : !isSupported
      ? 'Voice input not supported in this browser'
      : 'Speak your question using voice mode';

  const textareaElement = (
    <div className="flex items-end gap-2">
      <textarea
        id={inputId}
        required
        maxLength={maxLength}
        rows={rows}
        value={value}
        disabled={disabled || busy}
        onChange={(event) => {
          if (voiceError) clearVoiceError();
          onChange(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            if (!disabled && !busy && value.trim()) {
              event.currentTarget.form?.requestSubmit();
            }
          }
        }}
        placeholder={placeholder}
        className="min-w-0 flex-1 resize-y rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-white dark:placeholder:text-slate-500"
      />
      <button
        type="button"
        onClick={isListening ? stopRecording : startRecording}
        disabled={disabled || busy}
        aria-label={micLabel}
        aria-pressed={isListening}
        title={micLabel}
        className={`relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border transition-all focus:outline-none focus:ring-2 focus:ring-indigo-500/30 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer ${
          isListening
            ? 'border-rose-400 bg-rose-50 text-rose-600 shadow-sm shadow-rose-500/20 dark:border-rose-700 dark:bg-rose-950/60 dark:text-rose-400'
            : isSupported
              ? 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-indigo-700 dark:hover:bg-indigo-950/40 dark:hover:text-indigo-400'
              : 'border-slate-200 bg-slate-50 text-slate-400 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-500 dark:hover:bg-slate-800'
        }`}
      >
        {isListening && (
          <span
            aria-hidden="true"
            className="absolute inset-0 rounded-xl border-2 border-rose-400/70 animate-ping dark:border-rose-500/50"
          />
        )}
        {isSupported ? (
          <Mic className={`h-4 w-4 ${isListening ? 'animate-pulse' : ''}`} aria-hidden="true" />
        ) : (
          <MicOff className="h-4 w-4" aria-hidden="true" />
        )}
      </button>
    </div>
  );

  return (
    <form onSubmit={handleFormSubmit} className={formClassName}>
      {label && (
        <label htmlFor={inputId} className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
          {label}
        </label>
      )}
      {textareaElement}

      {isListening && (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-col gap-2.5 rounded-xl border border-rose-200 bg-rose-50/90 px-3.5 py-2.5 text-xs dark:border-rose-900/60 dark:bg-rose-950/30 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-center gap-2.5 text-rose-700 dark:text-rose-300">
            <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden="true">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rose-500 opacity-75" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-rose-600 dark:bg-rose-400" />
            </span>
            <span className="font-semibold">Listening...</span>
            <span className="text-rose-600/90 dark:text-rose-300/80">
              {interimTranscript
                ? `Recognizing: "${interimTranscript}"`
                : 'Speak clearly. You can edit the text before sending.'}
            </span>
          </div>
          <div className="flex items-center gap-2 self-end sm:self-auto">
            <button
              type="button"
              onClick={stopRecording}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-700 transition-colors hover:bg-rose-100 dark:border-rose-800 dark:bg-slate-900 dark:text-rose-300 dark:hover:bg-rose-950/60 cursor-pointer"
            >
              <Square className="h-3 w-3" aria-hidden="true" />
              Stop
            </button>
            <button
              type="button"
              onClick={cancelRecording}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
            >
              <X className="h-3 w-3" aria-hidden="true" />
              Cancel recording
            </button>
          </div>
        </div>
      )}

      {voiceError && (
        <div
          role="alert"
          className="flex items-start justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
        >
          <span>{voiceError}</span>
          <button
            type="button"
            onClick={clearVoiceError}
            aria-label="Dismiss voice notice"
            className="shrink-0 rounded-md p-0.5 text-amber-700 hover:bg-amber-100 dark:text-amber-300 dark:hover:bg-amber-900/40 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {extraFields}

      <div className="flex justify-end">
        <Button
          type="submit"
          isLoading={busy}
          disabled={!value.trim() || disabled || busy}
          leftIcon={busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        >
          {submitLabel}
        </Button>
      </div>
    </form>
  );
};
