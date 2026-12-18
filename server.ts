import 'dotenv/config';
import { GoogleGenAI } from '@google/genai';
import cookieParser from 'cookie-parser';
import express from 'express';
import crypto from 'node:crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  consumeOAuthState,
  createOAuthState,
  deleteSessionToken,
  getRedirectUri,
  getSessionEntry,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
  saveSessionToken,
} from './server/oauthHelpers.ts';
import type {
  LyricsResult,
  RecognizedTrack,
  SearchResultItem,
  SyncedLyricLine,
  TrackMetadata,
} from './src/types/music.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('MISSING_GEMINI_API_KEY');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

// Simple TTL in-memory cache to reduce rate limits and improve speed
interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

class MemoryCache<T> {
  private store = new Map<string, CacheEntry<T>>();
  private maxSize: number;
  private ttlMs: number;

  constructor(maxSize: number, ttlMs: number) {
    this.maxSize = maxSize;
    this.ttlMs = ttlMs;
  }

  get(key: string): T | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  set(key: string, value: T): void {
    if (this.store.size >= this.maxSize) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, { value, expiresAt: Date.now() + this.ttlMs });
  }
}

const searchCache = new MemoryCache<SearchResultItem[]>(100, 10 * 60 * 1000);
const lyricsCache = new MemoryCache<LyricsResult>(250, 30 * 60 * 1000);

function normalizeKey(str: string): string {
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function cleanTitleForSearch(title: string): string {
  return title
    .replace(/\s*\([^)]*\)/g, ' ')
    .replace(/\s*\[[^\]]*\]/g, ' ')
    .replace(/\s+(feat\.|ft\.|with)\s+.+$/i, '')
    .replace(/\s+-\s+.+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanArtistForSearch(artist: string): string {
  return artist
    .split(/,|&|\bfeat\.?\b|\bft\.?\b|\bx\b|\bwith\b|\/|;/i)[0]
    .replace(/\s+/g, ' ')
    .trim();
}

function parseLrc(lrc: string | null | undefined): SyncedLyricLine[] {
  if (!lrc) return [];
  const lines: SyncedLyricLine[] = [];
  const lineRegex = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\](.*)/;

  for (const rawLine of lrc.split('\n')) {
    const match = rawLine.match(lineRegex);
    if (!match) continue;
    const minutes = Number(match[1]);
    const seconds = Number(match[2]);
    const fractionStr = match[3] ?? '0';
    const fraction =
      fractionStr.length === 3
        ? Number(fractionStr) / 1000
        : Number(fractionStr) / 100;
    const timeSec = minutes * 60 + seconds + fraction;
    const text = match[4].trim();
    lines.push({ timeSec, text });
  }

  return lines.sort((a, b) => a.timeSec - b.timeSec);
}

function parseTimecodeToSec(timecode: string | undefined | null): number | null {
  if (!timecode) return null;
  const parts = timecode.split(':').map((p) => Number(p));
  if (parts.some((n) => Number.isNaN(n))) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

interface ItunesResult {
  trackId?: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  artworkUrl100?: string;
  trackTimeMillis?: number;
  releaseDate?: string;
  primaryGenreName?: string;
  previewUrl?: string;
  trackViewUrl?: string;
}

async function fetchItunesMatches(query: string, limit = 8): Promise<TrackMetadata[]> {
  try {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&country=IT&limit=${limit}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) return [];
    const data = (await res.json()) as { results?: ItunesResult[] };
    const results = data.results ?? [];
    return results
      .filter((item) => item.trackName && item.artistName)
      .map((item) => ({
        id: String(item.trackId ?? `${normalizeKey(item.artistName!)}-${normalizeKey(item.trackName!)}`),
        title: item.trackName!,
        artist: item.artistName!,
        album: item.collectionName ?? null,
        durationSec: item.trackTimeMillis ? Math.round(item.trackTimeMillis / 1000) : null,
        releaseYear: item.releaseDate ? item.releaseDate.slice(0, 4) : null,
        genre: item.primaryGenreName ?? null,
        isrc: null,
        artworkUrl: item.artworkUrl100
          ? item.artworkUrl100.replace(/100x100bb\.(jpg|png)/i, '600x600bb.$1')
          : null,
        previewUrl: item.previewUrl ?? null,
        appleMusicUrl: item.trackViewUrl ?? null,
      }));
  } catch {
    return [];
  }
}

