import { useCallback, useState } from 'react';
import type { HistoryEntry, RecognizedTrack } from '../types/music.ts';

const HISTORY_KEY = 'onda_history_v1';
const MAX_ITEMS = 30;

function readInitialHistory(): HistoryEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as HistoryEntry[]) : [];
  } catch {
    return [];
  }
}

export function useHistory() {
  const [history, setHistory] = useState<HistoryEntry[]>(readInitialHistory);

  const persist = (entries: HistoryEntry[]) => {
    try {
      window.localStorage.setItem(HISTORY_KEY, JSON.stringify(entries));
    } catch {
      // Ignore storage quota errors gracefully
    }
  };

  const addHistoryEntry = useCallback(
    (track: RecognizedTrack, method: 'microphone' | 'search') => {
      setHistory((prev) => {
        const key = `${track.artist.toLowerCase()}::${track.title.toLowerCase()}`;
        const filtered = prev.filter(
          (item) =>
            `${item.track.artist.toLowerCase()}::${item.track.title.toLowerCase()}` !== key,
        );
        const next: HistoryEntry[] = [
          {
            track,
            savedAt: new Date().toISOString(),
            method,
          },
          ...filtered,
        ].slice(0, MAX_ITEMS);
        persist(next);
        return next;
      });
    },
    [],
  );

  const removeHistoryEntry = useCallback((id: string) => {
    setHistory((prev) => {
      const next = prev.filter((item) => item.track.id !== id);
      persist(next);
      return next;
    });
  }, []);

  const clearHistory = useCallback(() => {
    setHistory([]);
    try {
      window.localStorage.removeItem(HISTORY_KEY);
    } catch {
      // Ignore
    }
  }, []);

  return { history, addHistoryEntry, removeHistoryEntry, clearHistory };
}
