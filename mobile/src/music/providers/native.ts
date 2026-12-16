import { coreRequest } from '../core';
import { initializeEngine } from '../native-engine';
import { ensureRequestActive } from '../http';
import type { ArtistDetail, Collection, Feed, MusicProvider, NativeProviderId, Track } from '../types';

/** Original Rust MusicApi, including librespot spclient for every Spotify operation. */
export class NativeProvider implements MusicProvider {
  constructor(readonly id: NativeProviderId) {}
  private async call<T>(method: string, values: Record<string, unknown> = {}, signal?: AbortSignal) {
    ensureRequestActive(signal);
    await initializeEngine();
    const result = await coreRequest<T>({ op: 'provider', provider: this.id, method, ...values });
    ensureRequestActive(signal);
    return result;
  }
  home(signal?: AbortSignal) { return this.call<Feed>('home', {}, signal); }
  search(query: string, signal?: AbortSignal) { return this.call<Feed>('search', { query }, signal); }
  library(signal?: AbortSignal) { return this.call<Feed>('library', {}, signal); }
  collection(item: Collection, signal?: AbortSignal) { return this.call<Track[]>('collection', { id: item.remoteId, kind: item.kind }, signal); }
  artist(remoteId: string, signal?: AbortSignal) { return this.call<ArtistDetail>('artist', { id: remoteId }, signal); }
  setSaved(track: Track, saved: boolean) { return this.call<void>('favorite', { id: track.remoteId, saved }); }
  async source(): Promise<string> { throw new Error('native-engine-required'); }
  createPlaylist(name: string) { return this.call<Collection>('create-playlist', { name }); }
  addTracks(item: Collection, tracks: Track[]) { return this.call<void>('add-tracks', { id: item.remoteId, ids: tracks.map(track => track.remoteId) }); }
  renamePlaylist(item: Collection, name: string) { return this.call<void>('rename-playlist', { id: item.remoteId, name }); }
  deletePlaylist(item: Collection) { return this.call<void>('delete-playlist', { id: item.remoteId }); }
  radio(track: Track) { return this.call<Track[]>('radio', { id: track.remoteId }); }
}
