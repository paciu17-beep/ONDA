import { Mic, Search, Square, Volume2, X } from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';

export type ListenPhase = 'idle' | 'listening' | 'analyzing';

interface AudioListenerProps {
  phase: ListenPhase;
  errorMessage: string | null;
  heardLyricsHint: string | null;
  onStartListening: () => void;
  onAudioCaptured: (audioBase64: string, mimeType: string) => void;
  onCancelListening: () => void;
  onSwitchToSearch: (prefill?: string) => void;
  onError: (msg: string) => void;
}

const RECORD_DURATION_SEC = 6;
const BAR_COUNT = 28;

const SAMPLE_PROMPTS = [
  { label: 'Bohemian Rhapsody · Queen', query: 'Bohemian Rhapsody Queen' },
  { label: 'La Cura · Franco Battiato', query: 'La Cura Franco Battiato' },
  { label: 'Blinding Lights · The Weeknd', query: 'Blinding Lights The Weeknd' },
  { label: 'Nel blu dipinto di blu · Modugno', query: 'Nel blu dipinto di blu Domenico Modugno' },
];

function getSupportedMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return 'audio/webm';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  for (const type of candidates) {
    if (MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return '';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('Errore conversione audio'));
        return;
      }
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Errore lettura audio'));
    reader.readAsDataURL(blob);
  });
}

