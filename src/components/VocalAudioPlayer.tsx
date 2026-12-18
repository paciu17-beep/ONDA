import { FileAudio, Mic, MicOff, Pause, Play, RotateCcw, X } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { useVocalAudioEngine } from '../hooks/useVocalAudioEngine.ts';

interface VocalAudioPlayerProps {
  previewUrl: string | null;
  hasSyncedLyrics: boolean;
  linkToLyrics: boolean;
  onToggleLinkToLyrics: (linked: boolean) => void;
  onPlayerSync: (isPlaying: boolean, positionSec: number) => void;
  seekRequest: { seq: number; timeSec: number } | null;
}

function formatClock(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

export const VocalAudioPlayer: React.FC<VocalAudioPlayerProps> = ({
  previewUrl,
  hasSyncedLyrics,
  linkToLyrics,
  onToggleLinkToLyrics,
  onPlayerSync,
  seekRequest,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [localFileUrl, setLocalFileUrl] = useState<string | null>(null);
  const [localFileName, setLocalFileName] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [vocalVolume, setVocalVolume] = useState(1); // 1.0 = originale 100%, 0.0 = voce ridotta 0%
  const [audioError, setAudioError] = useState<string | null>(null);

  const { ensureAudioGraph } = useVocalAudioEngine(audioRef, vocalVolume);

  const activeSrc = localFileUrl
    ? localFileUrl
    : previewUrl
      ? `/api/audio-proxy?url=${encodeURIComponent(previewUrl)}`
      : null;

  // Revoke object URL on unmount or file change
  useEffect(() => {
    return () => {
      if (localFileUrl) {
        URL.revokeObjectURL(localFileUrl);
      }
    };
  }, [localFileUrl]);

  // Reset player state when track preview changes
  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setAudioError(null);
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
  }, [previewUrl]);

  // Sync seek triggered from clicking a verse or clicking Restart in the console
  useEffect(() => {
    if (!seekRequest || !audioRef.current || !activeSrc || !linkToLyrics) return;
    const el = audioRef.current;
    if (Math.abs(el.currentTime - seekRequest.timeSec) > 0.6) {
      el.currentTime = Math.max(0, seekRequest.timeSec);
      setCurrentTime(el.currentTime);
    }
  }, [seekRequest, activeSrc, linkToLyrics]);

  const handleSelectLocalFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (localFileUrl) URL.revokeObjectURL(localFileUrl);
    const url = URL.createObjectURL(file);
    setLocalFileUrl(url);
    setLocalFileName(file.name);
    setCurrentTime(0);
    setDuration(0);
    setIsPlaying(false);
    setAudioError(null);
    if (hasSyncedLyrics) {
      onToggleLinkToLyrics(true);
    }
  };

  const handleClearLocalFile = () => {
    if (audioRef.current) {
      audioRef.current.pause();
    }
    if (localFileUrl) URL.revokeObjectURL(localFileUrl);
    setLocalFileUrl(null);
    setLocalFileName(null);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    if (linkToLyrics) {
      onPlayerSync(false, 0);
    }
  };

  const togglePlay = async () => {
    const el = audioRef.current;
    if (!el || !activeSrc) return;
    setAudioError(null);

    if (isPlaying) {
      el.pause();
      setIsPlaying(false);
      if (linkToLyrics) {
        onPlayerSync(false, el.currentTime);
      }
      return;
    }

    await ensureAudioGraph();
    try {
      await el.play();
      setIsPlaying(true);
      if (linkToLyrics) {
        onPlayerSync(true, el.currentTime);
      }
    } catch {
      setIsPlaying(false);
      setAudioError('Impossibile riprodurre questo file audio.');
    }
  };

  const handleRestartAudio = async () => {
    const el = audioRef.current;
    if (!el || !activeSrc) return;
    await ensureAudioGraph();
    el.currentTime = 0;
    setCurrentTime(0);
    try {
      await el.play();
      setIsPlaying(true);
      if (linkToLyrics) {
        onPlayerSync(true, 0);
      }
    } catch {
      setIsPlaying(false);
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextSec = Number(e.target.value);
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = nextSec;
    setCurrentTime(nextSec);
    if (linkToLyrics) {
      onPlayerSync(isPlaying, nextSec);
    }
  };

  const vocalPct = Math.round(vocalVolume * 100);

  return (
    <div className="mt-4 border-t border-stone-200/80 dark:border-zinc-800 pt-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-stone-800 dark:text-zinc-200">
          Player audio &amp; Voce
        </span>

        <input
          ref={fileInputRef}
          type="file"
          accept="audio/*"
          onChange={handleSelectLocalFile}
          className="hidden"
        />

        {localFileUrl ? (
          <button
            type="button"
            onClick={handleClearLocalFile}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-stone-500 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-100 cursor-pointer"
          >
            <X className="h-3 w-3" />
            Rimuovi file
          </button>
        ) : (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#E03E2D] dark:text-[#F05242] hover:underline cursor-pointer"
          >
            <FileAudio className="h-3.5 w-3.5" />
            Carica MP3/WAV completo
          </button>
        )}
      </div>

      {activeSrc && (
        <audio
          ref={audioRef}
          src={activeSrc}
          preload="metadata"
          onLoadedMetadata={(e) => {
            const dur = e.currentTarget.duration;
            if (Number.isFinite(dur)) setDuration(dur);
          }}
          onTimeUpdate={(e) => {
            setCurrentTime(e.currentTarget.currentTime);
          }}
          onPlay={() => {
            setIsPlaying(true);
            if (linkToLyrics && audioRef.current) {
              onPlayerSync(true, audioRef.current.currentTime);
            }
          }}
          onPause={() => {
            setIsPlaying(false);
            if (linkToLyrics && audioRef.current) {
              onPlayerSync(false, audioRef.current.currentTime);
            }
          }}
          onEnded={() => {
            setIsPlaying(false);
            setCurrentTime(0);
            if (linkToLyrics) {
              onPlayerSync(false, 0);
            }
          }}
          onError={() => {
            setIsPlaying(false);
            setAudioError('Audio non disponibile per la riproduzione locale.');
          }}
        />
      )}

      {activeSrc ? (
        <div className="mt-2.5 space-y-3">
          {localFileName && (
            <p className="text-[11px] font-medium text-stone-600 dark:text-zinc-300 truncate">
              File: {localFileName}
            </p>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={togglePlay}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-stone-950 dark:bg-zinc-100 px-3.5 py-1.5 text-xs font-medium text-white dark:text-zinc-950 hover:bg-stone-800 dark:hover:bg-zinc-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isPlaying ? (
                <>
                  <Pause className="h-3.5 w-3.5 fill-current" />
                  <span>Pausa</span>
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5 fill-current" />
                  <span>{localFileUrl ? 'Play brano' : 'Anteprima 30s'}</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleRestartAudio}
              aria-label="Riavvia audio dall'inizio"
              title="Riavvia audio da 00:00"
              className="inline-flex h-[38px] w-[38px] items-center justify-center rounded-xl border border-stone-200 dark:border-zinc-800 text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 shrink-0 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>

            <div className="flex-1 flex items-center gap-2 min-w-0">
              <input
                type="range"
                min={0}
                max={duration > 0 ? duration : 30}
                step={0.1}
                value={Math.min(currentTime, duration > 0 ? duration : 30)}
                onChange={handleSeek}
                aria-label="Avanzamento audio"
                className="w-full accent-[#E03E2D] cursor-pointer"
              />
              <span className="font-mono text-[11px] tabular-nums text-stone-500 dark:text-zinc-400 shrink-0">
                {formatClock(currentTime)}
              </span>
            </div>
          </div>

          {/* 1:1 Lyric Link Switch */}
          {hasSyncedLyrics && (
            <label className="flex items-center justify-between gap-2 text-xs text-stone-700 dark:text-zinc-300 cursor-pointer select-none">
              <span>Avvia/ferma il testo col player</span>
              <input
                type="checkbox"
                checked={linkToLyrics}
                onChange={(e) => onToggleLinkToLyrics(e.target.checked)}
                className="h-4 w-4 accent-[#E03E2D] rounded cursor-pointer"
              />
            </label>
          )}

          {/* Real-Time Vocal Attenuator Slider */}
          <div className="rounded-xl border border-stone-200/80 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/40 px-3 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-stone-800 dark:text-zinc-200">
                {vocalPct <= 15 ? (
                  <MicOff className="h-3.5 w-3.5 text-[#E03E2D] dark:text-[#F05242]" />
                ) : (
                  <Mic className="h-3.5 w-3.5 text-stone-600 dark:text-zinc-400" />
                )}
                Volume voce cantante
              </span>
              <span className="font-mono text-xs font-semibold tabular-nums text-stone-900 dark:text-zinc-100">
                {vocalPct}%
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={vocalPct}
              onChange={(e) => setVocalVolume(Number(e.target.value) / 100)}
              aria-label="Volume voce cantante"
              className="mt-2 w-full accent-[#E03E2D] cursor-pointer"
            />
            <p className="mt-1 text-[10px] leading-snug text-stone-500 dark:text-zinc-400">
              0% attenua la voce centrale per cantare sulla base (attivo su file caricati o anteprima
              30s; Spotify esterno non consente di separare la voce).
            </p>
          </div>
        </div>
      ) : (
        <p className="mt-2 text-[11px] text-stone-500 dark:text-zinc-400 leading-relaxed">
          Carica un file audio del brano (MP3/WAV) per avere Play/Pausa/Riavvio collegati al testo
          e regolare il volume della voce cantante.
        </p>
      )}

      {audioError && (
        <p role="alert" className="mt-2 text-[11px] text-red-700 dark:text-red-400">
          {audioError}
        </p>
      )}
    </div>
  );
};
