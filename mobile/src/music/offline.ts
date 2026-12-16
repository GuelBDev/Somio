import { downloadTrack, removeAudio } from './files';
import * as db from './database';
import type { Track } from './types';
import { isNativeProvider, uniqueTracks } from './types';

const automaticLimit = 25;
let queued: Promise<boolean> = Promise.resolve(false);

function canKeepOffline(track: Track) {
  return track.provider === 'subsonic' || isNativeProvider(track.provider) && track.provider !== 'apple';
}

/** Keeps a small, device-only offline set for favorites and the most-played tracks. */
export function reconcileAutomaticOffline(favorites: Track[], popular: Track[]) {
  queued = queued.then(async () => {
    let changed = false;
    const candidates = uniqueTracks([...favorites, ...popular]).filter(canKeepOffline).slice(0, automaticLimit);
    const wanted = new Set(candidates.map(track => track.id));
    const previous = await db.preference<string[]>('automatic-offline', []);
    const managed = new Set(previous);

    for (const id of previous) {
      if (wanted.has(id)) continue;
      const stale = await db.trackById(id);
      if (stale && (stale.nativeDownloaded || stale.downloadedUri)) {
        try { await removeAudio(stale, true); changed = true; } catch { continue; }
      }
      managed.delete(id);
    }

    for (const track of candidates) {
      const stored = await db.trackById(track.id);
      if (track.nativeDownloaded || track.downloadedUri || stored?.nativeDownloaded || stored?.downloadedUri) continue;
      try {
        await downloadTrack(track);
        managed.add(track.id);
        changed = true;
      } catch {
        // A disconnected account or a provider without an offline entitlement can retry later.
      }
    }
    await db.setPreference('automatic-offline', [...managed].filter(id => wanted.has(id)));
    return changed;
  }).catch(() => false);
  return queued;
}
