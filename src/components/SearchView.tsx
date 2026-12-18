import { ArrowRight, Loader2, Search, X } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import type { SearchResultItem } from '../types/music.ts';
import { ArtworkCover } from './ArtworkCover.tsx';

interface SearchViewProps {
  initialQuery?: string;
  onSelectTrack: (item: SearchResultItem) => void;
  isLoadingTrack: boolean;
  loadingTrackId: string | null;
}

function formatDuration(sec: number | null): string {
  if (!sec || sec <= 0) return '';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export const SearchView: React.FC<SearchViewProps> = ({
  initialQuery = '',
  onSelectTrack,
  isLoadingTrack,
  loadingTrackId,
}) => {
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);

  const performSearch = async (searchTerm: string) => {
    const trimmed = searchTerm.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setHasSearched(false);
      return;
    }

    setIsSearching(true);
    setError(null);
    setHasSearched(true);

    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}`);
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || 'Errore nella ricerca dei brani.');
      }
      const data = (await res.json()) as { results?: SearchResultItem[] };
      setResults(data.results ?? []);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Ricerca non riuscita. Riprova.');
      setResults([]);
    } finally {
      setIsSearching(false);
    }
  };

  useEffect(() => {
    if (initialQuery && initialQuery.trim().length >= 2) {
      setQuery(initialQuery);
      void performSearch(initialQuery);
    }
  }, [initialQuery]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void performSearch(query);
  };

  return (
    <section className="mx-auto max-w-4xl px-4 sm:px-6 py-8 sm:py-12">
      <div className="mb-8">
        <h2 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-stone-950 dark:text-zinc-50">
          Cerca brano o testo
        </h2>
        <p className="mt-1.5 text-sm text-stone-600 dark:text-zinc-400">
          Inserisci titolo, artista o un verso ricordato per aprire il testo completo o sincronizzato.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="relative flex items-center gap-2.5">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400 dark:text-zinc-500" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Es. Franco Battiato La Cura, oppure un verso..."
            aria-label="Cerca brano per titolo, artista o testo"
            className="h-12 w-full rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 pl-11 pr-10 text-sm sm:text-base text-stone-950 dark:text-zinc-100 placeholder:text-stone-400 dark:placeholder:text-zinc-500 focus:border-[#E03E2D] dark:focus:border-[#F05242] focus:outline-none focus:ring-2 focus:ring-[#E03E2D]/20"
          />
          {query.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setResults([]);
                setHasSearched(false);
                setError(null);
              }}
              aria-label="Cancella ricerca"
              className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-stone-400 hover:bg-stone-100 dark:hover:bg-zinc-800 hover:text-stone-700 dark:hover:text-zinc-200 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <button
          type="submit"
          disabled={isSearching || query.trim().length < 2}
          className="inline-flex h-12 min-w-[96px] items-center justify-center gap-2 rounded-xl bg-stone-950 dark:bg-zinc-100 px-5 text-sm font-medium text-white dark:text-zinc-950 hover:bg-stone-800 dark:hover:bg-zinc-200 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {isSearching ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Cerca'}
        </button>
      </form>

      {error && (
        <div
          role="alert"
          className="mt-6 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-sm text-red-800 dark:text-red-200"
        >
          {error}
        </div>
      )}

      {isSearching && (
        <div className="mt-8 space-y-3" aria-busy="true">
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="flex h-[72px] items-center gap-4 rounded-xl border border-stone-200/70 dark:border-zinc-800/70 bg-white dark:bg-zinc-900 px-4 animate-pulse"
            >
              <div className="h-12 w-12 rounded-lg bg-stone-200 dark:bg-zinc-800 shrink-0" />
              <div className="flex-1 space-y-2">
                <div className="h-4 w-48 rounded bg-stone-200 dark:bg-zinc-800" />
                <div className="h-3 w-32 rounded bg-stone-100 dark:bg-zinc-800/60" />
              </div>
            </div>
          ))}
        </div>
      )}

      {!isSearching && hasSearched && results.length === 0 && !error && (
        <div className="mt-10 rounded-2xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-8 text-center">
          <p className="text-sm font-medium text-stone-900 dark:text-zinc-100">
            Nessun brano trovato per “{query}”
          </p>
          <p className="mt-1.5 text-xs text-stone-500 dark:text-zinc-400">
            Prova a verificare l’ortografia oppure cerca solo titolo e artista principale.
          </p>
        </div>
      )}

      {!isSearching && results.length > 0 && (
        <div className="mt-8 divide-y divide-stone-200/80 dark:divide-zinc-800/80 rounded-2xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
          {results.map((item) => {
            const isItemLoading = isLoadingTrack && loadingTrackId === item.id;
            const dur = formatDuration(item.durationSec);
            return (
              <button
                key={item.id}
                type="button"
                disabled={isLoadingTrack}
                onClick={() => onSelectTrack(item)}
                className="flex w-full min-h-[72px] items-center gap-4 px-4 py-3 text-left hover:bg-stone-50 dark:hover:bg-zinc-800/60 transition-colors disabled:opacity-60 cursor-pointer"
              >
                <ArtworkCover
                  src={item.artworkUrl}
                  alt={item.title}
                  sizeClass="h-12 w-12"
                  roundedClass="rounded-lg"
                  iconSize={20}
                />

                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm sm:text-base font-semibold text-stone-950 dark:text-zinc-50">
                    {item.title}
                  </p>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-stone-500 dark:text-zinc-400">
                    <span className="truncate max-w-[200px] sm:max-w-xs">{item.artist}</span>
                    {item.album && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="truncate max-w-[180px]">{item.album}</span>
                      </>
                    )}
                    {dur && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{dur}</span>
                      </>
                    )}
                    {item.hasSyncedLyrics && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-medium text-[#E03E2D] dark:text-[#F05242]">
                          Karaoke sincronizzato
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex h-10 w-10 items-center justify-center text-stone-400 dark:text-zinc-500 shrink-0">
                  {isItemLoading ? (
                    <Loader2 className="h-4 w-4 animate-spin text-[#E03E2D]" />
                  ) : (
                    <ArrowRight className="h-4 w-4" />
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
};
