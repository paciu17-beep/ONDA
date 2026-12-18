import {
  ArrowLeft,
  Check,
  Copy,
  Maximize2,
  Mic,
  Minimize2,
  Minus,
  Moon,
  Pause,
  Play,
  Plus,
  Radio,
  RotateCcw,
  Search,
  Share2,
  Sun,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ThemeMode } from '../hooks/useTheme.ts';
import type { RecognizedTrack } from '../types/music.ts';
import { ArtworkCover } from './ArtworkCover.tsx';
import { SpotifySyncCard } from './SpotifySyncCard.tsx';
import { VocalAudioPlayer } from './VocalAudioPlayer.tsx';

interface LyricsWorkspaceProps {
  track: RecognizedTrack;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onBackToListen: () => void;
  onSearchFallback: (prefill: string) => void;
}

type FontScale = 'sm' | 'md' | 'lg';

const AUTO_SYNC_SECONDS = 4;

function formatClock(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

function getSupportedAudioMime(): string {
  if (typeof MediaRecorder === 'undefined') return 'audio/webm';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const type of candidates) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return '';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('Errore lettura audio'));
        return;
      }
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Errore lettura audio'));
    reader.readAsDataURL(blob);
  });
}

export const LyricsWorkspace: React.FC<LyricsWorkspaceProps> = ({
  track,
  theme,
  onToggleTheme,
  onBackToListen,
  onSearchFallback,
}) => {
  const hasSynced = track.lyrics.syncedLines.length > 0;
  const hasPlain = Boolean(track.lyrics.plainLyrics && track.lyrics.plainLyrics.trim().length > 0);

  const [viewMode, setViewMode] = useState<'synced' | 'plain'>(hasSynced ? 'synced' : 'plain');
  const [fontScale, setFontScale] = useState<FontScale>('md');
  const [copied, setCopied] = useState(false);
  const [sharedFeedback, setSharedFeedback] = useState(false);

  // High-precision drift-free karaoke clock
  const initialPos =
    track.approximatePositionSec && track.approximatePositionSec > 0
      ? track.approximatePositionSec
      : 0;
  const [isSyncRunning, setIsSyncRunning] = useState(
    hasSynced &&
      track.recognitionSource !== 'search' &&
      typeof track.approximatePositionSec === 'number' &&
      track.approximatePositionSec >= 0,
  );
  const [syncTimeSec, setSyncTimeSec] = useState<number>(initialPos);
  const [manualOffsetSec, setManualOffsetSec] = useState<number>(0);
  const [autoScroll, setAutoScroll] = useState(true);

  const clockBaseSongSecRef = useRef<number>(initialPos);
  const clockBasePerfMsRef = useRef<number>(
    typeof performance !== 'undefined' ? performance.now() : Date.now(),
  );

  // Automatic microphone synchronization state
  const [autoSyncPhase, setAutoSyncPhase] = useState<'idle' | 'listening' | 'aligning'>('idle');
  const [autoSyncCountdown, setAutoSyncCountdown] = useState(AUTO_SYNC_SECONDS);
  const [autoSyncFeedback, setAutoSyncFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const syncStreamRef = useRef<MediaStream | null>(null);
  const syncRecorderRef = useRef<MediaRecorder | null>(null);
  const syncTimerRef = useRef<number | null>(null);
  const syncCancelledRef = useRef(false);

  // Built-in player + Spotify sync coordination
  const [spotifySyncEnabled, setSpotifySyncEnabled] = useState(false);
  const [linkLocalPlayerToLyrics, setLinkLocalPlayerToLyrics] = useState(false);
  const [audioSeekRequest, setAudioSeekRequest] = useState<{
    seq: number;
    timeSec: number;
  } | null>(null);

  const [isFullscreen, setIsFullscreen] = useState(false);

  const lyricsPaneRef = useRef<HTMLDivElement | null>(null);
  const enteredNativeFullscreenRef = useRef(false);
  const lyricsScrollContainerRef = useRef<HTMLDivElement | null>(null);
  const activeLineRef = useRef<HTMLButtonElement | null>(null);

  const enterFullscreen = useCallback(() => {
    setIsFullscreen(true);
    const el = lyricsPaneRef.current;
    if (el && typeof el.requestFullscreen === 'function') {
      el.requestFullscreen()
        .then(() => {
          enteredNativeFullscreenRef.current = true;
        })
        .catch(() => {
          // Fallback to fixed viewport fullscreen smoothly inside iframes / iOS
        });
    }
  }, []);

  const exitFullscreen = useCallback(() => {
    setIsFullscreen(false);
    enteredNativeFullscreenRef.current = false;
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      document.exitFullscreen().catch(() => {
        // Ignore
      });
    }
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (isFullscreen) {
      exitFullscreen();
    } else {
      enterFullscreen();
    }
  }, [enterFullscreen, exitFullscreen, isFullscreen]);

  const setClockPosition = useCallback((nextSec: number) => {
    const clamped = Math.max(0, nextSec);
    clockBaseSongSecRef.current = clamped;
    clockBasePerfMsRef.current =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    setSyncTimeSec(clamped);
  }, []);

  const nudgeTime = useCallback(
    (deltaSec: number) => {
      const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const current = isSyncRunning
        ? clockBaseSongSecRef.current + (nowMs - clockBasePerfMsRef.current) / 1000
        : clockBaseSongSecRef.current;
      setClockPosition(Math.max(0, current + deltaSec));
      setManualOffsetSec((prev) => Math.round((prev + deltaSec) * 10) / 10);
    },
    [isSyncRunning, setClockPosition],
  );

  const cleanupAutoSync = useCallback(() => {
    if (syncTimerRef.current !== null) {
      window.clearInterval(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    if (syncRecorderRef.current && syncRecorderRef.current.state !== 'inactive') {
      try {
        syncRecorderRef.current.stop();
      } catch {
        // Ignore
      }
    }
    syncRecorderRef.current = null;
    if (syncStreamRef.current) {
      syncStreamRef.current.getTracks().forEach((t) => t.stop());
      syncStreamRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      syncCancelledRef.current = true;
      cleanupAutoSync();
      if (typeof document !== 'undefined' && document.fullscreenElement) {
        document.exitFullscreen().catch(() => {
          // Ignore
        });
      }
    };
  }, [cleanupAutoSync]);

  // Reset state when switching to a different track
  useEffect(() => {
    syncCancelledRef.current = true;
    cleanupAutoSync();
    setAutoSyncPhase('idle');
    setAutoSyncCountdown(AUTO_SYNC_SECONDS);
    setAutoSyncFeedback(null);
    setManualOffsetSec(0);

    const nextHasSynced = track.lyrics.syncedLines.length > 0;
    const startSec =
      track.approximatePositionSec && track.approximatePositionSec > 0
        ? track.approximatePositionSec
        : 0;

    setViewMode(nextHasSynced ? 'synced' : 'plain');
    setClockPosition(startSec);
    setIsSyncRunning(
      nextHasSynced &&
        track.recognitionSource !== 'search' &&
        typeof track.approximatePositionSec === 'number' &&
        track.approximatePositionSec >= 0,
    );
    setLinkLocalPlayerToLyrics(false);
    setAudioSeekRequest(null);
  }, [track, cleanupAutoSync, setClockPosition]);

  // High-precision drift-free clock loop
  useEffect(() => {
    if (!isSyncRunning || !hasSynced) return;
    clockBaseSongSecRef.current = syncTimeSec;
    clockBasePerfMsRef.current =
      typeof performance !== 'undefined' ? performance.now() : Date.now();

    const interval = window.setInterval(() => {
      const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const elapsedSec = (nowMs - clockBasePerfMsRef.current) / 1000;
      const computed = clockBaseSongSecRef.current + elapsedSec;
      if (track.durationSec && computed > track.durationSec + 5) {
        setIsSyncRunning(false);
        return;
      }
      setSyncTimeSec(computed);
    }, 100);

    return () => window.clearInterval(interval);
    // Intentionally re-anchor only when play/pause or track duration changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSyncRunning, hasSynced, track.durationSec]);

  // Sync native browser fullscreen exit (e.g. Esc) & lock body scroll in fullscreen
  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement && enteredNativeFullscreenRef.current) {
        enteredNativeFullscreenRef.current = false;
        setIsFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    if (!isFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isFullscreen]);

  // Keyboard shortcuts for effortless side-by-side & fullscreen tuning
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      if (e.code === 'Escape' && isFullscreen) {
        e.preventDefault();
        exitFullscreen();
        return;
      }

      if (e.code === 'KeyF' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        toggleFullscreen();
        return;
      }

      if (viewMode !== 'synced' || !hasSynced) return;

      if (e.code === 'Space') {
        e.preventDefault();
        setIsSyncRunning((v) => !v);
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        nudgeTime(-0.5);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        nudgeTime(0.5);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewMode, hasSynced, nudgeTime, isFullscreen, exitFullscreen, toggleFullscreen]);

  const activeLineIndex = useMemo(() => {
    if (!hasSynced) return -1;
    const lines = track.lyrics.syncedLines;
    let current = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].timeSec <= syncTimeSec + 0.15) {
        current = i;
      } else {
        break;
      }
    }
    return current;
  }, [hasSynced, track.lyrics.syncedLines, syncTimeSec]);

  // Scroll inside the dedicated lyrics pane only — never moves the outer page!
  useEffect(() => {
    const container = lyricsScrollContainerRef.current;
    const activeEl = activeLineRef.current;
    if (viewMode === 'synced' && autoScroll && isSyncRunning && container && activeEl) {
      const containerRect = container.getBoundingClientRect();
      const activeRect = activeEl.getBoundingClientRect();
      const offsetWithinContainer =
        activeRect.top - containerRect.top + container.scrollTop;
      const targetScrollTop =
        offsetWithinContainer - container.clientHeight / 2 + activeEl.clientHeight / 2;

      container.scrollTo({
        top: Math.max(0, targetScrollTop),
        behavior: 'smooth',
      });
    }
  }, [activeLineIndex, viewMode, autoScroll, isSyncRunning]);

  const handleSpotifyPlaybackUpdate = useCallback(
    (playing: boolean, spotifySec: number) => {
      setClockPosition(Math.max(0, spotifySec + manualOffsetSec));
      setIsSyncRunning(playing);
    },
    [manualOffsetSec, setClockPosition],
  );

  const handleLocalPlayerSync = useCallback(
    (playing: boolean, playerSec: number) => {
      setClockPosition(Math.max(0, playerSec + manualOffsetSec));
      setIsSyncRunning(playing);
    },
    [manualOffsetSec, setClockPosition],
  );

  const handleToggleSpotifySync = useCallback((enabled: boolean) => {
    setSpotifySyncEnabled(enabled);
    if (enabled) setLinkLocalPlayerToLyrics(false);
  }, []);

  const handleToggleLocalLink = useCallback((linked: boolean) => {
    setLinkLocalPlayerToLyrics(linked);
    if (linked) setSpotifySyncEnabled(false);
  }, []);

  const fullCopyText = useMemo(() => {
    const header = `${track.title} — ${track.artist}\n\n`;
    if (track.lyrics.plainLyrics) return header + track.lyrics.plainLyrics;
    if (hasSynced) {
      return header + track.lyrics.syncedLines.map((l) => l.text).join('\n');
    }
    return `${track.title} — ${track.artist}`;
  }, [track, hasSynced]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(fullCopyText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleShare = async () => {
    const shareText = `Sto ascoltando "${track.title}" di ${track.artist} su Onda.`;
    if (navigator.share) {
      try {
        await navigator.share({
          title: `${track.title} — ${track.artist}`,
          text: shareText,
          url: window.location.href,
        });
        return;
      } catch {
        // User cancelled or share unsupported
      }
    }
    try {
      await navigator.clipboard.writeText(`${shareText}\n\n${fullCopyText}`);
      setSharedFeedback(true);
      window.setTimeout(() => setSharedFeedback(false), 2200);
    } catch {
      // Ignore
    }
  };

  const handleCancelAutoSync = () => {
    syncCancelledRef.current = true;
    cleanupAutoSync();
    setAutoSyncPhase('idle');
    setAutoSyncCountdown(AUTO_SYNC_SECONDS);
  };

  const handleAutoSync = async () => {
    if (!hasSynced) return;
    if (autoSyncPhase === 'listening') {
      handleCancelAutoSync();
      return;
    }
    if (autoSyncPhase === 'aligning') return;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setAutoSyncFeedback({
        type: 'error',
        message: 'Microfono non supportato da questo browser.',
      });
      return;
    }

    syncCancelledRef.current = false;
    setAutoSyncFeedback(null);
    setAutoSyncCountdown(AUTO_SYNC_SECONDS);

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

      if (syncCancelledRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      syncStreamRef.current = stream;
      setAutoSyncPhase('listening');

      const preferredMime = getSupportedAudioMime();
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
      syncRecorderRef.current = recorder;

      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };

      recorder.onstop = async () => {
        const finalMime = recorder.mimeType || preferredMime || 'audio/webm';
        const captureEndMs = Date.now();
        cleanupAutoSync();

        if (syncCancelledRef.current) return;

        const blob = new Blob(chunks, { type: finalMime });
        if (blob.size < 800) {
          setAutoSyncPhase('idle');
          setAutoSyncFeedback({
            type: 'error',
            message: 'Audio troppo breve o silenzioso. Riprova avvicinando il microfono.',
          });
          return;
        }

        setAutoSyncPhase('aligning');
        try {
          const audioBase64 = await blobToBase64(blob);
          const res = await fetch('/api/sync-position', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              audioBase64,
              mimeType: finalMime,
              title: track.title,
              artist: track.artist,
              syncedLines: track.lyrics.syncedLines,
            }),
          });

          const data = (await res.json()) as {
            matched?: boolean;
            positionSec?: number;
            reason?: string;
            error?: string;
          };

          if (!res.ok) {
            throw new Error(data.error || 'Sincronizzazione non riuscita.');
          }

          if (data.matched && typeof data.positionSec === 'number') {
            const networkElapsedSec = (Date.now() - captureEndMs) / 1000;
            const compensated = Math.max(0, data.positionSec + networkElapsedSec);
            setViewMode('synced');
            setAutoScroll(true);
            setManualOffsetSec(0);
            setClockPosition(compensated);
            setIsSyncRunning(true);
            setAutoSyncFeedback({
              type: 'success',
              message: `Sincronizzato a ${formatClock(compensated)}`,
            });
          } else {
            setAutoSyncFeedback({
              type: 'error',
              message:
                data.reason ||
                'Punto del brano non rilevato. Riprova o tocca un verso manualmente.',
            });
          }
        } catch (err: unknown) {
          setAutoSyncFeedback({
            type: 'error',
            message:
              err instanceof Error
                ? err.message
                : 'Errore durante la sincronizzazione automatica.',
          });
        } finally {
          setAutoSyncPhase('idle');
          setAutoSyncCountdown(AUTO_SYNC_SECONDS);
        }
      };

      recorder.start(250);

      const startedAt = Date.now();
      syncTimerRef.current = window.setInterval(() => {
        const elapsed = Math.floor((Date.now() - startedAt) / 1000);
        const remaining = Math.max(0, AUTO_SYNC_SECONDS - elapsed);
        setAutoSyncCountdown(remaining);
        if (elapsed >= AUTO_SYNC_SECONDS && syncRecorderRef.current?.state === 'recording') {
          syncRecorderRef.current.stop();
        }
      }, 200);
    } catch (err: unknown) {
      cleanupAutoSync();
      setAutoSyncPhase('idle');
      const name = err instanceof DOMException ? err.name : '';
      setAutoSyncFeedback({
        type: 'error',
        message:
          name === 'NotAllowedError' || name === 'PermissionDeniedError'
            ? 'Permesso microfono negato. Consenti il microfono nel browser per usare la sincronizzazione automatica.'
            : 'Impossibile accedere al microfono per la sincronizzazione automatica.',
      });
    }
  };

  const textSizeClass =
    fontScale === 'sm'
      ? 'text-[15px] leading-[1.75]'
      : fontScale === 'lg'
        ? 'text-[21px] sm:text-[23px] leading-[1.75]'
        : 'text-[17px] sm:text-[19px] leading-[1.8]';

  const syncedSizeClass =
    fontScale === 'sm'
      ? 'text-base sm:text-lg'
      : fontScale === 'lg'
        ? 'text-xl sm:text-2xl'
        : 'text-lg sm:text-xl';

  return (
    <section className="mx-auto max-w-6xl px-4 sm:px-6 py-4 sm:py-6">
      {/* Sub-header Navigation */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBackToListen}
          className="inline-flex min-h-[40px] items-center gap-2 text-sm font-medium text-stone-600 dark:text-zinc-400 hover:text-stone-950 dark:hover:text-zinc-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" />
          Torna ad Ascolta
        </button>

        <div className="text-xs text-stone-500 dark:text-zinc-400">
          {track.recognitionSource === 'audd' && 'Identificato tramite audio fingerprinting'}
          {track.recognitionSource === 'gemini' && 'Identificato da ascolto microfono'}
          {track.recognitionSource === 'search' && 'Brano selezionato da ricerca'}
        </div>
      </div>

      {/* Equal-Height Side-by-Side Workspace (Desktop 5/7 split) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 lg:items-stretch lg:h-[calc(100dvh-11.5rem)] lg:min-h-[560px] lg:max-h-[820px]">
        {/* Left Panel: Track Dossier & Sync Console */}
        <aside className="lg:col-span-5 flex flex-col justify-between rounded-2xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 sm:p-5 lg:h-full lg:overflow-y-auto">
          <div>
            {/* Compact Track Header */}
            <div className="flex flex-row items-center gap-4">
              <div className="w-20 sm:w-22 shrink-0">
                <ArtworkCover
                  src={track.artworkUrl}
                  alt={`Copertina di ${track.title}`}
                  sizeClass="w-full aspect-square"
                  roundedClass="rounded-xl"
                  iconSize={32}
                />
              </div>

              <div className="min-w-0 flex-1">
                <h1 className="font-display text-lg sm:text-xl font-semibold tracking-tight text-stone-950 dark:text-zinc-50 text-balance leading-snug">
                  {track.title}
                </h1>
                <p className="mt-0.5 text-sm font-medium text-stone-700 dark:text-zinc-300 truncate">
                  {track.artist}
                </p>

                <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-stone-500 dark:text-zinc-400">
                  {track.album && <span className="truncate max-w-[200px]">{track.album}</span>}
                  {track.album && (track.releaseYear || track.durationSec) && (
                    <span aria-hidden="true">·</span>
                  )}
                  {track.releaseYear && (
                    <span className="font-mono tabular-nums">{track.releaseYear}</span>
                  )}
                  {track.releaseYear && track.durationSec && <span aria-hidden="true">·</span>}
                  {track.durationSec && (
                    <span className="font-mono tabular-nums">{formatClock(track.durationSec)}</span>
                  )}
                  {track.isrc && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">ISRC {track.isrc}</span>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Built-in Player (30s Preview or Full Local Track) + Real-Time Vocal Attenuator */}
            <VocalAudioPlayer
              previewUrl={track.previewUrl}
              hasSyncedLyrics={hasSynced}
              linkToLyrics={linkLocalPlayerToLyrics}
              onToggleLinkToLyrics={handleToggleLocalLink}
              onPlayerSync={handleLocalPlayerSync}
              seekRequest={audioSeekRequest}
            />

            {/* Spotify OAuth Player Sync (Play / Pause / Restart / Seek) */}
            <SpotifySyncCard
              trackTitle={track.title}
              trackArtist={track.artist}
              hasSyncedLyrics={hasSynced}
              currentSongSec={Math.max(0, syncTimeSec - manualOffsetSec)}
              isLyricsRunning={isSyncRunning}
              syncEnabled={spotifySyncEnabled}
              onToggleSyncEnabled={handleToggleSpotifySync}
              onSpotifyPlaybackUpdate={handleSpotifyPlaybackUpdate}
              onLocalRestart={() => {
                setManualOffsetSec(0);
                setClockPosition(0);
                setIsSyncRunning(true);
              }}
            />

            {/* Side-by-Side Sync Console */}
            {hasSynced && (
              <div className="mt-4 border-t border-stone-200/80 dark:border-zinc-800 pt-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-stone-800 dark:text-zinc-200">
                    Console sincronizzazione
                  </span>
                  <div className="flex items-center gap-2">
                    {manualOffsetSec !== 0 && (
                      <span className="font-mono text-[11px] tabular-nums text-stone-500 dark:text-zinc-400">
                        Offset {manualOffsetSec > 0 ? `+${manualOffsetSec}s` : `${manualOffsetSec}s`}
                      </span>
                    )}
                    <span className="font-mono text-sm font-semibold tabular-nums text-stone-950 dark:text-zinc-100">
                      {formatClock(syncTimeSec)}
                    </span>
                  </div>
                </div>

                {/* Automatic Mic Sync Button */}
                <button
                  type="button"
                  onClick={handleAutoSync}
                  disabled={autoSyncPhase === 'aligning'}
                  className={`mt-3 flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    autoSyncPhase === 'listening'
                      ? 'bg-stone-950 dark:bg-zinc-100 text-white dark:text-zinc-950'
                      : autoSyncPhase === 'aligning'
                        ? 'bg-stone-200 dark:bg-zinc-800 text-stone-600 dark:text-zinc-300 cursor-wait'
                        : 'bg-[#E03E2D] dark:bg-[#F05242] text-white hover:bg-[#c83424]'
                  }`}
                >
                  {autoSyncPhase === 'listening' ? (
                    <>
                      <X className="h-4 w-4 shrink-0" />
                      <span>Ascolto 0{autoSyncCountdown}s (Annulla)</span>
                    </>
                  ) : autoSyncPhase === 'aligning' ? (
                    <>
                      <Radio className="h-4 w-4 shrink-0 animate-pulse" />
                      <span>Allineamento in corso…</span>
                    </>
                  ) : (
                    <>
                      <Radio className="h-4 w-4 shrink-0" />
                      <span>Sincronizzazione automatica</span>
                    </>
                  )}
                </button>

                {autoSyncFeedback && (
                  <p
                    role={autoSyncFeedback.type === 'error' ? 'alert' : 'status'}
                    className={`mt-2 text-xs leading-relaxed ${
                      autoSyncFeedback.type === 'success'
                        ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                        : 'text-red-700 dark:text-red-400'
                    }`}
                  >
                    {autoSyncFeedback.message}
                  </p>
                )}

                {/* Play/Pause & Reset */}
                <div className="mt-3 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsSyncRunning((v) => !v)}
                    className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-stone-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-800/70 px-3 py-2 text-xs font-medium text-stone-900 dark:text-zinc-100 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {isSyncRunning ? (
                      <>
                        <Pause className="h-3.5 w-3.5 fill-current" />
                        <span>Pausa</span>
                      </>
                    ) : (
                      <>
                        <Play className="h-3.5 w-3.5 fill-current" />
                        <span>Avvia</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setManualOffsetSec(0);
                      setClockPosition(0);
                      setIsSyncRunning(true);
                      if (linkLocalPlayerToLyrics) {
                        setAudioSeekRequest({ seq: Date.now(), timeSec: 0 });
                      }
                    }}
                    aria-label="Riparti dall'inizio"
                    title="Riparti da 00:00"
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-stone-200 dark:border-zinc-800 px-3 py-2 text-xs font-medium text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>00:00</span>
                  </button>
                </div>

                {/* Precision Fine-Tuning Grid: -2s / -0.5s / +0.5s / +2s */}
                <div className="mt-2.5 grid grid-cols-4 gap-2">
                  <button
                    type="button"
                    onClick={() => nudgeTime(-2)}
                    aria-label="Indietro di 2 secondi"
                    className="min-h-[40px] rounded-xl border border-stone-200 dark:border-zinc-800 text-xs font-mono tabular-nums text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 active:scale-[0.97] transition-all cursor-pointer"
                  >
                    -2s
                  </button>
                  <button
                    type="button"
                    onClick={() => nudgeTime(-0.5)}
                    aria-label="Anticipa di mezzo secondo"
                    className="min-h-[40px] rounded-xl border border-stone-200 dark:border-zinc-800 text-xs font-mono tabular-nums font-semibold text-stone-900 dark:text-zinc-100 hover:bg-stone-100 dark:hover:bg-zinc-800 active:scale-[0.97] transition-all cursor-pointer"
                  >
                    -0.5s
                  </button>
                  <button
                    type="button"
                    onClick={() => nudgeTime(0.5)}
                    aria-label="Posticipa di mezzo secondo"
                    className="min-h-[40px] rounded-xl border border-stone-200 dark:border-zinc-800 text-xs font-mono tabular-nums font-semibold text-stone-900 dark:text-zinc-100 hover:bg-stone-100 dark:hover:bg-zinc-800 active:scale-[0.97] transition-all cursor-pointer"
                  >
                    +0.5s
                  </button>
                  <button
                    type="button"
                    onClick={() => nudgeTime(2)}
                    aria-label="Avanti di 2 secondi"
                    className="min-h-[40px] rounded-xl border border-stone-200 dark:border-zinc-800 text-xs font-mono tabular-nums text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 active:scale-[0.97] transition-all cursor-pointer"
                  >
                    +2s
                  </button>
                </div>

                <p className="mt-2.5 text-[11px] text-stone-500 dark:text-zinc-400 leading-snug">
                  Tocca un verso per saltare a quel punto. Tasti: Spazio (pausa), Frecce ← → (±0.5s).
                </p>
              </div>
            )}
          </div>

          <div className="mt-4 border-t border-stone-200/80 dark:border-zinc-800 pt-3.5 flex items-center justify-between gap-2 shrink-0">
            <button
              type="button"
              onClick={onBackToListen}
              className="inline-flex min-h-[36px] items-center gap-1.5 text-xs font-medium text-stone-600 dark:text-zinc-400 hover:text-stone-950 dark:hover:text-zinc-100 whitespace-nowrap cursor-pointer"
            >
              <Mic className="h-3.5 w-3.5" />
              Ascolta un altro brano
            </button>
            {track.appleMusicUrl && (
              <a
                href={track.appleMusicUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs font-medium text-[#E03E2D] dark:text-[#F05242] hover:underline whitespace-nowrap"
              >
                Scheda brano
              </a>
            )}
          </div>
        </aside>

        {/* Right Panel: Self-Contained Scrollable Lyrics Reader (or Fullscreen Overlay) */}
        <div
          ref={lyricsPaneRef}
          className={
            isFullscreen
              ? 'fixed inset-0 z-50 flex flex-col bg-white dark:bg-zinc-950 h-dvh w-screen overflow-hidden'
              : 'lg:col-span-7 flex flex-col rounded-2xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden lg:h-full'
          }
        >
          {/* Fixed Toolbar inside the Lyrics Pane */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-stone-200/80 dark:border-zinc-800 px-4 sm:px-5 py-3 shrink-0 bg-white dark:bg-zinc-900">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              {isFullscreen && (
                <div className="mr-2 min-w-0 max-w-[200px] sm:max-w-xs">
                  <p className="font-display text-sm font-semibold text-stone-950 dark:text-zinc-50 truncate">
                    {track.title}
                  </p>
                  <p className="text-[11px] text-stone-500 dark:text-zinc-400 truncate">
                    {track.artist}
                  </p>
                </div>
              )}

              {hasSynced && (
                <div className="inline-flex items-center rounded-xl bg-stone-100 dark:bg-zinc-800 p-1">
                  <button
                    type="button"
                    onClick={() => setViewMode('synced')}
                    className={`min-h-[32px] rounded-lg px-2.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      viewMode === 'synced'
                        ? 'bg-white dark:bg-zinc-900 text-stone-950 dark:text-zinc-50 shadow-sm'
                        : 'text-stone-600 dark:text-zinc-400 hover:text-stone-950 dark:hover:text-zinc-100'
                    }`}
                  >
                    Sincronizzato
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('plain')}
                    className={`min-h-[32px] rounded-lg px-2.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      viewMode === 'plain'
                        ? 'bg-white dark:bg-zinc-900 text-stone-950 dark:text-zinc-50 shadow-sm'
                        : 'text-stone-600 dark:text-zinc-400 hover:text-stone-950 dark:hover:text-zinc-100'
                    }`}
                  >
                    Testo completo
                  </button>
                </div>
              )}

              {viewMode === 'synced' && hasSynced && (
                <button
                  type="button"
                  onClick={() => setAutoScroll((v) => !v)}
                  className={`inline-flex min-h-[36px] items-center rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    autoScroll
                      ? 'border-stone-300 dark:border-zinc-700 text-stone-900 dark:text-zinc-100'
                      : 'border-stone-200 dark:border-zinc-800 text-stone-500 dark:text-zinc-500'
                  }`}
                >
                  Auto-scroll: {autoScroll ? 'Attivo' : 'Spento'}
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {/* Font size control */}
              <div
                className="inline-flex items-center rounded-xl border border-stone-200 dark:border-zinc-800 p-0.5"
                role="group"
                aria-label="Dimensione testo"
              >
                <button
                  type="button"
                  onClick={() => setFontScale((prev) => (prev === 'lg' ? 'md' : 'sm'))}
                  disabled={fontScale === 'sm'}
                  aria-label="Riduci testo"
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-stone-600 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 disabled:opacity-35 cursor-pointer"
                >
                  <Minus className="h-3.5 w-3.5" />
                </button>
                <span className="px-1.5 text-xs font-medium text-stone-500 dark:text-zinc-400">
                  A
                </span>
                <button
                  type="button"
                  onClick={() => setFontScale((prev) => (prev === 'sm' ? 'md' : 'lg'))}
                  disabled={fontScale === 'lg'}
                  aria-label="Ingrandisci testo"
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-stone-600 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 disabled:opacity-35 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>

              <button
                type="button"
                onClick={onToggleTheme}
                aria-label={theme === 'dark' ? 'Passa a tema chiaro' : 'Passa a tema scuro'}
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-stone-200 dark:border-zinc-800 text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
              >
                {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>

              {(hasSynced || hasPlain) && (
                <>
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-stone-200 dark:border-zinc-800 px-2.5 sm:px-3 text-xs font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {copied ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span>Copiato</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Copia</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={handleShare}
                    aria-label="Condividi testo"
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-stone-200 dark:border-zinc-800 px-2.5 sm:px-3 text-xs font-medium text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <Share2 className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">
                      {sharedFeedback ? 'Pronto' : 'Condividi'}
                    </span>
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={toggleFullscreen}
                aria-label={isFullscreen ? 'Esci da schermo intero' : 'Schermo intero'}
                title={isFullscreen ? 'Esci da schermo intero (Esc)' : 'Schermo intero (F)'}
                className={`inline-flex h-9 items-center gap-1.5 rounded-xl border px-2.5 sm:px-3 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  isFullscreen
                    ? 'border-[#E03E2D]/40 bg-[#E03E2D]/10 text-[#E03E2D] dark:text-[#F05242] hover:bg-[#E03E2D]/15'
                    : 'border-stone-200 dark:border-zinc-800 text-stone-700 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800'
                }`}
              >
                {isFullscreen ? (
                  <>
                    <Minimize2 className="h-3.5 w-3.5" />
                    <span>Esci</span>
                  </>
                ) : (
                  <>
                    <Maximize2 className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Schermo intero</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Quick-Sync Strip (visible on Mobile/Tablet AND in Desktop Fullscreen) */}
          {viewMode === 'synced' && hasSynced && (
            <div
              className={`${
                isFullscreen ? 'flex' : 'lg:hidden flex'
              } items-center justify-between gap-2 border-b border-stone-200/80 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/40 px-4 sm:px-5 py-2 shrink-0`}
            >
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setIsSyncRunning((v) => !v)}
                  aria-label={isSyncRunning ? 'Pausa scorrimento' : 'Avvia scorrimento'}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-stone-900 dark:text-zinc-100 cursor-pointer"
                >
                  {isSyncRunning ? (
                    <Pause className="h-3.5 w-3.5 fill-current" />
                  ) : (
                    <Play className="h-3.5 w-3.5 fill-current" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setManualOffsetSec(0);
                    setClockPosition(0);
                    setIsSyncRunning(true);
                    if (linkLocalPlayerToLyrics) {
                      setAudioSeekRequest({ seq: Date.now(), timeSec: 0 });
                    }
                  }}
                  aria-label="Riparti da 00:00"
                  title="Riparti da 00:00"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-stone-700 dark:text-zinc-300 cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => nudgeTime(-0.5)}
                  className="inline-flex h-9 items-center justify-center rounded-lg border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-2.5 text-xs font-mono tabular-nums text-stone-800 dark:text-zinc-200 cursor-pointer"
                >
                  -0.5s
                </button>
                <button
                  type="button"
                  onClick={() => nudgeTime(0.5)}
                  className="inline-flex h-9 items-center justify-center rounded-lg border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-2.5 text-xs font-mono tabular-nums text-stone-800 dark:text-zinc-200 cursor-pointer"
                >
                  +0.5s
                </button>
              </div>

              <div className="flex items-center gap-2">
                <span className="font-mono text-xs tabular-nums text-stone-600 dark:text-zinc-400">
                  {formatClock(syncTimeSec)}
                </span>
                <button
                  type="button"
                  onClick={handleAutoSync}
                  disabled={autoSyncPhase === 'aligning'}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#E03E2D] dark:bg-[#F05242] px-3 text-xs font-medium text-white whitespace-nowrap cursor-pointer"
                >
                  <Radio className={`h-3.5 w-3.5 ${autoSyncPhase !== 'idle' ? 'animate-pulse' : ''}`} />
                  <span>
                    {autoSyncPhase === 'listening'
                      ? `${autoSyncCountdown}s`
                      : autoSyncPhase === 'aligning'
                        ? '…'
                        : 'Sincronizza'}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* Independently Scrollable Lyrics Content */}
          <div
            ref={lyricsScrollContainerRef}
            className={
              isFullscreen
                ? 'flex-1 overflow-y-auto px-4 sm:px-10 py-6 sm:py-10'
                : 'flex-1 overflow-y-auto min-h-[300px] max-h-[58dvh] lg:max-h-none px-4 sm:px-7 py-5 sm:py-6'
            }
          >
            <div className={isFullscreen ? 'mx-auto max-w-3xl' : ''}>
            {track.lyrics.instrumental ? (
              <div className="py-12 text-center">
                <p className="font-display text-lg font-medium text-stone-900 dark:text-zinc-100">
                  Brano strumentale
                </p>
                <p className="mt-2 text-sm text-stone-500 dark:text-zinc-400">
                  Questo brano è registrato come strumentale e non contiene testo cantato.
                </p>
              </div>
            ) : viewMode === 'synced' && hasSynced ? (
              <div className="space-y-1">
                {track.lyrics.syncedLines.map((line, index) => {
                  const isActive = index === activeLineIndex;
                  const isPast = activeLineIndex >= 0 && index < activeLineIndex;
                  return (
                    <button
                      key={`${line.timeSec}-${index}`}
                      ref={isActive ? activeLineRef : null}
                      type="button"
                      onClick={() => {
                        setClockPosition(line.timeSec);
                        setIsSyncRunning(true);
                        if (linkLocalPlayerToLyrics) {
                          setAudioSeekRequest({ seq: Date.now(), timeSec: line.timeSec });
                        }
                      }}
                      className={`group flex w-full items-baseline gap-4 rounded-xl px-3 py-2 text-left transition-all duration-150 cursor-pointer ${
                        isActive
                          ? 'bg-stone-100 dark:bg-zinc-800/90 text-stone-950 dark:text-zinc-50'
                          : 'hover:bg-stone-50 dark:hover:bg-zinc-800/40'
                      }`}
                    >
                      <span
                        className={`font-mono text-xs tabular-nums shrink-0 ${
                          isActive
                            ? 'text-[#E03E2D] dark:text-[#F05242] font-medium'
                            : 'text-stone-400 dark:text-zinc-600 group-hover:text-stone-500'
                        }`}
                      >
                        {formatClock(line.timeSec)}
                      </span>
                      <span
                        className={`min-w-0 flex-1 ${syncedSizeClass} font-display tracking-tight transition-opacity duration-150 ${
                          isActive
                            ? 'font-semibold text-stone-950 dark:text-zinc-50 opacity-100'
                            : isPast
                              ? 'font-medium text-stone-600 dark:text-zinc-400 opacity-55'
                              : 'font-medium text-stone-700 dark:text-zinc-300 opacity-75 group-hover:opacity-100'
                        }`}
                      >
                        {line.text || '···'}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : hasPlain ? (
              <div
                className={`max-w-prose whitespace-pre-line font-sans text-stone-900 dark:text-zinc-100 ${textSizeClass}`}
              >
                {track.lyrics.plainLyrics}
              </div>
            ) : (
              <div className="py-12 text-center">
                <p className="font-display text-lg font-medium text-stone-900 dark:text-zinc-100">
                  Testo non disponibile nel catalogo
                </p>
                <p className="mt-2 max-w-md mx-auto text-sm text-stone-500 dark:text-zinc-400">
                  Abbiamo identificato il brano, ma il testo completo non è al momento presente nei
                  database pubblici consultati.
                </p>
                <button
                  type="button"
                  onClick={() => onSearchFallback(`${track.title} ${track.artist}`)}
                  className="mt-5 inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-stone-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-800 px-4 py-2 text-sm font-medium text-stone-800 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-700 transition-colors cursor-pointer"
                >
                  <Search className="h-4 w-4" />
                  Cerca varianti del titolo
                </button>
              </div>
            )}

            {(hasSynced || hasPlain) && (
              <div className="mt-8 border-t border-stone-200/70 dark:border-zinc-800 pt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-stone-400 dark:text-zinc-500">
                <span>
                  Fonte testo:{' '}
                  {track.lyrics.source === 'lrclib'
                    ? 'LRCLIB'
                    : track.lyrics.source === 'audd'
                      ? 'AudD'
                      : track.lyrics.source === 'musixmatch'
                        ? 'Musixmatch'
                        : track.lyrics.source}
                </span>
                <span>I testi appartengono ai rispettivi autori ed editori.</span>
              </div>
            )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
