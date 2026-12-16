import { youtubeAccessToken } from '../../auth/supabase';
import type { Collection, Feed, Track } from '../types';

const endpoint = 'https://www.googleapis.com/youtube/v3/';

type ApiItem = Record<string, unknown>;

function record(value: unknown): ApiItem {
  return value && typeof value === 'object' ? value as ApiItem : {};
}
function list(value: unknown): ApiItem[] { return Array.isArray(value) ? value.map(record) : []; }
function text(value: unknown) { return typeof value === 'string' ? value : ''; }
function cover(value: unknown) {
  const thumbnails = record(record(value).thumbnails);
  for (const size of ['maxres', 'standard', 'high', 'medium', 'default']) {
    const url = text(record(thumbnails[size]).url);
    if (/^https:\/\//i.test(url)) return url;
  }
  return undefined;
}
function seconds(value: string) {
  const match = value.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  return match ? Number(match[1] || 0) * 3600 + Number(match[2] || 0) * 60 + Number(match[3] || 0) : 0;
}
export function parseYouTubeVideo(item: ApiItem): Track | null {
  const snippet = record(item.snippet);
  const id = text(record(item.id).videoId) || text(record(snippet.resourceId).videoId) || text(record(item.contentDetails).videoId) || text(item.id);
  const title = text(snippet.title);
  if (!id || !title) return null;
  return {
    id: `youtube:${id}`, remoteId: id, provider: 'youtube', title,
    artist: text(snippet.channelTitle) || 'YouTube Music', album: 'YouTube',
    duration: seconds(text(record(item.contentDetails).duration)), cover: cover(snippet),
  };
}
function collectionFromPlaylist(item: ApiItem): Collection | null {
  const id = text(item.id) || text(record(item.contentDetails).playlistId);
  const snippet = record(item.snippet);
  const title = text(snippet.title);
  if (!id || !title) return null;
  return {
    id: `youtube:${id}`, remoteId: `VL${id}`, provider: 'youtube', kind: 'playlist', title,
    subtitle: text(snippet.channelTitle) || 'YouTube Music', count: Number(record(item.contentDetails).itemCount) || undefined,
    cover: cover(snippet),
  };
}

/** Reads music videos and playlists through the user's official YouTube Data API grant. */
export async function youtubeDataRequest(resource: string, params: Record<string, string>) {
  const token = await youtubeAccessToken();
  if (!token) throw new Error('youtube-auth-required');
  const url = new URL(resource, endpoint);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (response.status === 401) throw new Error('youtube-auth-expired');
  if (!response.ok) throw new Error('youtube-api-error');
  return await response.json() as ApiItem;
}

/** Returns music videos trending in Brazil as the signed-in listener's YouTube home feed. */
export async function youtubeDataHome(): Promise<Feed> {
  const data = await youtubeDataRequest('videos', {
    part: 'snippet,contentDetails', chart: 'mostPopular', videoCategoryId: '10', regionCode: 'BR', maxResults: '30',
  });
  return { tracks: list(data.items).map(parseYouTubeVideo).filter((item): item is Track => !!item), collections: [] };
}

/** Searches YouTube music videos and playlist cards with the listener's authorized Google token. */
export async function youtubeDataSearch(query: string): Promise<Feed> {
  const data = await youtubeDataRequest('search', {
    part: 'snippet', type: 'video', videoCategoryId: '10', videoEmbeddable: 'true',
    regionCode: 'BR', maxResults: '25', q: query.trim().slice(0, 120),
  });
  return { tracks: list(data.items).map(parseYouTubeVideo).filter((item): item is Track => !!item), collections: [] };
}

/** Lists the listener's YouTube playlists and liked videos using the granted read-only scope. */
export async function youtubeDataLibrary(): Promise<Feed> {
  const [playlists, likes] = await Promise.all([
    youtubeDataRequest('playlists', { part: 'snippet,contentDetails', mine: 'true', maxResults: '50' }),
    youtubeDataRequest('videos', { part: 'snippet,contentDetails', myRating: 'like', maxResults: '50' }),
  ]);
  return {
    tracks: list(likes.items).map(parseYouTubeVideo).filter((item): item is Track => !!item).map(item => ({ ...item, saved: true })),
    collections: list(playlists.items).map(collectionFromPlaylist).filter((item): item is Collection => !!item),
  };
}

/** Loads one user's playlist through the official API; artists are searched by channel ID. */
export async function youtubeDataCollection(item: Collection): Promise<Track[]> {
  if (item.kind === 'playlist') {
    const playlistId = (item.remoteId || '').replace(/^VL/, '');
    if (!playlistId) throw new Error('url-invalid');
    const data = await youtubeDataRequest('playlistItems', {
      part: 'snippet,contentDetails', playlistId, maxResults: '50',
    });
    return list(data.items).map(parseYouTubeVideo).filter((track): track is Track => !!track);
  }
  if (item.kind === 'artist' && item.remoteId) {
    const data = await youtubeDataRequest('search', {
      part: 'snippet', type: 'video', channelId: item.remoteId, videoCategoryId: '10',
      videoEmbeddable: 'true', maxResults: '25', order: 'viewCount', q: 'music',
    });
    return list(data.items).map(parseYouTubeVideo).filter((track): track is Track => !!track);
  }
  throw new Error('provider-unavailable');
}