export const AudioListener: React.FC<AudioListenerProps> = ({
  phase,
  errorMessage,
  heardLyricsHint,
  onStartListening,
  onAudioCaptured,
  onCancelListening,
  onSwitchToSearch,
  onError,
}) => {
  const [secondsLeft, setSecondsLeft] = useState(RECORD_DURATION_SEC);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [levels, setLevels] = useState<number[]>(() => Array(BAR_COUNT).fill(0.14));

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const cancelledRef = useRef(false);

  const cleanupMedia = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // Ignore already stopped recorder
      }
    }
    mediaRecorderRef.current = null;

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setLevels(Array(BAR_COUNT).fill(0.14));
  }, []);

  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      cleanupMedia();
    };
  }, [cleanupMedia]);

  const stopAndSubmit = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      mediaRecorderRef.current.stop();
    }
  }, []);

  const handleCancel = useCallback(() => {
    cancelledRef.current = true;
    cleanupMedia();
    setSecondsLeft(RECORD_DURATION_SEC);
    setElapsedSec(0);
    onCancelListening();
  }, [cleanupMedia, onCancelListening]);

  const handleListenClick = async () => {
    if (phase !== 'idle') return;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      onError(
        'Questo browser non supporta la registrazione da microfono. Usa la ricerca testuale per trovare il brano.',
      );
      return;
    }

    cancelledRef.current = false;
    chunksRef.current = [];
    setSecondsLeft(RECORD_DURATION_SEC);
    setElapsedSec(0);

    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: true,
          },
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }

      if (cancelledRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      streamRef.current = stream;
      onStartListening();

      // Web Audio API level analyzer for live waveform
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        audioCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        analyser.smoothingTimeConstant = 0.72;
        source.connect(analyser);

        const freqData = new Uint8Array(analyser.frequencyBinCount);
        const updateMeter = () => {
          if (!audioCtxRef.current) return;
          analyser.getByteFrequencyData(freqData);
          const nextLevels: number[] = [];
          for (let i = 0; i < BAR_COUNT; i++) {
            const idx = Math.min(freqData.length - 1, Math.floor((i / BAR_COUNT) * freqData.length));
            const raw = freqData[idx] / 255;
            nextLevels.push(Math.max(0.14, Math.min(1, 0.14 + raw * 0.9)));
          }
          setLevels(nextLevels);
          rafRef.current = requestAnimationFrame(updateMeter);
        };
        rafRef.current = requestAnimationFrame(updateMeter);
      }

      const preferredMime = getSupportedMimeType();
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = async () => {
        const finalMime = recorder.mimeType || preferredMime || 'audio/webm';
        const chunks = [...chunksRef.current];
        cleanupMedia();

        if (cancelledRef.current) return;

        const blob = new Blob(chunks, { type: finalMime });
        if (blob.size < 1000) {
          onError('Registrazione troppo breve o silenziosa. Riprova ad ascoltare.');
          return;
        }

        try {
          const base64 = await blobToBase64(blob);
          onAudioCaptured(base64, finalMime);
        } catch {
          onError('Impossibile elaborare l’audio registrato. Riprova.');
        }
      };

      recorder.start(250);

      const startedAt = Date.now();
      timerRef.current = window.setInterval(() => {
        const elapsed = Math.floor((Date.now() - startedAt) / 1000);
        setElapsedSec(elapsed);
        const remaining = Math.max(0, RECORD_DURATION_SEC - elapsed);
        setSecondsLeft(remaining);
        if (elapsed >= RECORD_DURATION_SEC) {
          stopAndSubmit();
        }
      }, 200);
    } catch (err: unknown) {
      cleanupMedia();
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        onError(
          'Permesso microfono negato. Consenti l’accesso nelle impostazioni del browser oppure cerca il brano manualmente.',
        );
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        onError(
          'Nessun microfono rilevato su questo dispositivo. Puoi cercare qualsiasi brano per titolo o artista.',
        );
      } else {
        onError(
          'Impossibile avviare il microfono. Verifica le autorizzazioni o usa la ricerca testuale.',
        );
      }
    }
  };

  return (
    <section className="mx-auto max-w-5xl px-4 sm:px-6 py-6 sm:py-10">
      <div className="flex flex-col items-center text-center">
        <p className="text-xs font-medium tracking-wide text-stone-500 dark:text-zinc-400">
          Riconoscimento musicale istantaneo
        </p>

        <h1 className="mt-2.5 max-w-2xl font-display text-3xl sm:text-5xl font-semibold tracking-tight text-stone-950 dark:text-zinc-50 text-balance leading-[1.1]">
          Ascolta il brano intorno a te e leggi il testo a tempo
        </h1>

        <p className="mt-3 max-w-xl text-sm sm:text-base text-stone-600 dark:text-zinc-400 leading-relaxed">
          Tocca Ascolta per catturare un campione di 6 secondi dal microfono. Identifichiamo
          titolo, artista e copertina recuperando il testo sincronizzato.
        </p>

        {/* Primary Focal Anchor: Acoustic Capture Instrument */}
        <div className="relative mt-8 sm:mt-10 flex items-center justify-center">
          {phase === 'listening' && (
            <>
              <span
                aria-hidden="true"
                className="animate-ripple-ring absolute h-40 w-40 rounded-full border border-[#E03E2D]/40 dark:border-[#F05242]/45 pointer-events-none"
              />
              <span
                aria-hidden="true"
                className="animate-ripple-ring-delayed absolute h-40 w-40 rounded-full border border-[#E03E2D]/25 dark:border-[#F05242]/30 pointer-events-none"
              />
            </>
          )}

          {phase === 'idle' ? (
            <button
              type="button"
              onClick={handleListenClick}
              aria-label="Ascolta brano dal microfono"
              className="group relative flex h-36 w-36 sm:h-40 sm:w-40 flex-col items-center justify-center gap-2 rounded-full bg-[#E03E2D] dark:bg-[#F05242] text-white shadow-lg shadow-[#E03E2D]/25 hover:bg-[#c83424] dark:hover:bg-[#e04535] active:scale-[0.97] transition-all duration-150 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#E03E2D]/35 cursor-pointer"
            >
              <Mic className="h-9 w-9 transition-transform duration-150 group-hover:scale-105" />
              <span className="font-display text-base font-semibold tracking-tight whitespace-nowrap">
                Ascolta
              </span>
            </button>
          ) : phase === 'listening' ? (
            <div className="relative flex h-36 w-36 sm:h-40 sm:w-40 flex-col items-center justify-center gap-1 rounded-full bg-stone-950 dark:bg-zinc-100 text-white dark:text-zinc-950 shadow-xl">
              <span className="font-mono text-3xl font-medium tabular-nums">
                0{secondsLeft}s
              </span>
              <span className="text-xs font-medium text-stone-300 dark:text-zinc-600 whitespace-nowrap">
                In ascolto…
              </span>
            </div>
          ) : (
            <div className="relative flex h-36 w-36 sm:h-40 sm:w-40 flex-col items-center justify-center gap-2 rounded-full bg-stone-900 dark:bg-zinc-800 text-white border border-stone-700 dark:border-zinc-700 shadow-lg">
              <Volume2 className="h-8 w-8 text-[#F05242] animate-pulse" />
              <span className="text-xs font-medium text-stone-200 whitespace-nowrap">
                Identifico…
              </span>
            </div>
          )}
        </div>

        {/* Real-time Audio Waveform Meter */}
        <div
          className="mt-7 flex h-12 items-center justify-center gap-1 sm:gap-1.5"
          aria-hidden="true"
        >
          {levels.map((level, index) => (
            <div
              key={index}
              className={`w-1 sm:w-1.5 rounded-full origin-center transition-transform duration-75 ${
                phase === 'listening'
                  ? 'bg-[#E03E2D] dark:bg-[#F05242]'
                  : phase === 'analyzing'
                    ? 'bg-stone-400 dark:bg-zinc-500'
                    : 'bg-stone-300 dark:bg-zinc-700'
              }`}
              style={{
                height: '44px',
                transform: `scaleY(${phase === 'analyzing' ? 0.35 + ((index % 3) * 0.2) : level})`,
              }}
            />
          ))}
        </div>

        {/* Active Listening Controls */}
        {phase === 'listening' && (
          <div className="mt-4 flex items-center gap-3">
            {elapsedSec >= 2 && (
              <button
                type="button"
                onClick={stopAndSubmit}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-stone-900 dark:bg-zinc-100 px-4 py-2 text-sm font-medium text-white dark:text-zinc-900 hover:bg-stone-800 dark:hover:bg-zinc-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                Analizza ora
              </button>
            )}
            <button
              type="button"
              onClick={handleCancel}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-4 py-2 text-sm font-medium text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <X className="h-4 w-4" />
              Annulla
            </button>
          </div>
        )}

        {phase === 'analyzing' && (
          <p className="mt-3 text-sm text-stone-600 dark:text-zinc-400">
            Analisi impronta sonora e recupero del testo sincronizzato in corso…
          </p>
        )}

        {/* Error / No Match Feedback with Immediate Fallback */}
        {errorMessage && phase === 'idle' && (
          <div
            role="alert"
            className="mt-6 w-full max-w-lg rounded-2xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 text-left"
          >
            <p className="text-sm font-medium text-stone-900 dark:text-zinc-100">
              {errorMessage}
            </p>
            {heardLyricsHint && (
              <p className="mt-2 text-xs text-stone-600 dark:text-zinc-400">
                Frase rilevata: “{heardLyricsHint}”
              </p>
            )}
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleListenClick}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#E03E2D] dark:bg-[#F05242] px-4 py-2 text-sm font-medium text-white hover:bg-[#c83424] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Mic className="h-4 w-4" />
                Riprova ascolto
              </button>
              <button
                type="button"
                onClick={() => onSwitchToSearch(heardLyricsHint ?? '')}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-stone-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-800/70 px-4 py-2 text-sm font-medium text-stone-800 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Search className="h-4 w-4" />
                Cerca per titolo o testo
              </button>
            </div>
          </div>
        )}

        {/* Privacy Note */}
        <p className="mt-6 text-xs text-stone-500 dark:text-zinc-500 max-w-md">
          Privacy audio: la registrazione viene elaborata in memoria solo per identificare il
          brano e non viene mai salvata sul server.
        </p>

        {/* Direct Manual Fallback & Quick Searches */}
        <div className="mt-10 w-full max-w-xl border-t border-stone-200/80 dark:border-zinc-800/80 pt-7">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
            <span className="text-xs font-medium text-stone-500 dark:text-zinc-400">
              Oppure cerca manualmente un brano con testo sincronizzato
            </span>
            <button
              type="button"
              onClick={() => onSwitchToSearch()}
              className="inline-flex min-h-[40px] items-center gap-1.5 text-sm font-medium text-[#E03E2D] dark:text-[#F05242] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Search className="h-4 w-4" />
              Apri ricerca
            </button>
          </div>

          <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-left">
            {SAMPLE_PROMPTS.map((sample) => (
              <button
                key={sample.query}
                type="button"
                onClick={() => onSwitchToSearch(sample.query)}
                className="flex min-h-[44px] items-center justify-between rounded-xl border border-stone-200/90 dark:border-zinc-800 bg-white dark:bg-zinc-900/90 px-3.5 py-2.5 text-xs font-medium text-stone-700 dark:text-zinc-300 hover:border-stone-300 dark:hover:border-zinc-700 hover:bg-stone-50 dark:hover:bg-zinc-800/70 transition-colors cursor-pointer"
              >
                <span className="truncate">{sample.label}</span>
                <Search className="h-3.5 w-3.5 text-stone-400 dark:text-zinc-500 shrink-0 ml-2" />
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
};
