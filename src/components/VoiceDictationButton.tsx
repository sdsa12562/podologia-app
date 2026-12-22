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
  label?: string;
}

export function VoiceDictationButton({
  onTranscript,
  label = 'Dictar',
}: VoiceDictationButtonProps) {
  const [listening, setListening] = useState(false);
  const [interimText, setInterimText] = useState('');
  const [hint, setHint] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // Ignore cleanup error
        }
        recognitionRef.current = null;
      }
    };
  }, []);

  function stopListening() {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore stop errors
      }
      recognitionRef.current = null;
    }
    setListening(false);
    setInterimText('');
  }

  function toggleListening() {
    if (listening) {
      stopListening();
      return;
    }

    setHint(null);
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setHint(
        'Dictado web no disponible en este entorno. Consejo: haz clic en el cuadro de texto y presiona Win + H para usar el dictado por voz de Windows.'
      );
      return;
    }

    try {
      const recognition = new Ctor();
      recognition.lang = 'es-MX';
      recognition.continuous = true;
      recognition.interimResults = true;

      recognition.onresult = (event) => {
        let finalChunk = '';
        let interimChunk = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          const text = result[0]?.transcript ?? '';
          if (result.isFinal) {
            finalChunk += text;
          } else {
            interimChunk += text;
          }
        }
        setInterimText(interimChunk.trim());
        if (finalChunk.trim()) {
          onTranscriptRef.current(finalChunk.trim());
        }
      };

      recognition.onerror = (event) => {
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          setHint(
            'Permiso de micrófono denegado. Actívalo en Windows o presiona Win + H dentro del campo de texto.'
          );
        } else if (event.error === 'network') {
          setHint(
            'El dictado del navegador requiere conexión o servicio de voz. Puedes usar el dictado integrado de Windows presionando Win + H.'
          );
        } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
          setHint(
            `No se pudo iniciar el dictado (${event.error}). También puedes usar Win + H en Windows.`
          );
        }
        setListening(false);
        setInterimText('');
      };

      recognition.onend = () => {
        setListening(false);
        setInterimText('');
        recognitionRef.current = null;
      };

      recognitionRef.current = recognition;
      recognition.start();
      setListening(true);
    } catch {
      setHint(
        'No se pudo activar el micrófono. Consejo: usa Win + H dentro del cuadro de texto para dictado nativo en Windows.'
      );
      setListening(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        type="button"
        onClick={toggleListening}
        className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border px-3 py-1 text-xs font-bold transition ${
          listening
            ? 'animate-pulse border-red-600 bg-red-600 text-white shadow-sm'
            : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
        }`}
        title="Dictar en español por micrófono (o usa Win + H en Windows)"
      >
        {listening ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
        <span>{listening ? 'Detener dictado' : label}</span>
      </button>

      {listening && interimText && (
        <span className="max-w-xs truncate rounded-lg bg-red-50 px-2 py-0.5 text-[11px] font-medium text-red-700">
          Escuchando: “{interimText}”
        </span>
      )}

      {hint && (
        <span className="max-w-sm rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-900">
          {hint}
        </span>
      )}
    </div>
  );
}
