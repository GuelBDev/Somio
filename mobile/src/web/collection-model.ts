import type { Collection, Track } from '../music/types';

export const FAVORITES_PLAYLIST_ID = 'somio:favorites';
const playlistNameLimit = 100;

/** Builds the built-in playlist that mirrors tracks the listener has favorited. */
export function favoritesPlaylist(tracks: Track[]): Collection {
  return {
    id: FAVORITES_PLAYLIST_ID,
    provider: 'local',
    kind: 'playlist',
    title: 'Músicas favoritas',
    subtitle: 'Somio',
    count: tracks.length,
    cover: collectionCover(tracks),
  };
}

/** Chooses the first cover URL that can be rendered safely in the hosted WebView. */
export function collectionCover(tracks: Track[]): string | undefined {
  return tracks.find(track => isRenderableCover(track.cover))?.cover;
}

/** Accepts HTTPS catalogue artwork and embedded image data, never arbitrary file URLs. */
export function isRenderableCover(value: string | undefined): value is string {
  if (!value) return false;
  if (/^https:\/\//i.test(value)) return true;
  return /^data:image\/(?:png|jpe?g|webp|gif|avif);base64,/i.test(value);
}

/** Converts a Spotify or YouTube Music playlist URL into a provider lookup. */
export function parsePlaylistLink(input: string): { provider: 'spotify' | 'youtube'; remoteId: string; title: string } {
  const value = input.trim();
  const spotifyUri = value.match(/^spotify:playlist:([A-Za-z0-9]+)$/);
  if (spotifyUri) return { provider: 'spotify', remoteId: spotifyUri[1], title: 'Playlist do Spotify' };

  let url: URL;
  try { url = new URL(value); } catch { throw new Error('url-invalid'); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('url-invalid');

  const host = url.hostname.toLowerCase();
  if (host === 'open.spotify.com' || host === 'spotify.com' || host === 'www.spotify.com') {
    const playlist = url.pathname.match(/^\/playlist\/([A-Za-z0-9]+)/);
    if (playlist) return { provider: 'spotify', remoteId: playlist[1], title: 'Playlist do Spotify' };
  }
  if (host === 'music.youtube.com' || host === 'youtube.com' || host === 'www.youtube.com') {
    const id = url.searchParams.get('list');
    if (id && /^[A-Za-z0-9_-]{8,160}$/.test(id)) {
      return { provider: 'youtube', remoteId: id.startsWith('VL') ? id : `VL${id}`, title: 'Playlist do YouTube Music' };
    }
  }
  throw new Error('url-invalid');
}

/** Trims a playlist title and applies the same visible limit in the create and rename flows. */
export function normalizePlaylistName(input: string): string {
  const name = input.trim();
  if (!name) throw new Error('url-invalid');
  return name.slice(0, playlistNameLimit);
}
