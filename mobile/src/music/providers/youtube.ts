import { t } from '../../i18n';
import { array, nodes, object, string, ensureRequestActive, type Json } from '../http';
import { coreRequest, resolveYouTube } from '../core';
import { youtubeAccessToken } from '../../auth/supabase';
import { youtubeCookies } from '../session';
import { youtubeDataCollection, youtubeDataHome, youtubeDataLibrary, youtubeDataSearch } from './youtube-data';
import type { ArtistDetail, Collection, Feed, MusicProvider, Track } from '../types';
import { uniqueTracks } from '../types';

const text = (value: unknown) => {
  const entry = object(value);
  return string(entry.simpleText) || array(entry.runs).map(run => string(object(run).text)).join('');
};
const image = (value: unknown): string | undefined => {
  // thumbnails is an array, so walk it directly rather than casting it to a record.
  let best = '';
  const visit = (item: unknown, depth = 0) => {
    if (depth > 12 || !item || typeof item !== 'object') return;
    if (Array.isArray(item)) { item.forEach(child => visit(child, depth + 1)); return; }
    const row = object(item);
    if (typeof row.url === 'string' && (row.width || row.height)) best = row.url;
    else Object.values(row).forEach(child => visit(child, depth + 1));
  };
  visit(value);
  return best || undefined;
};

