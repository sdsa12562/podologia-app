import { Mic, MicOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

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

interface VoiceDictationButtonProps {
  onTranscript: (text: string) => void;
}

/**
 * Compact icon-only microphone dictation button.
 * - Uses onMouseDown preventDefault so clicking Start/Stop NEVER steals focus from the
 *   active input/textarea (which would otherwise cancel Windows Voice Typing's utterance).
 * - Syncs the final DOM value back into React state on stop so dictated text is always saved.
 */
export function VoiceDictationButton({ onTranscript }: VoiceDictationButtonProps) {
  const [listening, setListening] = useState(false);
  const [stopping, setStopping] = useState(false);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const activeFieldRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const latestDictatedValueRef = useRef<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // ignore
        }
        recognitionRef.current = null;
      }
    };
  }, []);

  // Track real-time DOM updates while native dictation is active so we never lose spoken text
  useEffect(() => {
    if (!listening || !activeFieldRef.current) return;
    const field = activeFieldRef.current;

    const handleDomUpdate = () => {
      latestDictatedValueRef.current = field.value;
    };

    field.addEventListener('input', handleDomUpdate);
    field.addEventListener('compositionend', handleDomUpdate);
    return () => {
      field.removeEventListener('input', handleDomUpdate);
      field.removeEventListener('compositionend', handleDomUpdate);
    };
  }, [listening]);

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
    const field = findAssociatedField();
    activeFieldRef.current = field;
    latestDictatedValueRef.current = field ? field.value : null;

    // 1. Native Windows Voice Typing via Electron Main IPC
    if (window.podologiaAPI?.triggerNativeDictation) {
      if (field) {
        focusFieldAtEnd(field);
      }
      setListening(true);
      const res = await window.podologiaAPI.triggerNativeDictation();
      if (res?.ok) {
        return;
      }
      setListening(false);
    }

    // 2. Fallback: browser Web Speech API
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;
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
        setListening(false);
      };
      recognition.onend = () => {
        setListening(false);
        recognitionRef.current = null;
      };

      recognitionRef.current = recognition;
      recognition.start();
      setListening(true);
    } catch {
      setListening(false);
    }
  }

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
      className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition disabled:opacity-70 ${
        listening
          ? 'animate-pulse border-red-600 bg-red-600 text-white shadow-sm'
          : 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
      }`}
    >
      {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
    </button>
  );
}
