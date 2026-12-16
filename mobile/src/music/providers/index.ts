import type { MusicProvider, ProviderId } from '../types';
import { getSubsonic } from '../session';
import { LocalProvider } from './local';
import { SubsonicProvider } from './subsonic';
import { YouTubeProvider } from './youtube';
import { NativeProvider } from './native';
import { isNativeProvider } from '../types';

const local = new LocalProvider();
const youtube = new YouTubeProvider();

export async function provider(id: ProviderId): Promise<MusicProvider> {
  if (isNativeProvider(id)) return new NativeProvider(id);
  if (id === 'youtube') return youtube;
  if (id === 'local') return local;
  const credentials = await getSubsonic();
  if (!credentials) throw new Error('login-required');
  return new SubsonicProvider(credentials);
}

export async function hydrateTrack<T extends { provider: ProviderId; cover?: string; albumId?: string; remoteId: string }>(track: T): Promise<T> {
  if (track.provider !== 'subsonic') return track;
  const credentials = await getSubsonic();
  if (!credentials) return track;
  return { ...track, cover: new SubsonicProvider(credentials).url('getCoverArt', { id: track.albumId || track.remoteId, size: 600 }) };
}