function duration(value: string) {
  if (!/^\d+:\d+(?::\d+)?$/.test(value.trim())) return 0;
  return value.split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

export function parseYouTube(value: unknown): Feed {
  const tracks: Track[] = [];
  const collections: Collection[] = [];
  const rows = [...nodes(value, 'musicResponsiveListItemRenderer'), ...nodes(value, 'musicTwoRowItemRenderer')];
  for (const row of rows) {
    const columns = array(row.flexColumns).map(column => object(object(column).musicResponsiveListItemFlexColumnRenderer).text);
    const title = text(row.title) || text(columns[0]);
    if (!title) continue;
    const primary = row.title || columns[0];
    const primaryEndpoints = nodes(primary, 'watchEndpoint');
    const remoteId = string(object(row.playlistItemData).videoId) || string(primaryEndpoints[0]?.videoId) || string(object(object(row.navigationEndpoint).watchEndpoint).videoId);
    const subtitle = row.subtitle || columns[1];
    const runs = array(object(subtitle).runs).map(object);
    const artistRun = runs.find(run => string(object(object(run.navigationEndpoint).browseEndpoint).browseId).startsWith('UC'));
    const albumRun = runs.find(run => string(object(object(run.navigationEndpoint).browseEndpoint).browseId).startsWith('MPRE'));
    if (remoteId) {
      const durationText = [...runs, ...array(row.fixedColumns).flatMap(column => array(object(object(object(column).musicResponsiveListItemFixedColumnRenderer).text).runs).map(object))].map(run => string(run.text)).find(part => duration(part) > 0);
      const coverUrl = image(row.thumbnailRenderer || row.thumbnail) || (/^[A-Za-z0-9_-]{6,20}$/.test(remoteId) ? `https://i.ytimg.com/vi/${remoteId}/hqdefault.jpg` : undefined);
      tracks.push({ id: `youtube:${remoteId}`, provider: 'youtube', remoteId, title,
        artist: string(artistRun?.text) || text(subtitle).split(' • ')[0] || t('unknown-artist'),
        album: string(albumRun?.text) || t('unknown-album'), duration: duration(durationText || ''), cover: coverUrl,
        albumId: albumRun ? string(object(object(albumRun.navigationEndpoint).browseEndpoint).browseId) : undefined,
        artistId: artistRun ? string(object(object(artistRun.navigationEndpoint).browseEndpoint).browseId) : undefined });
    } else {
      const endpoint = object(object(row.navigationEndpoint).browseEndpoint);
      const browse = string(endpoint.browseId) || string(nodes(primary, 'browseEndpoint')[0]?.browseId);
      if (!browse || !/^(VL|MPRE|UC)/.test(browse)) continue;
      collections.push({ id: `youtube:${browse}`, remoteId: browse, provider: 'youtube', kind: browse.startsWith('UC') ? 'artist' : browse.startsWith('MPRE') ? 'album' : 'playlist', title, subtitle: text(subtitle), cover: image(row.thumbnailRenderer || row.thumbnail) });
    }
  }
  const next = nodes(value, 'nextContinuationData')[0];
  return { tracks: uniqueTracks(tracks), collections: Array.from(new Map(collections.map(item => [item.id, item])).values()), continuation: string(next?.continuation) || undefined };
}

export class YouTubeProvider implements MusicProvider {
  readonly id = 'youtube' as const;

  async call(endpoint: string, body: Json, signal?: AbortSignal) {
    ensureRequestActive(signal);
    const response = object(await coreRequest({ op: 'call', endpoint, body, cookies: await youtubeCookies() }));
    ensureRequestActive(signal);
    if (response.error) throw new Error('provider-unavailable');
    return response;
  }

  async home(signal?: AbortSignal): Promise<Feed> {
    if (await youtubeAccessToken()) return youtubeDataHome();
    return parseYouTube(await this.call('browse', { browseId: 'FEmusic_home' }, signal));
  }
  async search(query: string, signal?: AbortSignal) {
    if (await youtubeAccessToken()) return youtubeDataSearch(query);
    const results = await Promise.allSettled([
      this.call('search', { query, params: 'EgWKAQIIAQ%3D%3D' }, signal),
      this.call('search', { query, params: 'EgWKAQIYAQ%3D%3D' }, signal),
      this.call('search', { query, params: 'EgWKAQIoAQ%3D%3D' }, signal),
    ]);
    const feeds = results.map(result => result.status === 'fulfilled' ? parseYouTube(result.value) : null);
    // A shelf failure must not discard songs that already arrived. If the songs filter
    // is refused, the unfiltered search can still return usable music results.
    if (!feeds[0]) {
      try { feeds[0] = parseYouTube(await this.call('search', { query }, signal)); }
      catch (error) { if (!feeds.some(Boolean)) throw error; }
    }
    return { tracks: uniqueTracks(feeds.flatMap(feed => feed?.tracks || [])), collections: Array.from(new Map(feeds.flatMap(feed => feed?.collections || []).map(item => [item.id, item])).values()) };
  }
  async library(signal?: AbortSignal): Promise<Feed> {
    if (await youtubeAccessToken()) return youtubeDataLibrary();
    if (!(await youtubeCookies())) throw new Error('login-required');
    const [songs, playlists] = await Promise.all([this.call('browse', { browseId: 'VLLM' }, signal), this.call('browse', { browseId: 'FEmusic_liked_playlists' }, signal)]);
    const liked = parseYouTube(songs);
    return { tracks: liked.tracks.map(track => ({ ...track, saved: true })), collections: parseYouTube(playlists).collections, continuation: liked.continuation };
  }
  async more(token: string, signal?: AbortSignal) { return parseYouTube(await this.call('browse', { continuation: token }, signal)); }
  async artist(item: Collection, signal?: AbortSignal): Promise<ArtistDetail> {
    const page = parseYouTube(await this.call('browse', { browseId: item.remoteId! }, signal));
    return { name: item.title, cover: item.cover, tracks: page.tracks, albums: page.collections.filter(collection => collection.kind === 'album') };
  }
  async collection(item: Collection, signal?: AbortSignal): Promise<Track[]> {
    if (await youtubeAccessToken() && (item.kind === 'playlist' || item.kind === 'artist')) return youtubeDataCollection(item);
    let page = parseYouTube(await this.call('browse', { browseId: item.remoteId! }, signal));
    const tracks = [...page.tracks];
    const seen = new Set<string>();
    // Artist browse pages can span an entire discography. Keep the profile's initial popular
    // tracks bounded so one tap cannot allocate an unbounded catalogue on a mobile device.
    const maxPages = item.kind === 'artist' ? 1 : item.kind === 'album' ? 3 : 5;
    let pages = 1;
    while (item.kind !== 'artist' && pages < maxPages && tracks.length < 500 && page.continuation && !seen.has(page.continuation)) {
      seen.add(page.continuation);
      page = parseYouTube(await this.call('browse', { continuation: page.continuation }, signal));
      tracks.push(...page.tracks);
      pages++;
    }
    return uniqueTracks(tracks);
  }
  async setSaved(track: Track, saved: boolean) {
    if (!(await youtubeCookies())) return; // Guests keep favorites locally.
    await this.call(saved ? 'like/like' : 'like/removelike', { target: { videoId: track.remoteId } });
  }
  async source(track: Track) { return resolveYouTube(track.remoteId); }
  async createPlaylist(title: string, tracks: Track[]) {
    const response = await this.call('playlist/create', { title, privacyStatus: 'PRIVATE', videoIds: tracks.map(track => track.remoteId) });
    const id = string(response.playlistId);
    if (!id) throw new Error('save-failed');
    return { id: `youtube:VL${id}`, remoteId: `VL${id}`, provider: 'youtube', kind: 'playlist', title } satisfies Collection;
  }
  async addTracks(item: Collection, tracks: Track[]) {
    await this.call('browse/edit_playlist', { playlistId: item.remoteId!.replace(/^VL/, ''), actions: tracks.map(track => ({ action: 'ACTION_ADD_VIDEO', addedVideoId: track.remoteId })) });
  }
}
