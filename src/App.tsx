import { Clock, Disc3, Mic, Moon, Search, Sun } from 'lucide-react';
import { useState } from 'react';
import { AudioListener, type ListenPhase } from './components/AudioListener.tsx';
import { HistoryView } from './components/HistoryView.tsx';
import { LyricsWorkspace } from './components/LyricsWorkspace.tsx';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton.tsx';
import { SearchView } from './components/SearchView.tsx';
import { useHistory } from './hooks/useHistory.ts';
import { useTheme } from './hooks/useTheme.ts';
import type { LyricsResult, RecognizedTrack, SearchResultItem } from './types/music.ts';

type ActiveTab = 'listen' | 'search' | 'history' | 'lyrics';

export default function App() {
  const { theme, toggleTheme } = useTheme();
  const { history, addHistoryEntry, removeHistoryEntry, clearHistory } = useHistory();

  const [activeTab, setActiveTab] = useState<ActiveTab>('listen');
  const [listenPhase, setListenPhase] = useState<ListenPhase>('idle');
  const [listenError, setListenError] = useState<string | null>(null);
  const [heardLyricsHint, setHeardLyricsHint] = useState<string | null>(null);

  const [searchPrefill, setSearchPrefill] = useState('');
  const [currentTrack, setCurrentTrack] = useState<RecognizedTrack | null>(null);
  const [isLoadingTrack, setIsLoadingTrack] = useState(false);
  const [loadingTrackId, setLoadingTrackId] = useState<string | null>(null);

  const handleAudioCaptured = async (audioBase64: string, mimeType: string) => {
    setListenPhase('analyzing');
    setListenError(null);
    setHeardLyricsHint(null);

    try {
      const res = await fetch('/api/recognize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audioBase64, mimeType }),
      });

      const data = (await res.json()) as {
        identified?: boolean;
        track?: RecognizedTrack;
        reason?: string;
        heardLyrics?: string | null;
        error?: string;
      };

      if (!res.ok) {
        throw new Error(data.error || 'Errore durante l’identificazione del brano.');
      }

      if (data.identified && data.track) {
        setCurrentTrack(data.track);
        addHistoryEntry(data.track, 'microphone');
        setActiveTab('lyrics');
      } else {
        setHeardLyricsHint(data.heardLyrics ?? null);
        setListenError(
          data.reason ||
            'Brano non riconosciuto. Avvicina il microfono alla musica o prova la ricerca testuale.',
        );
      }
    } catch (err: unknown) {
      setListenError(
        err instanceof Error
          ? err.message
          : 'Connessione non riuscita durante il riconoscimento. Riprova.',
      );
    } finally {
      setListenPhase('idle');
    }
  };

  const handleSelectSearchResult = async (item: SearchResultItem) => {
    setIsLoadingTrack(true);
    setLoadingTrackId(item.id);

    try {
      const params = new URLSearchParams({
        title: item.title,
        artist: item.artist,
      });
      if (item.album) params.set('album', item.album);
      if (item.durationSec) params.set('duration', String(item.durationSec));

      const res = await fetch(`/api/lyrics?${params.toString()}`);
      const data = (await res.json().catch(() => ({}))) as { lyrics?: LyricsResult };

      const lyrics: LyricsResult = data.lyrics ?? {
        syncedLyrics: null,
        plainLyrics: null,
        syncedLines: [],
        instrumental: false,
        source: 'none',
      };

      const track: RecognizedTrack = {
        ...item,
        lyrics,
        recognitionSource: 'search',
      };

      setCurrentTrack(track);
      addHistoryEntry(track, 'search');
      setActiveTab('lyrics');
    } finally {
      setIsLoadingTrack(false);
      setLoadingTrackId(null);
    }
  };

  const switchToSearch = (prefill = '') => {
    setSearchPrefill(prefill);
    setActiveTab('search');
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#FAF9F7] dark:bg-[#101012] text-stone-950 dark:text-zinc-100 pb-20 md:pb-0">
      {/* Top Bar Contract: 3 clean zones separated by gap-8 */}
      <header className="sticky top-0 z-30 border-b border-stone-200/80 dark:border-zinc-800/80 bg-[#FAF9F7]/90 dark:bg-[#101012]/90 backdrop-blur-md">
        <div className="mx-auto flex h-14 sm:h-16 max-w-6xl items-center justify-between gap-8 px-4 sm:px-6">
          {/* Zone 1: Single text element wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('listen')}
            className="font-display text-xl font-bold tracking-tight text-stone-950 dark:text-zinc-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Onda
          </button>

          {/* Zone 2: Concise single-line nav links */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium">
            <button
              type="button"
              onClick={() => setActiveTab('listen')}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'listen'
                  ? 'text-stone-950 dark:text-zinc-50 underline underline-offset-8 decoration-2 decoration-[#E03E2D]'
                  : 'text-stone-600 dark:text-zinc-400 hover:text-stone-950 dark:hover:text-zinc-100'
              }`}
            >
              Ascolta
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('search')}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'search'
                  ? 'text-stone-950 dark:text-zinc-50 underline underline-offset-8 decoration-2 decoration-[#E03E2D]'
                  : 'text-stone-600 dark:text-zinc-400 hover:text-stone-950 dark:hover:text-zinc-100'
              }`}
            >
              Cerca
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('history')}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'history'
                  ? 'text-stone-950 dark:text-zinc-50 underline underline-offset-8 decoration-2 decoration-[#E03E2D]'
                  : 'text-stone-600 dark:text-zinc-400 hover:text-stone-950 dark:hover:text-zinc-100'
              }`}
            >
              Cronologia ({history.length})
            </button>
            {currentTrack && (
              <button
                type="button"
                onClick={() => setActiveTab('lyrics')}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 max-w-[180px] truncate cursor-pointer ${
                  activeTab === 'lyrics'
                    ? 'text-stone-950 dark:text-zinc-50 underline underline-offset-8 decoration-2 decoration-[#E03E2D]'
                    : 'text-stone-600 dark:text-zinc-400 hover:text-stone-950 dark:hover:text-zinc-100'
                }`}
              >
                {currentTrack.title}
              </button>
            )}
          </nav>

          {/* Zone 3: Single primary action */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab('listen')}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-[#E03E2D] dark:bg-[#F05242] px-4 py-2 text-xs font-medium text-white hover:bg-[#c83424] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Mic className="h-3.5 w-3.5" />
              Ascolta ora
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1">
        {activeTab === 'listen' && (
          <AudioListener
            phase={listenPhase}
            errorMessage={listenError}
            heardLyricsHint={heardLyricsHint}
            onStartListening={() => {
              setListenError(null);
              setHeardLyricsHint(null);
              setListenPhase('listening');
            }}
            onAudioCaptured={handleAudioCaptured}
            onCancelListening={() => setListenPhase('idle')}
            onSwitchToSearch={switchToSearch}
            onError={(msg) => {
              setListenPhase('idle');
              setListenError(msg);
            }}
          />
        )}

        {activeTab === 'search' && (
          <SearchView
            initialQuery={searchPrefill}
            onSelectTrack={handleSelectSearchResult}
            isLoadingTrack={isLoadingTrack}
            loadingTrackId={loadingTrackId}
          />
        )}

        {activeTab === 'history' && (
          <HistoryView
            entries={history}
            onOpenTrack={(track) => {
              setCurrentTrack(track);
              setActiveTab('lyrics');
            }}
            onRemoveEntry={removeHistoryEntry}
            onClearAll={clearHistory}
            onGoToListen={() => setActiveTab('listen')}
          />
        )}

        {activeTab === 'lyrics' && currentTrack && (
          <LyricsWorkspace
            track={currentTrack}
            theme={theme}
            onToggleTheme={toggleTheme}
            onBackToListen={() => setActiveTab('listen')}
            onSearchFallback={switchToSearch}
          />
        )}
      </main>

      {/* Quiet Footer with Theme Switch, PWA Install & Attribution */}
      <footer className="border-t border-stone-200/80 dark:border-zinc-800/80 py-6 px-4 sm:px-6">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 text-xs text-stone-500 dark:text-zinc-400">
          <div className="flex items-center gap-3">
            <span className="font-medium text-stone-700 dark:text-zinc-300">Onda</span>
            <span aria-hidden="true">·</span>
            <span>Riconoscimento musicale e testi sincronizzati</span>
          </div>

          <div className="flex items-center gap-3">
            <PWAInstallButton />
            <button
              type="button"
              onClick={toggleTheme}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-stone-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-3 py-1.5 text-xs font-medium text-stone-700 dark:text-zinc-300 hover:bg-stone-100 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {theme === 'dark' ? (
                <>
                  <Sun className="h-3.5 w-3.5" />
                  Tema chiaro
                </>
              ) : (
                <>
                  <Moon className="h-3.5 w-3.5" />
                  Tema scuro
                </>
              )}
            </button>
          </div>
        </div>
      </footer>

      {/* Mobile Bottom Navigation Bar (Thumb Zone, <= 15% sticky cap) */}
      <nav
        aria-label="Navigazione mobile"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-16 border-t border-stone-200 dark:border-zinc-800 bg-[#FAF9F7]/95 dark:bg-[#101012]/95 backdrop-blur-md"
      >
        <div
          className={`grid h-full items-center ${
            currentTrack ? 'grid-cols-4' : 'grid-cols-3'
          }`}
        >
          <button
            type="button"
            onClick={() => setActiveTab('listen')}
            className={`flex flex-col items-center justify-center gap-1 h-full cursor-pointer ${
              activeTab === 'listen'
                ? 'text-[#E03E2D] dark:text-[#F05242]'
                : 'text-stone-500 dark:text-zinc-400'
            }`}
          >
            <Mic className="h-5 w-5" />
            <span className="text-[11px] font-medium">Ascolta</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('search')}
            className={`flex flex-col items-center justify-center gap-1 h-full cursor-pointer ${
              activeTab === 'search'
                ? 'text-[#E03E2D] dark:text-[#F05242]'
                : 'text-stone-500 dark:text-zinc-400'
            }`}
          >
            <Search className="h-5 w-5" />
            <span className="text-[11px] font-medium">Cerca</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`flex flex-col items-center justify-center gap-1 h-full cursor-pointer ${
              activeTab === 'history'
                ? 'text-[#E03E2D] dark:text-[#F05242]'
                : 'text-stone-500 dark:text-zinc-400'
            }`}
          >
            <Clock className="h-5 w-5" />
            <span className="text-[11px] font-medium">Cronologia</span>
          </button>

          {currentTrack && (
            <button
              type="button"
              onClick={() => setActiveTab('lyrics')}
              className={`flex flex-col items-center justify-center gap-1 h-full cursor-pointer ${
                activeTab === 'lyrics'
                  ? 'text-[#E03E2D] dark:text-[#F05242]'
                  : 'text-stone-500 dark:text-zinc-400'
              }`}
            >
              <Disc3 className="h-5 w-5" />
              <span className="text-[11px] font-medium">Testo</span>
            </button>
          )}
        </div>
      </nav>

      <OfflineIndicator />
    </div>
  );
}
