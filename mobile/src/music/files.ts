import * as Crypto from 'expo-crypto';
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { requireOptionalNativeModule } from 'expo';
import { t } from '../i18n';
import * as db from './database';
import { provider } from './providers';
import type { Track } from './types';
import { isNativeProvider } from './types';
import { coreRequest } from './core';
import { initializeEngine } from './native-engine';

type Metadata = { title?: string; artist?: string; album?: string; duration?: number; cover?: string };
const native = requireOptionalNativeModule<{ readAudioMetadata(uri: string): Promise<Metadata> }>('SonoraSession');

function musicDirectory() {
  const directory = new Directory(Paths.document, 'music');
  directory.create({ intermediates: true, idempotent: true });
  return directory;
}

/** Copies imported audio out of the system picker's cache so it survives app restarts. */
export async function importAudio(): Promise<Track[]> {
  const result = await DocumentPicker.getDocumentAsync({ type: ['audio/*', 'application/ogg'], multiple: true, copyToCacheDirectory: true });
  if (result.canceled) return [];
  const tracks: Track[] = [];
  const directory = musicDirectory();
  for (const asset of result.assets) {
    const id = Crypto.randomUUID();
    const suffix = asset.name.match(/\.[a-z0-9]{1,6}$/i)?.[0] || '.audio';
    const target = new File(directory, `${id}${suffix}`);
    new File(asset.uri).copy(target);
    const metadata = await native?.readAudioMetadata(target.uri).catch(() => null);
    const title = asset.name.replace(/\.[^.]+$/, '');
    const parts = title.split(' - ');
    tracks.push({ id: `local:${id}`, provider: 'local', remoteId: id, title: metadata?.title || (parts.length > 1 ? parts.slice(1).join(' - ') : title), artist: metadata?.artist || (parts.length > 1 ? parts[0] : t('unknown-artist')), album: metadata?.album || t('unknown-album'), duration: metadata?.duration || 0, cover: metadata?.cover, uri: target.uri });
  }
  await db.remember(tracks, true);
  return tracks;
}

export async function addAudioUrl(input: string): Promise<Track> {
  const url = new URL(input.trim());
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('url-invalid');
  const id = Crypto.randomUUID();
  const track: Track = { id: `local:${id}`, provider: 'local', remoteId: id, title: decodeURIComponent(url.pathname.split('/').pop() || t('audio-url-title')), artist: url.hostname, album: t('audio-url-title'), duration: 0, uri: url.toString() };
  await db.remember([track], true);
  return track;
}

/** Downloads only unprotected files from the listener's own Subsonic server. */
export async function downloadTrack(track: Track): Promise<Track> {
  if (isNativeProvider(track.provider)) {
    await initializeEngine();
    const result = await coreRequest<{ downloaded: boolean }>({ op: 'download', provider: track.provider, id: track.remoteId });
    if (!result.downloaded) throw new Error('download-failed');
    const updated = { ...track, nativeDownloaded: true };
    await db.remember([updated]); return updated;
  }
  if (track.provider !== 'subsonic') throw new Error('unsupported-download');
  const source = await (await provider(track.provider)).source({ ...track, downloadedUri: undefined });
  const target = new File(musicDirectory(), `${Crypto.randomUUID()}.audio`);
  try {
    await File.downloadFileAsync(source, target);
    const updated = { ...track, downloadedUri: target.uri };
    await db.remember([updated]);
    return updated;
  } catch (error) {
    if (target.exists) target.delete();
    throw error;
  }
}

export async function removeAudio(track: Track, onlyDownload = false) {
  if (track.nativeDownloaded && isNativeProvider(track.provider)) {
    await coreRequest({ op: 'download', provider: track.provider, id: track.remoteId, discard: true });
  }
  const uri = track.downloadedUri || (!onlyDownload ? track.uri : undefined);
  if (uri?.startsWith(new Directory(Paths.document, 'music').uri + '/')) {
    const file = new File(uri);
    if (file.exists) file.delete();
  }
  if (onlyDownload) {
    const updated = { ...track, downloadedUri: undefined, nativeDownloaded: undefined };
    // Deliberately clear a download without remember's merge of the previous file URI.
    await (await db.database()).runAsync('UPDATE tracks SET data=? WHERE id=?', JSON.stringify(db.sanitizeTrack(updated)), track.id);
  } else await db.removeTrack(track.id);
}
