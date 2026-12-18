export interface SyncedLyricLine {
  timeSec: number;
  text: string;
}

export interface LyricsResult {
  syncedLyrics: string | null;
  plainLyrics: string | null;
  syncedLines: SyncedLyricLine[];
  instrumental: boolean;
  source: 'lrclib' | 'lyrics.ovh' | 'audd' | 'musixmatch' | 'none';
}

export interface TrackMetadata {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  durationSec: number | null;
  releaseYear: string | null;
  genre: string | null;
  isrc: string | null;
  artworkUrl: string | null;
  previewUrl: string | null;
  appleMusicUrl: string | null;
}

export interface RecognizedTrack extends TrackMetadata {
  lyrics: LyricsResult;
  recognitionSource: 'audd' | 'gemini' | 'search';
  confidence?: 'high' | 'medium' | 'low';
  heardLyrics?: string | null;
  approximatePositionSec?: number | null;
}

export interface SearchResultItem extends TrackMetadata {
  hasSyncedLyrics: boolean;
  hasPlainLyrics: boolean;
}

export interface HistoryEntry {
  track: RecognizedTrack;
  savedAt: string;
  method: 'microphone' | 'search';
}
