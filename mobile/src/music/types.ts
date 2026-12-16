export type NativeProviderId = 'spotify' | 'deezer' | 'tidal' | 'apple';
export type ProviderId = 'local' | 'subsonic' | 'youtube' | NativeProviderId;
export const nativeProviders: NativeProviderId[] = ['spotify', 'deezer', 'tidal', 'apple'];
export const isNativeProvider = (id: ProviderId): id is NativeProviderId => nativeProviders.includes(id as NativeProviderId);

export type Track = {
  id: string;
  provider: ProviderId;
  remoteId: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  cover?: string;
  uri?: string;
  downloadedUri?: string;
  albumId?: string;
  artistId?: string;
  saved?: boolean;
  nativeDownloaded?: boolean;
  playable?: boolean;
  tasteTags?: string[];
};

export type Collection = {
  id: string;
  remoteId?: string;
  provider: ProviderId;
  kind: 'album' | 'playlist' | 'artist';
  title: string;
  subtitle?: string;
  cover?: string;
  count?: number;
};

export type SearchResult = { tracks: Track[]; collections: Collection[] };
export type Feed = SearchResult & { title?: string; continuation?: string };
export type ArtistDetail = {
  name: string;
  cover?: string;
  biography?: string;
  monthlyListeners?: number;
  tracks: Track[];
  albums: Collection[];
};
export type SubsonicCredentials = { server: string; username: string; token: string; salt: string };
export type LyricsLine = { time: number; text: string };

export interface MusicProvider {
  id: ProviderId;
  home(signal?: AbortSignal): Promise<Feed>;
  search(query: string, signal?: AbortSignal): Promise<SearchResult>;
  collection(item: Collection, signal?: AbortSignal): Promise<Track[]>;
  library(signal?: AbortSignal): Promise<Feed>;
  setSaved(track: Track, saved: boolean): Promise<void>;
  source(track: Track): Promise<string>;
  more?(token: string, signal?: AbortSignal): Promise<Feed>;
}

export const trackId = (provider: ProviderId, remoteId: string) => `${provider}:${remoteId}`;

export function uniqueTracks(tracks: Track[]): Track[] {
  const result: Track[] = [];
  const identities = new Map<string, number[]>();
  const ids = new Set<string>();
  for (const track of tracks) {
    if (ids.has(track.id)) continue;
    ids.add(track.id);
    const key = recordingKey(track);
    const matches = identities.get(key) || [];
    const duplicateIndex = matches.find(index => sameRecording(result[index], track));
    if (duplicateIndex !== undefined) {
      if (trackRank(track) > trackRank(result[duplicateIndex])) result[duplicateIndex] = track;
      continue;
    }
    identities.set(key, [...matches, result.length]);
    result.push(track);
  }
  return result;
}

export function sameRecording(first: Track, second: Track): boolean {
  if (first.id === second.id) return true;
  if (recordingKey(first) !== recordingKey(second)) return false;
  return first.duration > 0 && second.duration > 0
    ? Math.abs(first.duration - second.duration) <= 4
    : first.duration === 0 && second.duration === 0;
}

function recordingKey(track: Track) {
  const primaryArtist = track.artist.split(/\s+(?:feat(?:uring)?|ft)\.?\s+/i)[0].split(/\s*[,;&]\s*/)[0];
  const normalize = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase().replace(/[^\p{Letter}\p{Number}]+/gu, ' ').trim();
  const title = track.title.split(/\s+(?:feat(?:uring)?|ft)\.?\s+/i)[0];
  const normalizedTitle = normalize(title);
  const normalizedArtist = normalize(primaryArtist);
  return normalizedTitle && normalizedArtist ? `${normalizedTitle}\u0000${normalizedArtist}` : track.id;
}

function trackRank(track: Track) {
  return (track.downloadedUri || track.nativeDownloaded || track.uri?.startsWith('file:') ? 100 : 0)
    + (track.saved ? 20 : 0) + (track.playable === false ? 0 : 1);
}

export function uniqueCollections(collections: Collection[]): Collection[] {
  const seen = new Set<string>();
  return collections.filter(item => {
    const normalize = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase().replace(/[^\p{Letter}\p{Number}]+/gu, ' ').trim();
    const key = `${item.kind}\u0000${normalize(item.title)}\u0000${item.kind === 'album' ? normalize(item.subtitle || '') : item.kind === 'playlist' ? item.provider : ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
