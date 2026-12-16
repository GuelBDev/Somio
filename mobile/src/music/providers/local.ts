import * as db from '../database';
import type { Collection, Feed, MusicProvider, Track } from '../types';

export class LocalProvider implements MusicProvider {
  readonly id = 'local' as const;
  async home(): Promise<Feed> {
    const tracks = (await db.savedTracks()).filter(track => track.provider === 'local');
    const albums = new Map<string, Collection>();
    const artists = new Map<string, Collection>();
    for (const track of tracks) {
      const albumKey = JSON.stringify([track.album, track.artist]);
      const albumId = `local:album:${encodeURIComponent(albumKey)}`;
      const album = albums.get(albumId);
      if (album) album.count = (album.count || 0) + 1;
      else albums.set(albumId, { id: albumId, remoteId: albumKey, kind: 'album', provider: 'local', title: track.album, subtitle: track.artist, cover: track.cover, count: 1 });
      const artistId = `local:artist:${encodeURIComponent(track.artist)}`;
      const artist = artists.get(artistId);
      if (artist) artist.count = (artist.count || 0) + 1;
      else artists.set(artistId, { id: artistId, remoteId: track.artist, kind: 'artist', provider: 'local', title: track.artist, cover: track.cover, count: 1 });
    }
    return { tracks, collections: [...await db.localPlaylists(), ...albums.values(), ...artists.values()] };
  }
  async library() { return this.home(); }
  async search(query: string) {
    const feed = await this.home();
    const normalize = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase();
    const term = normalize(query);
    return { tracks: feed.tracks.filter(track => normalize(`${track.title} ${track.artist} ${track.album}`).includes(term)), collections: feed.collections.filter(item => normalize(item.title).includes(term)) };
  }
  async collection(item: Collection) {
    if (item.kind === 'playlist') return db.playlistTracks(item.id);
    const tracks = (await this.home()).tracks;
    if (item.kind === 'artist') return tracks.filter(track => track.artist === item.remoteId);
    const [album, artist] = JSON.parse(item.remoteId || '[]') as string[];
    return tracks.filter(track => track.album === album && track.artist === artist);
  }
  async setSaved(track: Track, saved: boolean) { await db.saveFavorite(track, saved); }
  async source(track: Track) {
    const uri = track.downloadedUri || track.uri;
    if (!uri) throw new Error('playback-error');
    return uri;
  }
}
