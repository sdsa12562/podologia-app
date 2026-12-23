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

interface VoiceDictationButtonProps {
  onTranscript: (text: string) => void;
}

/**
 * Compact icon-only microphone dictation button.
 * In the desktop Electron Windows app, focuses the associated text input/textarea
 * and triggers Windows' built-in Spanish Voice Typing natively via IPC so dictation
 * works 100% reliably without external cloud API keys. Falls back to Web Speech API in browsers.
 */
export function VoiceDictationButton({ onTranscript }: VoiceDictationButtonProps) {
  const [listening, setListening] = useState(false);
  const btnRef = useRef<HTMLButtonElement | null>(null);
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

  function focusAssociatedField(): boolean {
    const btn = btnRef.current;
    if (!btn) return false;
    // Walk up 2 levels to locate the sibling input or textarea inside the same field wrapper
    const container = btn.parentElement?.parentElement ?? btn.parentElement;
    if (!container) return false;
    const field = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      'textarea, input[type="text"], input:not([type])'
    );
    if (field) {
      field.focus();
      const len = field.value.length;
      try {
        field.setSelectionRange(len, len);
      } catch {
        // ignore if unsupported
      }
      return true;
    }
    return false;
  }

  async function handleToggle() {
    if (listening) {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // ignore
        }
        recognitionRef.current = null;
      } else if (window.podologiaAPI?.triggerNativeDictation) {
        focusAssociatedField();
        await window.podologiaAPI.triggerNativeDictation();
      }
      setListening(false);
      return;
    }

    // 1. Native Windows Voice Typing via Electron Main IPC (most reliable in desktop app)
    if (window.podologiaAPI?.triggerNativeDictation) {
      focusAssociatedField();
      setListening(true);
      const res = await window.podologiaAPI.triggerNativeDictation();
      if (res?.ok) {
        // Clear pulsing state after a moment once Windows Voice Typing bar takes over
        window.setTimeout(() => setListening(false), 4000);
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
      onClick={() => void handleToggle()}
      aria-label={listening ? 'Detener dictado por voz' : 'Dictar por voz'}
      title={listening ? 'Detener dictado por voz' : 'Dictar por voz'}
      className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition ${
        listening
          ? 'animate-pulse border-red-600 bg-red-600 text-white shadow-sm'
          : 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
      }`}
    >
      {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
    </button>
  );
}
