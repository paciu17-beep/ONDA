import { Link2, LogOut, Pause, Play, RotateCcw } from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { isTrustedOAuthOrigin } from '../lib/oauthOrigin.ts';

interface SpotifyPlayerState {
  active: boolean;
  isPlaying?: boolean;
  progressMs?: number;
  durationMs?: number;
  trackName?: string | null;
  artistName?: string | null;
  deviceName?: string | null;
}

interface SpotifySyncCardProps {
  trackTitle: string;
  trackArtist: string;
  hasSyncedLyrics: boolean;
  currentSongSec: number;
  isLyricsRunning: boolean;
  syncEnabled: boolean;
  onToggleSyncEnabled: (enabled: boolean) => void;
  onSpotifyPlaybackUpdate: (isPlaying: boolean, positionSec: number) => void;
  onLocalRestart: () => void;
}

function normalizeTitleForMatch(str: string): string {
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s-\s(remaster|live|radio edit|mono|stereo|acoustic).*$/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function tracksMatch(aTitle: string, aArtist: string, bTitle: string, bArtist: string): boolean {
  const normATitle = normalizeTitleForMatch(aTitle);
  const normBTitle = normalizeTitleForMatch(bTitle);
  const normAArtist = normalizeTitleForMatch(aArtist);
  const normBArtist = normalizeTitleForMatch(bArtist);

  if (!normATitle || !normBTitle) return false;
  const titleOk =
    normATitle === normBTitle ||
    normATitle.includes(normBTitle) ||
    normBTitle.includes(normATitle);

  if (!titleOk) return false;
  if (!normAArtist || !normBArtist) return true;
  return (
    normAArtist.includes(normBArtist) ||
    normBArtist.includes(normAArtist) ||
    normAArtist.split(' ')[0] === normBArtist.split(' ')[0]
  );
}

export const SpotifySyncCard: React.FC<SpotifySyncCardProps> = ({
  trackTitle,
  trackArtist,
  hasSyncedLyrics,
  currentSongSec,
  isLyricsRunning,
  syncEnabled,
  onToggleSyncEnabled,
  onSpotifyPlaybackUpdate,
  onLocalRestart,
}) => {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [forceFollowAnyTrack, setForceFollowAnyTrack] = useState(false);
  const [playerState, setPlayerState] = useState<SpotifyPlayerState | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'info' | 'error'; text: string } | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const popupRef = useRef<Window | null>(null);
  const pollPopupRef = useRef<number | null>(null);
  const prevSpotifyPlayingRef = useRef<boolean | null>(null);
  const prevSpotifyProgressSecRef = useRef<number | null>(null);
  const currentSongSecRef = useRef(currentSongSec);
  const isLyricsRunningRef = useRef(isLyricsRunning);

  currentSongSecRef.current = currentSongSec;
  isLyricsRunningRef.current = isLyricsRunning;

  const stopPopupPolling = useCallback(() => {
    if (pollPopupRef.current !== null) {
      window.clearInterval(pollPopupRef.current);
      pollPopupRef.current = null;
    }
  }, []);

  const refreshAuthStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/status', { credentials: 'include' });
      if (!res.ok) return;
      const data = (await res.json()) as { connected?: boolean; configured?: boolean };
      setConfigured(Boolean(data.configured));
      const isConnected = Boolean(data.connected);
      setConnected(isConnected);
      if (isConnected && hasSyncedLyrics) {
        onToggleSyncEnabled(true);
      }
    } catch {
      // Ignore transient network errors
    }
  }, [hasSyncedLyrics, onToggleSyncEnabled]);

  useEffect(() => {
    refreshAuthStatus();
  }, [refreshAuthStatus]);

  // Reset mismatch override when switching song
  useEffect(() => {
    setForceFollowAnyTrack(false);
    prevSpotifyPlayingRef.current = null;
    prevSpotifyProgressSecRef.current = null;
    setFeedback(null);
  }, [trackTitle, trackArtist]);

  // Listen to OAuth popup completion securely
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (!popupRef.current || event.source !== popupRef.current) return;

      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPopupPolling();
        popupRef.current = null;
        setConnecting(false);
        setConnected(true);
        setFeedback(null);
        onToggleSyncEnabled(true);
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPopupPolling();
        popupRef.current = null;
        setConnecting(false);
        setFeedback({
          type: 'error',
          text:
            typeof event.data.error === 'string'
              ? event.data.error
              : 'Connessione Spotify non completata.',
        });
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPopupPolling();
    };
  }, [onToggleSyncEnabled, stopPopupPolling]);

  const handleConnectSpotify = async () => {
    setFeedback(null);
    setConnecting(true);
    try {
      const res = await fetch('/api/auth/url', { credentials: 'include' });
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        setConnecting(false);
        setFeedback({
          type: 'error',
          text: data.error || 'Impossibile avviare la connessione con Spotify.',
        });
        return;
      }

      const popup = window.open(data.url, 'spotify_oauth_popup', 'width=540,height=680');
      if (!popup) {
        setConnecting(false);
        setFeedback({
          type: 'error',
          text: 'Consenti i popup nel browser per collegare il tuo account Spotify.',
        });
        return;
      }

      popupRef.current = popup;
      stopPopupPolling();
      pollPopupRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPopupPolling();
        popupRef.current = null;
        setConnecting(false);
        try {
          const statusRes = await fetch('/api/auth/status', { credentials: 'include' });
          if (statusRes.ok) {
            const status = (await statusRes.json()) as { connected?: boolean };
            if (status.connected) {
              setConnected(true);
              onToggleSyncEnabled(true);
            }
          }
        } catch {
          // Ignore status poll error
        }
      }, 500);
    } catch {
      setConnecting(false);
      setFeedback({ type: 'error', text: 'Errore di rete durante la connessione Spotify.' });
    }
  };

  const handleDisconnect = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    } catch {
      // Ignore
    }
    setConnected(false);
    setPlayerState(null);
    onToggleSyncEnabled(false);
  };

  // Live Spotify polling loop: locks Onda lyrics Play / Pause / Restart / Seek to Spotify player
  useEffect(() => {
    if (!connected || !syncEnabled) return;

    let cancelled = false;

    const pollPlayer = async () => {
      const startedAt = performance.now();
      try {
        const res = await fetch('/api/spotify/player', { credentials: 'include' });
        if (cancelled) return;

        if (res.status === 401) {
          setConnected(false);
          onToggleSyncEnabled(false);
          return;
        }
        if (!res.ok) return;

        const data = (await res.json()) as SpotifyPlayerState;
        if (cancelled) return;
        setPlayerState(data);

        if (!data.active || typeof data.progressMs !== 'number') {
          return;
        }

        const matched =
          forceFollowAnyTrack ||
          (data.trackName &&
            tracksMatch(trackTitle, trackArtist, data.trackName, data.artistName ?? ''));

        if (!matched) return;

        const oneWayDelaySec = Math.min(0.4, (performance.now() - startedAt) / 2000);
        const spPlaying = Boolean(data.isPlaying);
        const spSec = Math.max(0, data.progressMs / 1000 + (spPlaying ? oneWayDelaySec : 0));

        const prevPlaying = prevSpotifyPlayingRef.current;
        const prevSpSec = prevSpotifyProgressSecRef.current;

        const playStateChanged = prevPlaying !== spPlaying || isLyricsRunningRef.current !== spPlaying;
        const restartedFromTop =
          prevSpSec !== null && spSec < 2.2 && prevSpSec > 4.0;
        const driftSec = Math.abs(spSec - currentSongSecRef.current);

        if (playStateChanged || restartedFromTop || driftSec > 1.35) {
          onSpotifyPlaybackUpdate(spPlaying, spSec);
        }

        prevSpotifyPlayingRef.current = spPlaying;
        prevSpotifyProgressSecRef.current = spSec;
      } catch {
        // Ignore transient polling failures
      }
    };

    pollPlayer();
    const timer = window.setInterval(pollPlayer, 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    connected,
    syncEnabled,
    forceFollowAnyTrack,
    trackTitle,
    trackArtist,
    onSpotifyPlaybackUpdate,
    onToggleSyncEnabled,
  ]);

  const sendSpotifyCommand = async (action: 'play' | 'pause' | 'restart') => {
    setBusyAction(action);
    setFeedback(null);
    try {
      const res = await fetch('/api/spotify/control', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          title: trackTitle,
          artist: trackArtist,
          positionMs: action === 'restart' ? 0 : Math.round(currentSongSecRef.current * 1000),
        }),
      });

      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setFeedback({
          type: 'error',
          text: data.error || 'Impossibile controllare Spotify.',
        });
        return;
      }

      if (action === 'restart') {
        onLocalRestart();
        onSpotifyPlaybackUpdate(true, 0);
      } else if (action === 'pause') {
        onSpotifyPlaybackUpdate(false, currentSongSecRef.current);
      } else if (action === 'play') {
        onSpotifyPlaybackUpdate(true, currentSongSecRef.current);
      }
      onToggleSyncEnabled(true);
    } catch {
      setFeedback({ type: 'error', text: 'Errore di connessione con Spotify.' });
    } finally {
      setBusyAction(null);
    }
  };

  if (configured === null) return null;

  const spotifyIsMatched =
    playerState?.active &&
    (forceFollowAnyTrack ||
      (playerState.trackName &&
        tracksMatch(trackTitle, trackArtist, playerState.trackName, playerState.artistName ?? '')));

  return (
    <div className="mt-4 border-t border-stone-200/80 dark:border-zinc-800 pt-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-stone-800 dark:text-zinc-200">
          Sincronia player Spotify
        </span>

        {connected && (
          <button
            type="button"
            onClick={handleDisconnect}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-stone-500 dark:text-zinc-400 hover:text-stone-900 dark:hover:text-zinc-200 cursor-pointer"
          >
            <LogOut className="h-3 w-3" />
            Disconnetti
          </button>
        )}
      </div>

      {!configured ? (
        <p className="mt-1.5 text-[11px] leading-relaxed text-stone-500 dark:text-zinc-400">
          Per avviare e mettere in pausa automaticamente il testo insieme al tuo Spotify, aggiungi{' '}
          <span className="font-mono">SPOTIFY_CLIENT_ID</span> e{' '}
          <span className="font-mono">SPOTIFY_CLIENT_SECRET</span> in Settings &gt; Secrets.
        </p>
      ) : !connected ? (
        <div className="mt-2.5">
          <button
            type="button"
            onClick={handleConnectSpotify}
            disabled={connecting}
            className="inline-flex w-full min-h-[40px] items-center justify-center gap-2 rounded-xl border border-stone-200 dark:border-zinc-800 bg-stone-50 dark:bg-zinc-800/70 px-3.5 py-2 text-xs font-semibold text-stone-900 dark:text-zinc-100 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer disabled:opacity-60"
          >
            <Link2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>{connecting ? 'Connessione in corso…' : 'Connetti Spotify'}</span>
          </button>
          <p className="mt-1.5 text-[11px] text-stone-500 dark:text-zinc-400 leading-snug">
            Play, pausa e riavvio su Spotify comandano il testo in tempo reale.
          </p>
        </div>
      ) : (
        <div className="mt-2.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2 rounded-xl border border-stone-200/80 dark:border-zinc-800 bg-stone-50/70 dark:bg-zinc-950/40 px-3 py-2">
            <div className="min-w-0">
              <p className="text-xs font-medium text-stone-900 dark:text-zinc-100 truncate">
                {playerState?.active
                  ? `${playerState.trackName || 'In riproduzione'}${
                      playerState.deviceName ? ` · ${playerState.deviceName}` : ''
                    }`
                  : 'Spotify connesso'}
              </p>
              <p className="text-[11px] text-stone-500 dark:text-zinc-400 truncate">
                {!playerState?.active
                  ? 'Avvia un brano su Spotify per sincronizzare'
                  : spotifyIsMatched
                    ? playerState.isPlaying
                      ? 'In riproduzione — testo collegato'
                      : 'In pausa — testo in attesa'
                    : `Su Spotify: ${playerState.artistName || 'altro brano'}`}
              </p>
            </div>

            <button
              type="button"
              onClick={() => onToggleSyncEnabled(!syncEnabled)}
              disabled={!hasSyncedLyrics}
              className={`shrink-0 min-h-[32px] rounded-lg px-2.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                syncEnabled
                  ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                  : 'border border-stone-300 dark:border-zinc-700 text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800'
              }`}
            >
              {syncEnabled ? 'Attivo' : 'Collega'}
            </button>
          </div>

          {playerState?.active && !spotifyIsMatched && (
            <button
              type="button"
              onClick={() => setForceFollowAnyTrack(true)}
              className="w-full rounded-lg border border-stone-200 dark:border-zinc-800 px-2.5 py-1.5 text-[11px] font-medium text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 cursor-pointer"
            >
              Segui comunque il timer di questo brano su Spotify
            </button>
          )}

          {/* Remote Play/Pause/Restart Spotify + Lyrics together */}
          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={() => sendSpotifyCommand('play')}
              disabled={busyAction !== null}
              className="inline-flex min-h-[36px] items-center justify-center gap-1 rounded-xl border border-stone-200 dark:border-zinc-800 px-2 text-[11px] font-medium text-stone-800 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 cursor-pointer disabled:opacity-50"
            >
              <Play className="h-3 w-3 fill-current" />
              <span>Avvia</span>
            </button>
            <button
              type="button"
              onClick={() => sendSpotifyCommand('pause')}
              disabled={busyAction !== null}
              className="inline-flex min-h-[36px] items-center justify-center gap-1 rounded-xl border border-stone-200 dark:border-zinc-800 px-2 text-[11px] font-medium text-stone-800 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 cursor-pointer disabled:opacity-50"
            >
              <Pause className="h-3 w-3 fill-current" />
              <span>Pausa</span>
            </button>
            <button
              type="button"
              onClick={() => sendSpotifyCommand('restart')}
              disabled={busyAction !== null}
              className="inline-flex min-h-[36px] items-center justify-center gap-1 rounded-xl border border-stone-200 dark:border-zinc-800 px-2 text-[11px] font-medium text-stone-800 dark:text-zinc-200 hover:bg-stone-100 dark:hover:bg-zinc-800 cursor-pointer disabled:opacity-50"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Riavvia</span>
            </button>
          </div>
        </div>
      )}

      {feedback && (
        <p
          role="alert"
          className="mt-2 text-[11px] leading-snug text-red-700 dark:text-red-400"
        >
          {feedback.text}
        </p>
      )}
    </div>
  );
};
