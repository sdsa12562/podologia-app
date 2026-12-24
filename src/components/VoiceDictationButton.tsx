import { Mic, MicOff } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { getDictationEnabled, subscribeDictationEnabled } from '../utils/appPrefs';

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: {
      isFinal: boolean;
      [index: number]: { transcript: string };
    };
  };
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

/**
 * Forces React's controlled input/textarea state to stay in sync with whatever text
 * Windows Voice Typing (TSF/UIA) wrote into the DOM element, without duplicating text.
 */
function syncFieldValueToReact(field: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  if (descriptor?.set) {
    descriptor.set.call(field, value);
  } else {
    field.value = value;
  }
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

// Single-active-mic coordinator: ensures starting dictation on another field never leaves
// a previous optional/primary mic button stuck in the red listening state.
let currentActiveMicId: string | null = null;
const micResetHandlers = new Map<string, () => void>();

function claimActiveMic(id: string) {
  if (currentActiveMicId && currentActiveMicId !== id) {
    const prevReset = micResetHandlers.get(currentActiveMicId);
    prevReset?.();
  }
  currentActiveMicId = id;
}

function releaseActiveMic(id: string) {
  if (currentActiveMicId === id) {
    currentActiveMicId = null;
  }
}

interface VoiceDictationButtonProps {
  onTranscript: (text: string) => void;
  /** 'md' for primary clinical notes; 'sm' for compact non-intrusive optional fields */
  size?: 'md' | 'sm';
}

/**
 * Compact icon-only microphone dictation button.
 * - Respects the global Settings toggle to disable/hide dictation completely.
 * - Uses onMouseDown preventDefault so clicking Start/Stop NEVER steals focus from the
 *   active input/textarea (which would otherwise cancel Windows Voice Typing's utterance).
 * - Automatically resets the red active indicator when focus leaves the field, Escape is pressed,
 *   another mic is started, or the form submits — never staying stuck red.
 */
export function VoiceDictationButton({ onTranscript, size = 'md' }: VoiceDictationButtonProps) {
  const instanceId = useId();
  const [dictationAllowed, setDictationAllowed] = useState<boolean>(() => getDictationEnabled());
  const [listening, setListening] = useState(false);
  const [stopping, setStopping] = useState(false);

  useEffect(() => subscribeDictationEnabled(setDictationAllowed), []);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const activeFieldRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const latestDictatedValueRef = useRef<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

  // Register reset callback so another mic button can cleanly deactivate this one
  useEffect(() => {
    micResetHandlers.set(instanceId, () => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // ignore
        }
        recognitionRef.current = null;
      }
      latestDictatedValueRef.current = null;
      setStopping(false);
      setListening(false);
    });
    return () => {
      micResetHandlers.delete(instanceId);
      releaseActiveMic(instanceId);
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // ignore
        }
        recognitionRef.current = null;
      }
    };
  }, [instanceId]);

  // Track real-time DOM updates & auto-clear red state when focus leaves the field or Esc is pressed
  useEffect(() => {
    if (!listening) return;
    const field = activeFieldRef.current;

    const handleDomUpdate = () => {
      if (field) {
        latestDictatedValueRef.current = field.value;
      }
    };

    const handleFinishQuietly = () => {
      if (field) {
        const domNow = field.value;
        const preserved =
          domNow.trim().length > 0
            ? domNow
            : latestDictatedValueRef.current && latestDictatedValueRef.current.trim().length > 0
              ? latestDictatedValueRef.current
              : domNow;
        if (preserved !== domNow) {
          syncFieldValueToReact(field, preserved);
        }
      }
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // ignore
        }
        recognitionRef.current = null;
      }
      latestDictatedValueRef.current = null;
      releaseActiveMic(instanceId);
      setStopping(false);
      setListening(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleFinishQuietly();
      }
    };

    const form = field?.closest('form') ?? null;

    if (field) {
      field.addEventListener('input', handleDomUpdate);
      field.addEventListener('compositionend', handleDomUpdate);
      // Because the mic button uses onMouseDown preventDefault, clicking the mic button itself
      // does NOT blur the field; blurring means the user moved on to another field/action!
      field.addEventListener('blur', handleFinishQuietly);
    }
    if (form) {
      form.addEventListener('submit', handleFinishQuietly);
    }
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      if (field) {
        field.removeEventListener('input', handleDomUpdate);
        field.removeEventListener('compositionend', handleDomUpdate);
        field.removeEventListener('blur', handleFinishQuietly);
      }
      if (form) {
        form.removeEventListener('submit', handleFinishQuietly);
      }
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [listening, instanceId]);

  function findAssociatedField(): HTMLInputElement | HTMLTextAreaElement | null {
    const btn = btnRef.current;
    if (!btn) return null;
    const container = btn.parentElement?.parentElement ?? btn.parentElement;
    if (!container) return null;
    return container.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      'textarea, input[type="text"], input:not([type])'
    );
  }

  function focusFieldAtEnd(field: HTMLInputElement | HTMLTextAreaElement): void {
    field.focus();
    const len = field.value.length;
    try {
      field.setSelectionRange(len, len);
    } catch {
      // ignore if unsupported
    }
  }

  async function handleToggle() {
    if (stopping) return;

    if (listening) {
      releaseActiveMic(instanceId);
      // Web Speech API fallback stop
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // ignore
        }
        recognitionRef.current = null;
        setListening(false);
        return;
      }

      // Native Windows Voice Typing stop:
      // 1) Do NOT blur or call setSelectionRange (preserves active TSF dictation buffer!)
      // 2) Send Win+H to stop Voice Typing and commit the final spoken words
      // 3) Wait briefly for Windows to flush the final phrase, then sync DOM value to React
      setStopping(true);
      try {
        const field = activeFieldRef.current ?? findAssociatedField();
        if (field) {
          latestDictatedValueRef.current = field.value;
        }

        if (window.podologiaAPI?.triggerNativeDictation) {
          await window.podologiaAPI.triggerNativeDictation();
        }

        // Give Windows Voice Typing a brief moment to commit the final phrase into the field
        await new Promise((r) => window.setTimeout(r, 350));

        if (field) {
          const domNow = field.value;
          const preserved =
            domNow.trim().length > 0
              ? domNow
              : latestDictatedValueRef.current && latestDictatedValueRef.current.trim().length > 0
                ? latestDictatedValueRef.current
                : domNow;
          syncFieldValueToReact(field, preserved);
        }
      } finally {
        latestDictatedValueRef.current = null;
        setStopping(false);
        setListening(false);
      }
      return;
    }

    // Start dictation
    claimActiveMic(instanceId);
    const field = findAssociatedField();
    activeFieldRef.current = field;
    latestDictatedValueRef.current = field ? field.value : null;

    // 1. Native Windows Voice Typing via Electron Main IPC
    if (window.podologiaAPI?.triggerNativeDictation) {
      if (field) {
        focusFieldAtEnd(field);
      }
      setListening(true);
      try {
        const res = await window.podologiaAPI.triggerNativeDictation();
        if (res?.ok) {
          return;
        }
      } catch {
        // fall through to Web Speech API fallback
      }
      releaseActiveMic(instanceId);
      setListening(false);
    }

    // 2. Fallback: browser Web Speech API
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      releaseActiveMic(instanceId);
      return;
    }
    try {
      const recognition = new Ctor();
      recognition.lang = 'es-MX';
      recognition.continuous = true;
      recognition.interimResults = false;

      recognition.onresult = (event) => {
        let finalChunk = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          if (result.isFinal) {
            finalChunk += result[0]?.transcript ?? '';
          }
        }
        if (finalChunk.trim()) {
          onTranscriptRef.current(finalChunk.trim());
        }
      };

      recognition.onerror = () => {
        releaseActiveMic(instanceId);
        setListening(false);
      };
      recognition.onend = () => {
        releaseActiveMic(instanceId);
        setListening(false);
        recognitionRef.current = null;
      };

      recognitionRef.current = recognition;
      recognition.start();
      setListening(true);
    } catch {
      releaseActiveMic(instanceId);
      setListening(false);
    }
  }

  if (!dictationAllowed) {
    return null;
  }

  const sizeClasses = size === 'sm' ? 'h-6 w-6' : 'h-8 w-8';
  const iconClasses = size === 'sm' ? 'h-3 w-3' : 'h-4 w-4';

  return (
    <button
      ref={btnRef}
      type="button"
      onMouseDown={(e) => {
        // Critical: prevent button press from stealing focus & cancelling active Windows Voice Typing
        e.preventDefault();
      }}
      onClick={() => void handleToggle()}
      disabled={stopping}
      aria-label={listening ? 'Detener dictado y conservar texto' : 'Dictar por voz'}
      title={listening ? 'Toca para detener el dictado y conservar lo dictado' : 'Dictar por voz'}
      className={`keep-circle inline-flex ${sizeClasses} shrink-0 items-center justify-center rounded-full border transition-all duration-150 disabled:opacity-70 ${
        listening
          ? 'animate-pulse border-red-600 bg-red-600 text-white shadow-sm'
          : size === 'sm'
            ? 'border-slate-200 bg-slate-50/90 text-slate-500 hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-700'
            : 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
      }`}
    >
      {listening ? <MicOff className={iconClasses} /> : <Mic className={iconClasses} />}
    </button>
  );
}
