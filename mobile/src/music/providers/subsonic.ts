import * as Crypto from 'expo-crypto';
import { t } from '../../i18n';
import { array, object, requestJson, string, type Json } from '../http';
import type { Collection, Feed, MusicProvider, SubsonicCredentials, Track } from '../types';

export class SubsonicProvider implements MusicProvider {
  readonly id = 'subsonic' as const;
  constructor(readonly credentials: SubsonicCredentials) {}

  static async authenticate(server: string, username: string, password: string) {
    const url = new URL(server.trim());
    if (url.protocol !== 'https:' || url.username || url.password || !username.trim()) throw new Error('insecure-server');
    const salt = Array.from(Crypto.getRandomBytes(16), byte => byte.toString(16).padStart(2, '0')).join('');
    const token = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.MD5, password + salt);
    const provider = new SubsonicProvider({ server: url.toString().replace(/\/$/, ''), username: username.trim(), salt, token });
    await provider.call('ping');
    return provider;
  }

  /** Signed URLs are short lived values; they are never written to the metadata database. */
  url(endpoint: string, parameters: Record<string, string | number> = {}) {
    const { server, username, token, salt } = this.credentials;
    const query = new URLSearchParams({ u: username, t: token, s: salt, v: '1.16.1', c: 'sonora-mobile', f: 'json' });
    for (const [key, value] of Object.entries(parameters)) query.set(key, String(value));
    return `${server}/rest/${endpoint}.view?${query}`;
  }

  async call(endpoint: string, parameters: Record<string, string | number> = {}, signal?: AbortSignal): Promise<Json> {
    const raw = object(await requestJson(this.url(endpoint, parameters), { signal }));
    const response = object(raw['subsonic-response']);
    if (response.status !== 'ok') {
      const error = object(response.error);
      throw new Error(Number(error.code) === 40 ? 'session-expired' : 'provider-unavailable');
    }
    return response;
  }

  track(value: unknown): Track {
    const item = object(value);
    const remoteId = String(item.id);
    return {
      id: `subsonic:${remoteId}`, provider: 'subsonic', remoteId,
      title: string(item.title), artist: string(item.artist) || t('unknown-artist'),
      album: string(item.album) || t('unknown-album'), duration: Number(item.duration) || 0,
      albumId: string(item.albumId), artistId: string(item.artistId), saved: !!item.starred,
      cover: item.coverArt ? this.url('getCoverArt', { id: String(item.coverArt), size: 600 }) : undefined,
    };
  }

  collectionItem(value: unknown, kind: Collection['kind']): Collection {
    const item = object(value);
    return { id: `subsonic:${kind}:${item.id}`, remoteId: String(item.id), provider: 'subsonic', kind,
      title: string(item.name) || string(item.album), subtitle: string(item.artist), count: Number(item.songCount) || undefined,
      cover: item.coverArt ? this.url('getCoverArt', { id: String(item.coverArt), size: 600 }) : undefined };
  }

  async home(signal?: AbortSignal): Promise<Feed> {
    const [songs, albums] = await Promise.all([this.call('getRandomSongs', { size: 40 }, signal), this.call('getAlbumList2', { type: 'newest', size: 30 }, signal)]);
    return { tracks: array(object(songs.randomSongs).song).map(item => this.track(item)), collections: array(object(albums.albumList2).album).map(item => this.collectionItem(item, 'album')) };
  }

  async search(query: string, signal?: AbortSignal) {
    const response = object((await this.call('search3', { query, songCount: 100, albumCount: 30, artistCount: 20 }, signal)).searchResult3);
    return { tracks: array(response.song).map(item => this.track(item)), collections: [...array(response.album).map(item => this.collectionItem(item, 'album')), ...array(response.artist).map(item => this.collectionItem(item, 'artist'))] };
  }

  async library(signal?: AbortSignal): Promise<Feed> {
    const [saved, lists, songs] = await Promise.all([this.call('getStarred2', {}, signal), this.call('getPlaylists', {}, signal), this.call('search3', { query: '', songCount: 500, albumCount: 0, artistCount: 0 }, signal)]);
    const starred = object(saved.starred2);
    const tracks = array(object(songs.searchResult3).song).map(item => this.track(item));
    return { tracks, continuation: tracks.length === 500 ? '500' : undefined, collections: [...array(object(lists.playlists).playlist).map(item => this.collectionItem(item, 'playlist')), ...array(starred.album).map(item => this.collectionItem(item, 'album')), ...array(starred.artist).map(item => this.collectionItem(item, 'artist'))] };
  }

  async more(token: string, signal?: AbortSignal): Promise<Feed> {
    const offset = Number(token);
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('provider-unavailable');
    const songs = await this.call('search3', { query: '', songCount: 500, songOffset: offset, albumCount: 0, artistCount: 0 }, signal);
    const tracks = array(object(songs.searchResult3).song).map(item => this.track(item));
    return { tracks, collections: [], continuation: tracks.length === 500 ? String(offset + 500) : undefined };
  }

  async collection(item: Collection, signal?: AbortSignal): Promise<Track[]> {
    if (item.kind === 'artist') {
      const result = object((await this.call('getArtist', { id: item.remoteId! }, signal)).artist);
      const albums = array(result.album).slice(0, 8);
      const tracks: Track[] = [];
      // Sequential pages avoid a request storm against a personal music server.
      for (const album of albums) {
        tracks.push(...await this.collection(this.collectionItem(album, 'album'), signal));
        if (tracks.length >= 100) break;
      }
      return tracks.slice(0, 100);
    }
    const key = item.kind === 'album' ? 'album' : 'playlist';
    const response = object((await this.call(item.kind === 'album' ? 'getAlbum' : 'getPlaylist', { id: item.remoteId! }, signal))[key]);
    return array(response[item.kind === 'album' ? 'song' : 'entry']).map(value => this.track(value));
  }

  async setSaved(track: Track, saved: boolean) { await this.call(saved ? 'star' : 'unstar', { id: track.remoteId }); }
  async source(track: Track) { return track.downloadedUri || this.url('stream', { id: track.remoteId, format: 'raw' }); }
  async played(track: Track) { await this.call('scrobble', { id: track.remoteId, submission: 'true' }); }
  async createPlaylist(name: string, tracks: Track[]) {
    const params = new URLSearchParams();
    params.set('name', name);
    tracks.forEach(track => params.append('songId', track.remoteId));
    const response = object(await requestJson(this.url('createPlaylist') + '&' + params.toString()));
    const body = object(response['subsonic-response']);
    if (body.status !== 'ok') throw new Error('save-failed');
    return this.collectionItem(body.playlist, 'playlist');
  }
  async updatePlaylist(item: Collection, name: string) { await this.call('updatePlaylist', { playlistId: item.remoteId!, name }); }
  async deletePlaylist(item: Collection) { await this.call('deletePlaylist', { id: item.remoteId! }); }
  async addTracks(item: Collection, tracks: Track[]) {
    for (const track of tracks) await this.call('updatePlaylist', { playlistId: item.remoteId!, songIdToAdd: track.remoteId });
  }
}