interface LrclibTrack {
  id?: number;
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

async function fetchLrclibGet(
  trackName: string,
  artistName: string,
  album?: string | null,
  durationSec?: number | null,
): Promise<LrclibTrack | null> {
  try {
    const params = new URLSearchParams({
      track_name: trackName,
      artist_name: artistName,
    });
    if (album) params.set('album_name', album);
    if (durationSec && durationSec > 0) params.set('duration', String(Math.round(durationSec)));

    const res = await fetch(`https://lrclib.net/api/get?${params.toString()}`, {
      headers: { 'User-Agent': 'OndaMusicApp/1.0 (https://onda.app)' },
      signal: AbortSignal.timeout(5500),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as LrclibTrack;
    if (data.syncedLyrics || data.plainLyrics || data.instrumental) return data;
    return null;
  } catch {
    return null;
  }
}

async function fetchLrclibSearch(query: string): Promise<LrclibTrack[]> {
  try {
    const url = `https://lrclib.net/api/search?q=${encodeURIComponent(query)}`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'OndaMusicApp/1.0 (https://onda.app)' },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as LrclibTrack[];
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

async function fetchLrclibStructuredSearch(
  trackName: string,
  artistName: string,
): Promise<LrclibTrack[]> {
  try {
    const params = new URLSearchParams({
      track_name: trackName,
      artist_name: artistName,
    });
    const res = await fetch(`https://lrclib.net/api/search?${params.toString()}`, {
      headers: { 'User-Agent': 'OndaMusicApp/1.0 (https://onda.app)' },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as LrclibTrack[];
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function pickBestLrclibMatch(
  candidates: LrclibTrack[],
  rawTitle: string,
  rawArtist: string,
): LrclibTrack | null {
  if (candidates.length === 0) return null;
  const normRawTitle = normalizeKey(rawTitle);
  const normCleanTitle = normalizeKey(cleanTitleForSearch(rawTitle));
  const normRawArtist = normalizeKey(rawArtist);
  const normCleanArtist = normalizeKey(cleanArtistForSearch(rawArtist));

  const scored = candidates
    .map((item) => {
      const itemTitle = normalizeKey(cleanTitleForSearch(item.trackName ?? ''));
      const itemRawTitle = normalizeKey(item.trackName ?? '');
      const itemArtist = normalizeKey(cleanArtistForSearch(item.artistName ?? ''));
      const itemRawArtist = normalizeKey(item.artistName ?? '');

      let titleScore = 0;
      if (itemRawTitle === normRawTitle || (normCleanTitle && itemTitle === normCleanTitle)) {
        titleScore = 5;
      } else if (
        normCleanTitle &&
        (itemTitle.includes(normCleanTitle) || normCleanTitle.includes(itemTitle))
      ) {
        titleScore = 3;
      }

      let artistScore = 0;
      if (itemRawArtist === normRawArtist || (normCleanArtist && itemArtist === normCleanArtist)) {
        artistScore = 5;
      } else if (
        normCleanArtist &&
        (itemRawArtist.includes(normCleanArtist) || normCleanArtist.includes(itemArtist))
      ) {
        artistScore = 3;
      }

      const contentScore = item.syncedLyrics ? 3 : item.plainLyrics ? 1 : 0;
      return {
        item,
        valid: titleScore > 0 && artistScore > 0 && (Boolean(item.syncedLyrics) || Boolean(item.plainLyrics) || Boolean(item.instrumental)),
        total: titleScore + artistScore + contentScore,
      };
    })
    .filter((x) => x.valid)
    .sort((a, b) => b.total - a.total);

  return scored[0]?.item ?? null;
}

interface AuddFindLyricsItem {
  artist?: string;
  title?: string;
  album?: string;
  lyrics?: string;
}

async function findLyricsWithAudd(query: string): Promise<AuddFindLyricsItem[]> {
  const token = process.env['AUDD_API_TOKEN']?.trim();
  if (!token || !query.trim()) return [];

  try {
    const params = new URLSearchParams({
      api_token: token,
      q: query.trim(),
    });
    const res = await fetch(`https://api.audd.io/findLyrics/?${params.toString()}`, {
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      status?: string;
      result?: AuddFindLyricsItem[];
    };
    if (data.status !== 'success' || !Array.isArray(data.result)) return [];
    return data.result;
  } catch {
    return [];
  }
}

async function fetchLyricsFromOvh(artist: string, title: string): Promise<string | null> {
  if (!artist || !title) return null;
  try {
    const ovhUrl = `https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`;
    const ovhRes = await fetch(ovhUrl, { signal: AbortSignal.timeout(5000) });
    if (!ovhRes.ok) return null;
    const ovhData = (await ovhRes.json()) as { lyrics?: string };
    return ovhData.lyrics && ovhData.lyrics.trim().length > 0 ? ovhData.lyrics.trim() : null;
  } catch {
    return null;
  }
}

async function fetchLyricsFromMusixmatch(artist: string, title: string): Promise<string | null> {
  const apiKey = process.env['MUSIXMATCH_API_KEY']?.trim();
  if (!apiKey || !artist || !title) return null;
  try {
    const params = new URLSearchParams({
      q_track: title,
      q_artist: artist,
      apikey: apiKey,
    });
    const res = await fetch(
      `https://api.musixmatch.com/ws/1.1/matcher.lyrics.get?${params.toString()}`,
      { signal: AbortSignal.timeout(6000) },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      message?: {
        header?: { status_code?: number };
        body?: { lyrics?: { lyrics_body?: string } };
      };
    };
    const bodyText = data.message?.body?.lyrics?.lyrics_body?.trim();
    return bodyText && bodyText.length > 0 ? bodyText : null;
  } catch {
    return null;
  }
}

async function fetchLyricsForTrack(
  title: string,
  artist: string,
  album?: string | null,
  durationSec?: number | null,
): Promise<LyricsResult> {
  const cacheKey = `${normalizeKey(artist)}::${normalizeKey(title)}`;
  const cached = lyricsCache.get(cacheKey);
  if (cached) return cached;

  const cleanTitle = cleanTitleForSearch(title) || title;
  const cleanArtist = cleanArtistForSearch(artist) || artist;

  // 1. Try LRCLIB exact /get, then relaxed /get without album/duration, then cleaned title/artist
  const exactLrc =
    (await fetchLrclibGet(title, artist, album, durationSec)) ??
    (album || durationSec ? await fetchLrclibGet(title, artist, null, null) : null) ??
    (cleanTitle !== title || cleanArtist !== artist
      ? await fetchLrclibGet(cleanTitle, cleanArtist, null, null)
      : null);

  if (exactLrc) {
    const result: LyricsResult = {
      syncedLyrics: exactLrc.syncedLyrics ?? null,
      plainLyrics: exactLrc.plainLyrics ?? null,
      syncedLines: parseLrc(exactLrc.syncedLyrics),
      instrumental: Boolean(exactLrc.instrumental),
      source: 'lrclib',
    };
    lyricsCache.set(cacheKey, result);
    return result;
  }

  // 2. Try LRCLIB structured search + broad query in parallel for cleaned variants
  const [structuredHits, broadHits] = await Promise.all([
    fetchLrclibStructuredSearch(cleanTitle, cleanArtist),
    fetchLrclibSearch(`${cleanTitle} ${cleanArtist}`),
  ]);
  const combinedLrc = [...structuredHits, ...broadHits];
  let bestLrc = pickBestLrclibMatch(combinedLrc, title, artist);

  // If still empty (e.g. featured artist name misled query), search by clean title alone and filter by artist
  if (!bestLrc && cleanTitle.length >= 3) {
    const titleOnlyHits = await fetchLrclibSearch(cleanTitle);
    bestLrc = pickBestLrclibMatch(titleOnlyHits, title, artist);
  }

  if (bestLrc && (bestLrc.syncedLyrics || bestLrc.plainLyrics || bestLrc.instrumental)) {
    const result: LyricsResult = {
      syncedLyrics: bestLrc.syncedLyrics ?? null,
      plainLyrics: bestLrc.plainLyrics ?? null,
      syncedLines: parseLrc(bestLrc.syncedLyrics),
      instrumental: Boolean(bestLrc.instrumental),
      source: 'lrclib',
    };
    lyricsCache.set(cacheKey, result);
    return result;
  }

  // 3. AudD findLyrics fallback (active automatically when AUDD_API_TOKEN is configured)
  const auddCandidates = await findLyricsWithAudd(`${cleanTitle} ${cleanArtist}`);
  const normCleanTitle = normalizeKey(cleanTitle);
  const normCleanArtist = normalizeKey(cleanArtist);
  const auddMatch = auddCandidates.find((item) => {
    if (!item.lyrics || !item.title || !item.artist) return false;
    const t = normalizeKey(cleanTitleForSearch(item.title));
    const a = normalizeKey(cleanArtistForSearch(item.artist));
    const titleOk = Boolean(
      t && normCleanTitle && (t === normCleanTitle || t.includes(normCleanTitle) || normCleanTitle.includes(t)),
    );
    const artistOk = Boolean(
      a && normCleanArtist && (a === normCleanArtist || a.includes(normCleanArtist) || normCleanArtist.includes(a)),
    );
    return titleOk && artistOk;
  });

  if (auddMatch?.lyrics) {
    const result: LyricsResult = {
      syncedLyrics: null,
      plainLyrics: auddMatch.lyrics.trim(),
      syncedLines: [],
      instrumental: false,
      source: 'audd',
    };
    lyricsCache.set(cacheKey, result);
    return result;
  }

  // 4. Fallback to lyrics.ovh (cleaned title first, then raw title if parentheses were meaningful)
  const ovhLyrics =
    (await fetchLyricsFromOvh(cleanArtist, cleanTitle)) ??
    (cleanTitle !== title ? await fetchLyricsFromOvh(cleanArtist, title) : null);

  if (ovhLyrics) {
    const result: LyricsResult = {
      syncedLyrics: null,
      plainLyrics: ovhLyrics,
      syncedLines: [],
      instrumental: false,
      source: 'lyrics.ovh',
    };
    lyricsCache.set(cacheKey, result);
    return result;
  }

  // 5. Optional Musixmatch API fallback
  const mxLyrics = await fetchLyricsFromMusixmatch(cleanArtist, cleanTitle);
  if (mxLyrics) {
    const result: LyricsResult = {
      syncedLyrics: null,
      plainLyrics: mxLyrics,
      syncedLines: [],
      instrumental: false,
      source: 'musixmatch',
    };
    lyricsCache.set(cacheKey, result);
    return result;
  }

  const emptyResult: LyricsResult = {
    syncedLyrics: null,
    plainLyrics: null,
    syncedLines: [],
    instrumental: false,
    source: 'none',
  };
  return emptyResult;
}

interface AuddResponse {
  status?: string;
  error?: { error_code?: number; error_message?: string };
  result?: {
    artist?: string;
    title?: string;
    album?: string;
    release_date?: string;
    timecode?: string;
    apple_music?: {
      url?: string;
      previews?: Array<{ url?: string }>;
      artwork?: { url?: string };
      durationInMillis?: number;
      genreNames?: string[];
      isrc?: string;
    };
    spotify?: {
      external_ids?: { isrc?: string };
      duration_ms?: number;
      album?: { images?: Array<{ url?: string }> };
    };
    lyrics?: {
      lyrics?: string;
    };
  } | null;
}

async function recognizeWithAudd(
  audioBuffer: Buffer,
  mimeType: string,
): Promise<{
  identified: boolean;
  title?: string;
  artist?: string;
  album?: string | null;
  isrc?: string | null;
  releaseYear?: string | null;
  durationSec?: number | null;
  artworkUrl?: string | null;
  previewUrl?: string | null;
  appleMusicUrl?: string | null;
  genre?: string | null;
  approximatePositionSec?: number | null;
  auddLyrics?: string | null;
} | null> {
  const token = process.env.AUDD_API_TOKEN;
  if (!token) return null;

  const form = new FormData();
  form.append('api_token', token);
  form.append('return', 'apple_music,spotify,lyrics');
  const ext = mimeType.includes('mp4') ? 'm4a' : mimeType.includes('wav') ? 'wav' : 'webm';
  form.append('file', new Blob([new Uint8Array(audioBuffer)], { type: mimeType }), `sample.${ext}`);

  const res = await fetch('https://api.audd.io/', {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as AuddResponse;
  if (data.status !== 'success' || !data.result?.title || !data.result?.artist) {
    return { identified: false };
  }

  const r = data.result;
  const appleArtwork = r.apple_music?.artwork?.url
    ? r.apple_music.artwork.url.replace('{w}', '600').replace('{h}', '600')
    : null;
  const spotifyArtwork = r.spotify?.album?.images?.[0]?.url ?? null;

  return {
    identified: true,
    title: r.title,
    artist: r.artist,
    album: r.album ?? null,
    isrc: r.apple_music?.isrc ?? r.spotify?.external_ids?.isrc ?? null,
    releaseYear: r.release_date ? r.release_date.slice(0, 4) : null,
    durationSec: r.apple_music?.durationInMillis
      ? Math.round(r.apple_music.durationInMillis / 1000)
      : r.spotify?.duration_ms
        ? Math.round(r.spotify.duration_ms / 1000)
        : null,
    artworkUrl: appleArtwork ?? spotifyArtwork,
    previewUrl: r.apple_music?.previews?.[0]?.url ?? null,
    appleMusicUrl: r.apple_music?.url ?? null,
    genre: r.apple_music?.genreNames?.[0] ?? null,
    approximatePositionSec: parseTimecodeToSec(r.timecode),
    auddLyrics: r.lyrics?.lyrics ?? null,
  };
}

interface GeminiRecognitionJson {
  identified: boolean;
  title?: string;
  artist?: string;
  album?: string | null;
  heardLyrics?: string | null;
  confidence?: 'high' | 'medium' | 'low';
  approximatePositionSec?: number | null;
  reason?: string;
}

async function recognizeWithGemini(
  audioBase64: string,
  mimeType: string,
): Promise<GeminiRecognitionJson> {
  const ai = getAiClient();
  const cleanMimeType = mimeType.split(';')[0].trim() || 'audio/webm';

  const interaction = await ai.interactions.create({
    model: 'gemini-4-hydrogen',
    store: false,
    system_instruction:
      'You are an expert music identification assistant. You listen carefully to short microphone audio clips (music playing from speakers, live singing, or humming). Only mark identified=true when you genuinely recognize a real song or clear melodic/lyrical match. Never invent a random song if the clip is silent or unintelligible.',
    input: [
      {
        type: 'audio',
        mime_type: cleanMimeType,
        data: audioBase64,
      },
      {
        type: 'text',
        text: 'Analyze this microphone audio recording. Identify the song if audible (music, vocals, or humming). Extract any lyrics phrase you heard in heardLyrics. If the audio is silent, too noisy, or you cannot identify any song, return identified: false and explain briefly in Italian in reason (e.g. "Audio troppo silenzioso o disturbato per riconoscere il brano.").',
      },
    ],
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          identified: {
            type: 'boolean',
            description: 'True if a real song was identified from the audio clip.',
          },
          title: {
            type: 'string',
            description: 'Official song title if identified.',
          },
          artist: {
            type: 'string',
            description: 'Primary recording artist if identified.',
          },
          album: {
            type: 'string',
            description: 'Album title if known, or empty string.',
          },
          heardLyrics: {
            type: 'string',
            description: 'Short snippet of lyrics heard in the clip, if any.',
          },
          confidence: {
            type: 'string',
            enum: ['high', 'medium', 'low'],
            description: 'Confidence level of the song match.',
          },
          approximatePositionSec: {
            type: 'number',
            description: 'Estimated playback position in seconds within the song if clear, or -1 if unknown.',
          },
          reason: {
            type: 'string',
            description: 'Brief Italian explanation when identified is false.',
          },
        },
        required: ['identified'],
      },
    },
  });

  const rawText = interaction.output_text?.trim() ?? '{}';
  const parsed = JSON.parse(rawText) as GeminiRecognitionJson;
  return parsed;
}

const SPOTIFY_AUTHORIZE_URL = 'https://accounts.spotify.com/authorize';
const SPOTIFY_TOKEN_URL = 'https://accounts.spotify.com/api/token';
const SPOTIFY_SCOPE =
  'user-read-playback-state user-modify-playback-state user-read-currently-playing';

const BASE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/',
};

const STATE_COOKIE_BASE = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/auth/callback',
};

function getSpotifyCredentials(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env['SPOTIFY_CLIENT_ID']?.trim();
  const clientSecret = process.env['SPOTIFY_CLIENT_SECRET']?.trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

async function getValidSpotifyAccessToken(sessionId: string | undefined): Promise<string | null> {
  if (!sessionId) return null;
  const entry = getSessionEntry(sessionId);
  if (!entry) return null;

  if (Date.now() < entry.tokenExpiresAt - 30_000) {
    return entry.accessToken;
  }

  const creds = getSpotifyCredentials();
  if (!creds || !entry.refreshToken) {
    return entry.accessToken;
  }

  try {
    const basicAuth = Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString('base64');
    const refreshRes = await fetch(SPOTIFY_TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: entry.refreshToken,
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (!refreshRes.ok) {
      return null;
    }

    const tokenData = (await refreshRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };

    if (!tokenData.access_token) return null;

    saveSessionToken(
      sessionId,
      tokenData.access_token,
      tokenData.refresh_token ?? entry.refreshToken,
      tokenData.expires_in ?? 3600,
    );
    return tokenData.access_token;
  } catch {
    return null;
  }
}

interface SpotifyPlayerApiResponse {
  is_playing?: boolean;
  progress_ms?: number | null;
  device?: {
    name?: string;
    is_active?: boolean;
  };
  item?: {
    name?: string;
    uri?: string;
    duration_ms?: number;
    artists?: Array<{ name?: string }>;
    album?: { name?: string };
  } | null;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '10mb' }));
  app.use(cookieParser());

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      auddConfigured: Boolean(process.env['AUDD_API_TOKEN']),
      spotifyConfigured: Boolean(getSpotifyCredentials()),
    });
  });

  // Spotify OAuth 2.0 routes
  app.get('/api/auth/url', (_req, res) => {
    const creds = getSpotifyCredentials();
    if (!creds) {
      res.status(500).json({
        error:
          'SPOTIFY_CLIENT_ID e SPOTIFY_CLIENT_SECRET non sono configurati in Settings > Secrets.',
      });
      return;
    }

    const { state, nonce } = createOAuthState();
    res.cookie(STATE_COOKIE_NAME, nonce, {
      ...STATE_COOKIE_BASE,
      maxAge: 10 * 60 * 1000,
    });

    const params = new URLSearchParams({
      client_id: creds.clientId,
      redirect_uri: getRedirectUri('/auth/callback'),
      response_type: 'code',
      scope: SPOTIFY_SCOPE,
      state,
      show_dialog: 'false',
    });

    res.json({ url: `${SPOTIFY_AUTHORIZE_URL}?${params.toString()}` });
  });

  app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
    const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
    const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

    res.clearCookie(STATE_COOKIE_NAME, STATE_COOKIE_BASE);

    if (error || !code || !consumeOAuthState(state, stateNonce)) {
      res
        .status(400)
        .type('html')
        .send(renderOAuthCallbackHtml(false, error || 'Stato OAuth non valido o scaduto'));
      return;
    }

    const creds = getSpotifyCredentials();
    if (!creds) {
      res
        .status(500)
        .type('html')
        .send(renderOAuthCallbackHtml(false, 'Credenziali Spotify mancanti sul server'));
      return;
    }

    try {
      const basicAuth = Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString('base64');
      const tokenResp = await fetch(SPOTIFY_TOKEN_URL, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basicAuth}`,
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: getRedirectUri('/auth/callback'),
        }),
        signal: AbortSignal.timeout(10000),
      });

      const tokenData = (await tokenResp.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        error?: string;
        error_description?: string;
      };

      if (!tokenResp.ok || !tokenData.access_token) {
        throw new Error(tokenData.error_description || tokenData.error || 'Token exchange failed');
      }

      const sessionId = crypto.randomBytes(32).toString('hex');
      saveSessionToken(
        sessionId,
        tokenData.access_token,
        tokenData.refresh_token,
        tokenData.expires_in ?? 3600,
      );

      res.cookie(SESSION_COOKIE_NAME, sessionId, {
        ...BASE_COOKIE_OPTIONS,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
      res.type('html').send(renderOAuthCallbackHtml(true));
    } catch (err) {
      console.error('Spotify OAuth callback error:', err);
      res
        .status(500)
        .type('html')
        .send(renderOAuthCallbackHtml(false, 'Scambio token Spotify non riuscito'));
    }
  });

  app.get('/api/auth/status', async (req, res) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const token = await getValidSpotifyAccessToken(sid);
    res.json({
      connected: Boolean(token),
      configured: Boolean(getSpotifyCredentials()),
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ error: 'Origine non autorizzata' });
      return;
    }
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    deleteSessionToken(sid);
    res.clearCookie(SESSION_COOKIE_NAME, BASE_COOKIE_OPTIONS);
    res.json({ ok: true });
  });

  app.get('/api/spotify/player', async (req, res) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const token = await getValidSpotifyAccessToken(sid);
    if (!token) {
      res.status(401).json({ error: 'Account Spotify non connesso.' });
      return;
    }

    try {
      const spRes = await fetch('https://api.spotify.com/v1/me/player', {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5000),
      });

      if (spRes.status === 204) {
        res.json({ active: false });
        return;
      }

      if (spRes.status === 401) {
        deleteSessionToken(sid);
        res.clearCookie(SESSION_COOKIE_NAME, BASE_COOKIE_OPTIONS);
        res.status(401).json({ error: 'Sessione Spotify scaduta. Riconnetti il tuo account.' });
        return;
      }

      if (!spRes.ok) {
        res.status(spRes.status).json({ error: 'Impossibile leggere lo stato di Spotify.' });
        return;
      }

      const data = (await spRes.json()) as SpotifyPlayerApiResponse;
      res.json({
        active: Boolean(data.item),
        isPlaying: Boolean(data.is_playing),
        progressMs: typeof data.progress_ms === 'number' ? data.progress_ms : 0,
        durationMs: typeof data.item?.duration_ms === 'number' ? data.item.duration_ms : 0,
        trackName: data.item?.name ?? null,
        artistName:
          data.item?.artists?.map((a) => a.name).filter(Boolean).join(', ') ?? null,
        albumName: data.item?.album?.name ?? null,
        uri: data.item?.uri ?? null,
        deviceName: data.device?.name ?? null,
      });
    } catch {
      res.status(500).json({ error: 'Errore di comunicazione con Spotify.' });
    }
  });

  app.post('/api/spotify/control', async (req, res) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ error: 'Origine non autorizzata' });
      return;
    }

    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const token = await getValidSpotifyAccessToken(sid);
    if (!token) {
      res.status(401).json({ error: 'Account Spotify non connesso.' });
      return;
    }

    try {
      const body = req.body as {
        action?: unknown;
        positionMs?: unknown;
        title?: unknown;
        artist?: unknown;
      };
      const action = typeof body.action === 'string' ? body.action : '';
      const positionMs =
        typeof body.positionMs === 'number' && body.positionMs >= 0
          ? Math.round(body.positionMs)
          : undefined;
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const artist = typeof body.artist === 'string' ? body.artist.trim() : '';

      let spotifyRes: Response;

      if (action === 'pause') {
        spotifyRes = await fetch('https://api.spotify.com/v1/me/player/pause', {
          method: 'PUT',
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(5000),
        });
      } else if (action === 'seek') {
        const targetMs = positionMs ?? 0;
        spotifyRes = await fetch(
          `https://api.spotify.com/v1/me/player/seek?position_ms=${targetMs}`,
          {
            method: 'PUT',
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(5000),
          },
        );
      } else if (action === 'restart') {
        spotifyRes = await fetch('https://api.spotify.com/v1/me/player/seek?position_ms=0', {
          method: 'PUT',
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(5000),
        });
        if (spotifyRes.ok || spotifyRes.status === 204) {
          await fetch('https://api.spotify.com/v1/me/player/play', {
            method: 'PUT',
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(5000),
          });
        }
      } else if (action === 'play') {
        let playBody: Record<string, unknown> | undefined;

        if (title && artist) {
          const currentRes = await fetch('https://api.spotify.com/v1/me/player', {
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(4000),
          });
          let matchesCurrent = false;
          if (currentRes.status === 200) {
            const cur = (await currentRes.json()) as SpotifyPlayerApiResponse;
            const curTitle = normalizeKey(cur.item?.name ?? '');
            const wantedTitle = normalizeKey(title.replace(/\s*\(.*?\)\s*/g, ' '));
            if (curTitle && wantedTitle && (curTitle.includes(wantedTitle) || wantedTitle.includes(curTitle))) {
              matchesCurrent = true;
            }
          }

          if (!matchesCurrent) {
            const q = encodeURIComponent(`track:${title} artist:${artist}`);
            let searchRes = await fetch(
              `https://api.spotify.com/v1/search?q=${q}&type=track&limit=1`,
              {
                headers: { Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(5000),
              },
            );
            let searchJson = searchRes.ok
              ? ((await searchRes.json()) as { tracks?: { items?: Array<{ uri?: string }> } })
              : {};

            if (!searchJson.tracks?.items?.length) {
              searchRes = await fetch(
                `https://api.spotify.com/v1/search?q=${encodeURIComponent(`${title} ${artist}`)}&type=track&limit=1`,
                {
                  headers: { Authorization: `Bearer ${token}` },
                  signal: AbortSignal.timeout(5000),
                },
              );
              searchJson = searchRes.ok
                ? ((await searchRes.json()) as { tracks?: { items?: Array<{ uri?: string }> } })
                : {};
            }

            const matchedUri = searchJson.tracks?.items?.[0]?.uri;
            if (matchedUri) {
              playBody = {
                uris: [matchedUri],
                position_ms: positionMs ?? 0,
              };
            }
          } else if (positionMs !== undefined) {
            await fetch(`https://api.spotify.com/v1/me/player/seek?position_ms=${positionMs}`, {
              method: 'PUT',
              headers: { Authorization: `Bearer ${token}` },
              signal: AbortSignal.timeout(5000),
            });
          }
        }

        spotifyRes = await fetch('https://api.spotify.com/v1/me/player/play', {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${token}`,
            ...(playBody ? { 'Content-Type': 'application/json' } : {}),
          },
          body: playBody ? JSON.stringify(playBody) : undefined,
          signal: AbortSignal.timeout(5000),
        });
      } else {
        res.status(400).json({ error: 'Azione non supportata.' });
        return;
      }

      if (spotifyRes.status === 204 || spotifyRes.ok) {
        res.json({ ok: true });
        return;
      }

      if (spotifyRes.status === 403) {
        res.status(403).json({
          error:
            'Il controllo remoto da app richiede Spotify Premium. Puoi comunque premere Play, Pausa o Riavvia su Spotify: il testo in Onda ti seguirà in automatico!',
        });
        return;
      }

      if (spotifyRes.status === 404) {
        res.status(404).json({
          error:
            'Nessun player Spotify attivo trovato. Apri Spotify sul dispositivo e avvia un brano una prima volta.',
        });
        return;
      }

      res.status(spotifyRes.status).json({
        error: 'Comando Spotify non riuscito al momento.',
      });
    } catch {
      res.status(500).json({ error: 'Errore nel controllo del player Spotify.' });
    }
  });

  // Safe same-origin proxy for Apple/iTunes 30s audio previews so Web Audio vocal control works cleanly
  app.get('/api/audio-proxy', async (req, res) => {
    const rawUrl = typeof req.query['url'] === 'string' ? req.query['url'] : '';
    try {
      const parsed = new URL(rawUrl);
      const allowedHost = /^([a-z0-9-]+\.)*(itunes\.apple\.com|mzstatic\.com)$/i.test(
        parsed.hostname,
      );
      if (parsed.protocol !== 'https:' || !allowedHost) {
        res.status(400).json({ error: 'URL audio non consentito.' });
        return;
      }

      const upstream = await fetch(parsed.toString(), { signal: AbortSignal.timeout(10000) });
      if (!upstream.ok) {
        res.status(upstream.status).end();
        return;
      }

      const contentType = upstream.headers.get('content-type') || 'audio/mp4';
      const arrayBuf = await upstream.arrayBuffer();
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(Buffer.from(arrayBuf));
    } catch {
      res.status(500).json({ error: 'Errore nel caricamento anteprima audio.' });
    }
  });

  app.post('/api/recognize', async (req, res) => {
    try {
      const body = req.body as { audioBase64?: unknown; mimeType?: unknown };
      if (typeof body.audioBase64 !== 'string' || body.audioBase64.length < 100) {
        res.status(400).json({
          error: 'Campione audio mancante o troppo breve. Riprova a registrare.',
        });
        return;
      }
      const mimeType =
        typeof body.mimeType === 'string' && body.mimeType.startsWith('audio/')
          ? body.mimeType
          : 'audio/webm';

      const audioBuffer = Buffer.from(body.audioBase64, 'base64');
      if (audioBuffer.byteLength < 1000) {
        res.status(400).json({
          error: 'Registrazione audio vuota. Verifica il microfono e riprova.',
        });
        return;
      }

      // 1. Optional AudD fingerprinting if configured
      if (process.env.AUDD_API_TOKEN) {
        const auddMatch = await recognizeWithAudd(audioBuffer, mimeType);
        if (auddMatch?.identified && auddMatch.title && auddMatch.artist) {
          const itunesMatches = await fetchItunesMatches(
            `${auddMatch.title} ${auddMatch.artist}`,
            3,
          );
          const itunesTop = itunesMatches[0];
          const lyrics = await fetchLyricsForTrack(
            auddMatch.title,
            auddMatch.artist,
            auddMatch.album ?? itunesTop?.album,
            auddMatch.durationSec ?? itunesTop?.durationSec,
          );
          if (lyrics.source === 'none' && auddMatch.auddLyrics) {
            lyrics.plainLyrics = auddMatch.auddLyrics;
            lyrics.source = 'audd';
          }

          const track: RecognizedTrack = {
            id:
              itunesTop?.id ??
              `${normalizeKey(auddMatch.artist)}-${normalizeKey(auddMatch.title)}`,
            title: auddMatch.title,
            artist: auddMatch.artist,
            album: auddMatch.album ?? itunesTop?.album ?? null,
            durationSec: auddMatch.durationSec ?? itunesTop?.durationSec ?? null,
            releaseYear: auddMatch.releaseYear ?? itunesTop?.releaseYear ?? null,
            genre: auddMatch.genre ?? itunesTop?.genre ?? null,
            isrc: auddMatch.isrc ?? null,
            artworkUrl: auddMatch.artworkUrl ?? itunesTop?.artworkUrl ?? null,
            previewUrl: auddMatch.previewUrl ?? itunesTop?.previewUrl ?? null,
            appleMusicUrl: auddMatch.appleMusicUrl ?? itunesTop?.appleMusicUrl ?? null,
            lyrics,
            recognitionSource: 'audd',
            confidence: 'high',
            approximatePositionSec: auddMatch.approximatePositionSec ?? null,
          };

          res.json({ identified: true, track });
          return;
        }
      }

      // 2. Gemini Multimodal Audio Recognition
      const geminiMatch = await recognizeWithGemini(body.audioBase64, mimeType);

      if (!geminiMatch.identified || !geminiMatch.title || !geminiMatch.artist) {
        // If Gemini heard lyrics even if unsure, search LRCLIB by heardLyrics
        if (geminiMatch.heardLyrics && geminiMatch.heardLyrics.trim().length >= 10) {
          const lrcFallback = await fetchLrclibSearch(geminiMatch.heardLyrics.trim());
          const firstHit = lrcFallback[0];
          if (firstHit?.trackName && firstHit?.artistName) {
            const itunesMatches = await fetchItunesMatches(
              `${firstHit.trackName} ${firstHit.artistName}`,
              2,
            );
            const itunesTop = itunesMatches[0];
            const lyrics = await fetchLyricsForTrack(
              firstHit.trackName,
              firstHit.artistName,
              firstHit.albumName ?? itunesTop?.album,
              firstHit.duration ?? itunesTop?.durationSec,
            );

            const track: RecognizedTrack = {
              id:
                itunesTop?.id ??
                `${normalizeKey(firstHit.artistName)}-${normalizeKey(firstHit.trackName)}`,
              title: itunesTop?.title ?? firstHit.trackName,
              artist: itunesTop?.artist ?? firstHit.artistName,
              album: itunesTop?.album ?? firstHit.albumName ?? null,
              durationSec: itunesTop?.durationSec ?? (firstHit.duration ? Math.round(firstHit.duration) : null),
              releaseYear: itunesTop?.releaseYear ?? null,
              genre: itunesTop?.genre ?? null,
              isrc: null,
              artworkUrl: itunesTop?.artworkUrl ?? null,
              previewUrl: itunesTop?.previewUrl ?? null,
              appleMusicUrl: itunesTop?.appleMusicUrl ?? null,
              lyrics,
              recognitionSource: 'gemini',
              confidence: 'medium',
              heardLyrics: geminiMatch.heardLyrics,
              approximatePositionSec: null,
            };
            res.json({ identified: true, track });
            return;
          }
        }

        res.json({
          identified: false,
          heardLyrics: geminiMatch.heardLyrics ?? null,
          reason:
            geminiMatch.reason ||
            'Non siamo riusciti a identificare il brano. Avvicina il dispositivo alla fonte audio oppure cerca per titolo.',
        });
        return;
      }

      // Enrich Gemini match with iTunes catalog + LRCLIB synced lyrics
      const [itunesMatches, lyrics] = await Promise.all([
        fetchItunesMatches(`${geminiMatch.title} ${geminiMatch.artist}`, 3),
        fetchLyricsForTrack(geminiMatch.title, geminiMatch.artist, geminiMatch.album ?? null, null),
      ]);

      const itunesTop = itunesMatches[0];
      const finalTitle = itunesTop?.title ?? geminiMatch.title;
      const finalArtist = itunesTop?.artist ?? geminiMatch.artist;

      // If iTunes corrected spelling/title and initial lyrics search missed, try once more with canonical title
      const finalLyrics =
        lyrics.source === 'none' && itunesTop
          ? await fetchLyricsForTrack(
              finalTitle,
              finalArtist,
              itunesTop.album,
              itunesTop.durationSec,
            )
          : lyrics;

      const approxSec =
        typeof geminiMatch.approximatePositionSec === 'number' &&
        geminiMatch.approximatePositionSec >= 0
          ? geminiMatch.approximatePositionSec
          : null;

      const track: RecognizedTrack = {
        id: itunesTop?.id ?? `${normalizeKey(finalArtist)}-${normalizeKey(finalTitle)}`,
        title: finalTitle,
        artist: finalArtist,
        album: itunesTop?.album ?? (geminiMatch.album || null),
        durationSec: itunesTop?.durationSec ?? null,
        releaseYear: itunesTop?.releaseYear ?? null,
        genre: itunesTop?.genre ?? null,
        isrc: null,
        artworkUrl: itunesTop?.artworkUrl ?? null,
        previewUrl: itunesTop?.previewUrl ?? null,
        appleMusicUrl: itunesTop?.appleMusicUrl ?? null,
        lyrics: finalLyrics,
        recognitionSource: 'gemini',
        confidence: geminiMatch.confidence ?? 'medium',
        heardLyrics: geminiMatch.heardLyrics ?? null,
        approximatePositionSec: approxSec,
      };

      res.json({ identified: true, track });
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg === 'MISSING_GEMINI_API_KEY') {
        res.status(503).json({
          error:
            'Chiave Gemini non configurata. Imposta GEMINI_API_KEY in Settings > Secrets oppure usa la ricerca testuale.',
        });
        return;
      }
      if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
        res.status(429).json({
          error:
            'Limite di richieste raggiunto al momento. Riprova tra qualche secondo o usa la ricerca per titolo.',
        });
        return;
      }
      if (msg.includes('403') || msg.includes('PERMISSION_DENIED') || msg.includes('API_KEY_INVALID')) {
        res.status(403).json({
          error:
            'Chiave API Gemini non valida o non autorizzata. Verifica GEMINI_API_KEY in Settings > Secrets.',
        });
        return;
      }
      res.status(500).json({
        error: 'Errore durante l’analisi audio. Riprova o cerca manualmente il brano.',
      });
    }
  });

  app.get('/api/search', async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (q.length < 2) {
        res.json({ results: [] });
        return;
      }

      const cacheKey = normalizeKey(q);
      const cached = searchCache.get(cacheKey);
      if (cached) {
        res.json({ results: cached });
        return;
      }

      const [itunesResults, lrclibResults, auddSearchResults] = await Promise.all([
        fetchItunesMatches(q, 10),
        fetchLrclibSearch(q),
        process.env['AUDD_API_TOKEN'] ? findLyricsWithAudd(q) : Promise.resolve([]),
      ]);

      const lrclibMap = new Map<string, LrclibTrack>();
      for (const lrc of lrclibResults) {
        if (!lrc.trackName || !lrc.artistName) continue;
        const rawKey = `${normalizeKey(lrc.artistName)}::${normalizeKey(lrc.trackName)}`;
        const cleanKey = `${normalizeKey(cleanArtistForSearch(lrc.artistName))}::${normalizeKey(cleanTitleForSearch(lrc.trackName))}`;
        for (const k of [rawKey, cleanKey]) {
          const existing = lrclibMap.get(k);
          if (!existing || (!existing.syncedLyrics && lrc.syncedLyrics)) {
            lrclibMap.set(k, lrc);
          }
        }
      }

      const auddKeySet = new Set<string>();
      for (const a of auddSearchResults) {
        if (!a.title || !a.artist || !a.lyrics) continue;
        auddKeySet.add(
          `${normalizeKey(cleanArtistForSearch(a.artist))}::${normalizeKey(cleanTitleForSearch(a.title))}`,
        );
      }

      const seen = new Set<string>();
      const merged: SearchResultItem[] = [];

      for (const item of itunesResults) {
        const rawKey = `${normalizeKey(item.artist)}::${normalizeKey(item.title)}`;
        const cleanKey = `${normalizeKey(cleanArtistForSearch(item.artist))}::${normalizeKey(cleanTitleForSearch(item.title))}`;
        if (seen.has(rawKey)) continue;
        seen.add(rawKey);
        const lrcMatch = lrclibMap.get(rawKey) ?? lrclibMap.get(cleanKey);
        const hasAudd = auddKeySet.has(cleanKey);
        merged.push({
          ...item,
          hasSyncedLyrics: Boolean(lrcMatch?.syncedLyrics),
          hasPlainLyrics: Boolean(lrcMatch?.plainLyrics || lrcMatch?.syncedLyrics || hasAudd),
        });
      }

      // Add top LRCLIB hits not found in iTunes (useful for lyric snippet searches!)
      for (const lrc of lrclibResults.slice(0, 6)) {
        if (!lrc.trackName || !lrc.artistName) continue;
        const key = `${normalizeKey(lrc.artistName)}::${normalizeKey(lrc.trackName)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push({
          id: `lrc-${lrc.id ?? key}`,
          title: lrc.trackName,
          artist: lrc.artistName,
          album: lrc.albumName ?? null,
          durationSec: lrc.duration ? Math.round(lrc.duration) : null,
          releaseYear: null,
          genre: null,
          isrc: null,
          artworkUrl: null,
          previewUrl: null,
          appleMusicUrl: null,
          hasSyncedLyrics: Boolean(lrc.syncedLyrics),
          hasPlainLyrics: Boolean(lrc.plainLyrics || lrc.syncedLyrics),
        });
      }

      // Add AudD findLyrics hits not already listed (great for Italian songs & lyric fragments!)
      for (const auddHit of auddSearchResults.slice(0, 5)) {
        if (!auddHit.title || !auddHit.artist) continue;
        const key = `${normalizeKey(auddHit.artist)}::${normalizeKey(auddHit.title)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push({
          id: `audd-${key}`,
          title: auddHit.title,
          artist: auddHit.artist,
          album: auddHit.album ?? null,
          durationSec: null,
          releaseYear: null,
          genre: null,
          isrc: null,
          artworkUrl: null,
          previewUrl: null,
          appleMusicUrl: null,
          hasSyncedLyrics: false,
          hasPlainLyrics: Boolean(auddHit.lyrics),
        });
      }

      searchCache.set(cacheKey, merged);
      res.json({ results: merged });
    } catch {
      res.status(500).json({ error: 'Ricerca momentaneamente non disponibile.' });
    }
  });

  app.get('/api/lyrics', async (req, res) => {
    try {
      const title = typeof req.query.title === 'string' ? req.query.title.trim() : '';
      const artist = typeof req.query.artist === 'string' ? req.query.artist.trim() : '';
      const album = typeof req.query.album === 'string' ? req.query.album.trim() : null;
      const durationParam = typeof req.query.duration === 'string' ? Number(req.query.duration) : null;

      if (!title || !artist) {
        res.status(400).json({ error: 'Titolo e artista sono obbligatori.' });
        return;
      }

      const lyrics = await fetchLyricsForTrack(
        title,
        artist,
        album,
        durationParam && !Number.isNaN(durationParam) ? durationParam : null,
      );

      res.json({ lyrics });
    } catch {
      res.status(500).json({ error: 'Impossibile recuperare il testo al momento.' });
    }
  });

  app.post('/api/sync-position', async (req, res) => {
    try {
      const body = req.body as {
        audioBase64?: unknown;
        mimeType?: unknown;
        title?: unknown;
        artist?: unknown;
        syncedLines?: unknown;
      };

      if (typeof body.audioBase64 !== 'string' || body.audioBase64.length < 100) {
        res.status(400).json({ error: 'Campione audio mancante o troppo breve.' });
        return;
      }

      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const artist = typeof body.artist === 'string' ? body.artist.trim() : '';
      const mimeType =
        typeof body.mimeType === 'string' && body.mimeType.startsWith('audio/')
          ? body.mimeType
          : 'audio/webm';

      const rawLines = Array.isArray(body.syncedLines)
        ? (body.syncedLines as SyncedLyricLine[]).filter(
            (l) => typeof l?.timeSec === 'number' && typeof l?.text === 'string',
          )
        : [];

      if (!title || !artist || rawLines.length === 0) {
        res.status(400).json({ error: 'Dati del brano o testo sincronizzato non validi.' });
        return;
      }

      const audioBuffer = Buffer.from(body.audioBase64, 'base64');

      // 1. Optional AudD fingerprinting for exact timecode
      if (process.env.AUDD_API_TOKEN) {
        const auddMatch = await recognizeWithAudd(audioBuffer, mimeType);
        if (
          auddMatch?.identified &&
          typeof auddMatch.approximatePositionSec === 'number' &&
          auddMatch.approximatePositionSec >= 0
        ) {
          res.json({
            matched: true,
            positionSec: auddMatch.approximatePositionSec,
            source: 'audd',
          });
          return;
        }
      }

      // 2. Gemini Multimodal Lyrics Position Alignment
      const ai = getAiClient();
      const cleanMimeType = mimeType.split(';')[0].trim() || 'audio/webm';
      const formattedLyrics = rawLines
        .filter((l) => l.text.trim().length > 0)
        .slice(0, 180)
        .map((l) => `[${l.timeSec.toFixed(1)}s] ${l.text.trim()}`)
        .join('\n');

      const interaction = await ai.interactions.create({
        model: 'gemini-4-hydrogen',
        store: false,
        system_instruction:
          'You synchronize karaoke lyrics to a short live microphone recording. Listen closely to the audio clip and match the words/melody being sung at the end of the clip against the timestamped lyrics provided. Only return matched=true when you genuinely hear matching vocals or clear musical position.',
        input: [
          {
            type: 'audio',
            mime_type: cleanMimeType,
            data: body.audioBase64,
          },
          {
            type: 'text',
            text: `Song: "${title}" by ${artist}.\n\nTimestamped lyrics:\n${formattedLyrics}\n\nListen to this short clip and identify the exact playback position in seconds (positionSec) corresponding to the END of the audio clip. Return matched: true, positionSec, and matchedLineText. If the audio is silent, noise-only, or cannot be aligned to the lyrics, set matched: false and explain briefly in Italian in reason.`,
          },
        ],
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              matched: { type: 'boolean' },
              positionSec: { type: 'number' },
              matchedLineText: { type: 'string' },
              reason: { type: 'string' },
            },
            required: ['matched'],
          },
        },
      });

      const parsed = JSON.parse(interaction.output_text?.trim() ?? '{}') as {
        matched?: boolean;
        positionSec?: number;
        matchedLineText?: string;
        reason?: string;
      };

      if (!parsed.matched || typeof parsed.positionSec !== 'number' || parsed.positionSec < 0) {
        res.json({
          matched: false,
          reason:
            parsed.reason ||
            'Non siamo riusciti a rilevare il punto esatto del brano. Avvicina il microfono o tocca il verso corrente.',
        });
        return;
      }

      res.json({
        matched: true,
        positionSec: parsed.positionSec,
        matchedLineText: parsed.matchedLineText ?? null,
        source: 'gemini',
      });
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg === 'MISSING_GEMINI_API_KEY') {
        res.status(503).json({
          error: 'Chiave Gemini non configurata in Settings > Secrets.',
        });
        return;
      }
      if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
        res.status(429).json({
          error: 'Limite di richieste raggiunto. Riprova tra qualche secondo.',
        });
        return;
      }
      res.status(500).json({
        error: 'Errore durante la sincronizzazione automatica. Riprova.',
      });
    }
  });

  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    if (process.env.DISABLE_HMR === undefined) {
      process.env.DISABLE_HMR = 'true';
    }
    const { createServer: createViteServer } = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
        hmr: hmrDisabled ? false : { server: httpServer },
        watch: hmrDisabled ? null : undefined,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);

    app.get('/{*splat}', async (req, res, next) => {
      if (req.originalUrl.startsWith('/api')) {
        next();
        return;
      }
      try {
        const indexPath = path.resolve(__dirname, 'index.html');
        let template = fs.readFileSync(indexPath, 'utf-8');
        template = await vite.transformIndexHtml(req.originalUrl, template);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(template);
      } catch (e) {
        vite.ssrFixStacktrace(e as Error);
        next(e);
      }
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Onda server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
