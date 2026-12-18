import { ArrowRight, Mic, Search, Trash2 } from 'lucide-react';
import React from 'react';
import type { HistoryEntry, RecognizedTrack } from '../types/music.ts';
import { ArtworkCover } from './ArtworkCover.tsx';

interface HistoryViewProps {
  entries: HistoryEntry[];
  onOpenTrack: (track: RecognizedTrack) => void;
  onRemoveEntry: (id: string) => void;
  onClearAll: () => void;
  onGoToListen: () => void;
}

function formatRelativeTime(isoDate: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(isoDate).getTime()) / 1000));
  if (diffSec < 60) return 'Adesso';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} min fa`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h fa`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'Ieri';
  return `${days} giorni fa`;
}

export const HistoryView: React.FC<HistoryViewProps> = ({
  entries,
  onOpenTrack,
  onRemoveEntry,
  onClearAll,
  onGoToListen,
}) => {
  return (
    <section className="mx-auto max-w-4xl px-4 sm:px-6 py-8 sm:py-12">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-stone-950 dark:text-zinc-50">
            Cronologia locale
          </h2>
          <p className="mt-1.5 text-sm text-stone-600 dark:text-zinc-400">
            I brani riconosciuti e cercati vengono salvati su questo dispositivo per consultarli anche offline.
          </p>
        </div>

        {entries.length > 0 && (
          <button
            type="button"
            onClick={onClearAll}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-stone-200 dark:border-zinc-800 px-3.5 py-2 text-xs font-medium text-stone-600 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Svuota cronologia
          </button>
        )}
      </div>

      {entries.length === 0 ? (
        <div className="rounded-2xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-10 text-center">
          <p className="font-display text-lg font-medium text-stone-900 dark:text-zinc-100">
            Nessun brano salvato finora
          </p>
          <p className="mt-2 text-sm text-stone-500 dark:text-zinc-400">
            Ascolta una canzone con il microfono o cercala per titolo per aggiungerla alla cronologia.
          </p>
          <button
            type="button"
            onClick={onGoToListen}
            className="mt-6 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#E03E2D] dark:bg-[#F05242] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#c83424] transition-colors cursor-pointer"
          >
            <Mic className="h-4 w-4" />
            Ascolta un brano
          </button>
        </div>
      ) : (
        <div className="divide-y divide-stone-200/80 dark:divide-zinc-800/80 rounded-2xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
          {entries.map((entry) => {
            const { track } = entry;
            return (
              <div
                key={`${track.id}-${entry.savedAt}`}
                className="flex min-h-[72px] items-center gap-3 px-4 py-3 hover:bg-stone-50 dark:hover:bg-zinc-800/50 transition-colors"
              >
                <button
                  type="button"
                  onClick={() => onOpenTrack(track)}
                  className="flex min-w-0 flex-1 items-center gap-4 text-left cursor-pointer"
                >
                  <ArtworkCover
                    src={track.artworkUrl}
                    alt={track.title}
                    sizeClass="h-12 w-12"
                    roundedClass="rounded-lg"
                    iconSize={20}
                  />

                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm sm:text-base font-semibold text-stone-950 dark:text-zinc-50">
                      {track.title}
                    </p>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-stone-500 dark:text-zinc-400">
                      <span className="truncate max-w-[200px]">{track.artist}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {entry.method === 'microphone' ? 'Microfono' : 'Ricerca'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{formatRelativeTime(entry.savedAt)}</span>
                      {track.lyrics.syncedLines.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-[#E03E2D] dark:text-[#F05242] font-medium">
                            Testo sincronizzato
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => onRemoveEntry(track.id)}
                  aria-label={`Rimuovi ${track.title} dalla cronologia`}
                  className="flex h-10 w-10 items-center justify-center rounded-lg text-stone-400 hover:bg-stone-100 dark:hover:bg-zinc-800 hover:text-stone-700 dark:hover:text-zinc-200 transition-colors shrink-0 cursor-pointer"
                >
                  <Trash2 className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  onClick={() => onOpenTrack(track)}
                  aria-label={`Apri testo di ${track.title}`}
                  className="hidden sm:flex h-10 w-10 items-center justify-center rounded-lg text-stone-400 hover:text-stone-900 dark:hover:text-zinc-100 shrink-0 cursor-pointer"
                >
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {entries.length > 0 && (
        <div className="mt-6 flex items-center justify-center gap-4 text-xs text-stone-500 dark:text-zinc-400">
          <button
            type="button"
            onClick={onGoToListen}
            className="inline-flex items-center gap-1.5 hover:text-stone-900 dark:hover:text-zinc-100 cursor-pointer"
          >
            <Mic className="h-3.5 w-3.5" />
            Nuovo ascolto
          </button>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            onClick={() => onOpenTrack(entries[0].track)}
            className="inline-flex items-center gap-1.5 hover:text-stone-900 dark:hover:text-zinc-100 cursor-pointer"
          >
            <Search className="h-3.5 w-3.5" />
            Riapri ultimo brano
          </button>
        </div>
      )}
    </section>
  );
};
