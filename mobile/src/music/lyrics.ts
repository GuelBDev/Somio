import { requestJson, object, string } from './http';
import type { LyricsLine, Track } from './types';

/** Reads public lyrics metadata; an unavailable lyric never blocks audio playback. */
export async function lyrics(track: Track, signal?: AbortSignal): Promise<{ plain: string; lines: LyricsLine[] }> {
  const params = new URLSearchParams({ track_name: track.title, artist_name: track.artist });
  if (track.album && !track.album.includes('desconhecido')) params.set('album_name', track.album);
  if (track.duration) params.set('duration', String(Math.round(track.duration)));
  const row = object(await requestJson(`https://lrclib.net/api/get?${params}`, { signal }));
  const synced = string(row.syncedLyrics);
  const lines = synced.split('\n').flatMap(line => {
    const match = /^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/.exec(line);
    return match ? [{ time: Number(match[1]) * 60 + Number(match[2]), text: match[3] }] : [];
  });
  return { plain: string(row.plainLyrics), lines };
}
