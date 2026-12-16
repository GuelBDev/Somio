import * as SQLite from 'expo-sqlite';
import { sameRecording, uniqueTracks, type Collection, type Track } from './types';

let opening: Promise<SQLite.SQLiteDatabase> | undefined;

/** One connection with WAL; metadata stays on the device and writes use bound parameters. */
export function database() {
  opening ??= (async () => {
    const db = await SQLite.openDatabaseAsync('sonora-mobile.sqlite');
    await db.execAsync(`PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS tracks (id TEXT PRIMARY KEY, provider TEXT NOT NULL, data TEXT NOT NULL, saved INTEGER NOT NULL DEFAULT 0, local INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS history (id TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE, played_at INTEGER NOT NULL, play_count INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE IF NOT EXISTS playlists (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS playlist_tracks (playlist_id TEXT REFERENCES playlists(id) ON DELETE CASCADE, track_id TEXT REFERENCES tracks(id) ON DELETE CASCADE, position INTEGER NOT NULL, PRIMARY KEY(playlist_id, track_id));
      CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS tracks_provider ON tracks(provider);
      CREATE INDEX IF NOT EXISTS history_order ON history(played_at DESC);`);
    const historyColumns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(history)');
    if (!historyColumns.some(column => column.name === 'play_count')) {
      await db.execAsync('ALTER TABLE history ADD COLUMN play_count INTEGER NOT NULL DEFAULT 1');
    }
    return db;
  })();
  return opening;
}

export async function remember(tracks: Track[], local = false, authoritative = false) {
  if (!tracks.length) return;
  const db = await database();
  await db.withExclusiveTransactionAsync(async tx => {
    for (const track of tracks) {
      // A catalogue refresh must never overwrite the durable URI of a downloaded song.
      const previous = await tx.getFirstAsync<{ data: string }>('SELECT data FROM tracks WHERE id = ?', track.id);
      const old = previous ? JSON.parse(previous.data) as Track : undefined;
      const safe = sanitizeTrack({ ...track, downloadedUri: track.downloadedUri ?? old?.downloadedUri, nativeDownloaded: track.nativeDownloaded ?? old?.nativeDownloaded });
      await tx.runAsync('INSERT INTO tracks(id,provider,data,local,saved) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data, local=MAX(tracks.local,excluded.local), saved=CASE WHEN ? THEN excluded.saved ELSE tracks.saved END', track.id, track.provider, JSON.stringify(safe), local ? 1 : 0, authoritative && track.saved ? 1 : 0, authoritative && typeof track.saved === 'boolean' ? 1 : 0);
    }
  });
}

// Subsonic URLs contain signatures. They are generated from SecureStore at display/play time.
export function sanitizeTrack(track: Track): Track {
  return track.provider === 'subsonic' ? { ...track, uri: undefined, cover: undefined, saved: undefined } : { ...track, saved: undefined };
}

export async function savedTracks(filter: 'all' | 'favorites' | 'downloads' | 'history' | 'popular' = 'all'): Promise<Track[]> {
  const db = await database();
  const query = filter === 'history'
    ? 'SELECT tracks.data FROM tracks JOIN history ON history.id=tracks.id ORDER BY history.played_at DESC LIMIT 100'
    : filter === 'popular'
      ? 'SELECT tracks.data FROM tracks JOIN history ON history.id=tracks.id ORDER BY history.play_count DESC, history.played_at DESC LIMIT 25'
      : `SELECT data FROM tracks WHERE ${filter === 'favorites' ? 'saved=1' : filter === 'downloads' ? "(json_extract(data,'$.uri') LIKE 'file:%' OR json_extract(data,'$.downloadedUri') IS NOT NULL OR json_extract(data,'$.nativeDownloaded')=1)" : "(local=1 OR saved=1 OR json_extract(data,'$.nativeDownloaded')=1 OR json_extract(data,'$.downloadedUri') IS NOT NULL OR id IN (SELECT track_id FROM playlist_tracks))"} ORDER BY rowid DESC`;
  const rows = await db.getAllAsync<{ data: string }>(query);
  return rows.map(row => JSON.parse(row.data) as Track);
}

export async function favoriteIds() {
  return (await (await database()).getAllAsync<{ id: string }>('SELECT id FROM tracks WHERE saved=1')).map(row => row.id);
}
export async function saveFavorite(track: Track, saved: boolean) {
  await remember([track]);
  await (await database()).runAsync('UPDATE tracks SET saved=? WHERE id=?', saved ? 1 : 0, track.id);
}
export async function recordPlay(track: Track) {
  await remember([track]);
  const db = await database();
  await db.runAsync('INSERT INTO history(id,played_at,play_count) VALUES(?,?,1) ON CONFLICT(id) DO UPDATE SET played_at=excluded.played_at,play_count=history.play_count+1', track.id, Date.now());
  await db.runAsync('DELETE FROM history WHERE id IN (SELECT id FROM history ORDER BY played_at DESC LIMIT -1 OFFSET 100)');
}
export async function trackById(id: string): Promise<Track | null> {
  const row = await (await database()).getFirstAsync<{ data: string }>('SELECT data FROM tracks WHERE id=?', id);
  return row ? JSON.parse(row.data) as Track : null;
}
export async function localPlaylists(): Promise<Collection[]> {
  const rows = await (await database()).getAllAsync<{ id: string; name: string; count: number; cover: string | null }>(`SELECT p.id,p.name,COUNT(pt.track_id) AS count,(SELECT json_extract(t.data,'$.cover') FROM playlist_tracks cover_tracks JOIN tracks t ON t.id=cover_tracks.track_id WHERE cover_tracks.playlist_id=p.id AND (json_extract(t.data,'$.cover') LIKE 'https://%' OR json_extract(t.data,'$.cover') LIKE 'data:image/%;base64,%') ORDER BY cover_tracks.position LIMIT 1) AS cover FROM playlists p LEFT JOIN playlist_tracks pt ON pt.playlist_id=p.id GROUP BY p.id ORDER BY p.created_at DESC`);
  return rows.map(row => ({ id: row.id, provider: 'local', kind: 'playlist', title: row.name, count: row.count, cover: row.cover || undefined }));
}
export async function createPlaylist(name: string): Promise<string> {
  const id = `playlist:${Date.now()}:${Math.random().toString(36).slice(2)}`;
  await (await database()).runAsync('INSERT INTO playlists(id,name,created_at) VALUES(?,?,?)', id, name.trim().slice(0, 160), Date.now());
  return id;
}
export async function renamePlaylist(id: string, name: string) {
  await (await database()).runAsync('UPDATE playlists SET name=? WHERE id=?', name.trim().slice(0, 160), id);
}
export async function deletePlaylist(id: string) {
  await (await database()).runAsync('DELETE FROM playlists WHERE id=?', id);
}
export async function playlistTracks(id: string): Promise<Track[]> {
  const rows = await (await database()).getAllAsync<{ data: string }>('SELECT t.data FROM tracks t JOIN playlist_tracks pt ON t.id=pt.track_id WHERE pt.playlist_id=? ORDER BY pt.position', id);
  const tracks = rows.map(row => JSON.parse(row.data) as Track);
  const unique = uniqueTracks(tracks);
  if (unique.length !== tracks.length) {
    const keep = new Set(unique.map(track => track.id));
    const db = await database();
    for (const track of tracks) if (!keep.has(track.id)) await db.runAsync('DELETE FROM playlist_tracks WHERE playlist_id=? AND track_id=?', id, track.id);
  }
  return unique;
}
export async function addToPlaylist(id: string, tracks: Track[]) {
  const db = await database();
  const currentRows = await db.getAllAsync<{ data: string }>('SELECT t.data FROM tracks t JOIN playlist_tracks pt ON t.id=pt.track_id WHERE pt.playlist_id=?', id);
  const current = currentRows.map(row => JSON.parse(row.data) as Track);
  const additions = uniqueTracks(tracks).filter(track => !current.some(existing => sameRecording(existing, track)));
  if (!additions.length) return;
  await remember(additions);
  await db.withExclusiveTransactionAsync(async tx => {
    const row = await tx.getFirstAsync<{ last: number }>('SELECT COALESCE(MAX(position),-1) AS last FROM playlist_tracks WHERE playlist_id=?', id);
    for (let index = 0; index < additions.length; index++) await tx.runAsync('INSERT OR IGNORE INTO playlist_tracks(playlist_id,track_id,position) VALUES(?,?,?)', id, additions[index].id, (row?.last ?? -1) + index + 1);
  });
}
export async function removeFromPlaylist(id: string, trackId: string) {
  await (await database()).runAsync('DELETE FROM playlist_tracks WHERE playlist_id=? AND track_id=?', id, trackId);
}
export async function removeTrack(id: string) {
  await (await database()).runAsync('DELETE FROM tracks WHERE id=?', id);
}
export async function preference<T>(key: string, fallback: T): Promise<T> {
  const row = await (await database()).getFirstAsync<{ value: string }>('SELECT value FROM preferences WHERE key=?', key);
  if (!row) return fallback;
  try { return JSON.parse(row.value) as T; } catch { return fallback; }
}
export async function setPreference(key: string, value: unknown) {
  await (await database()).runAsync('INSERT INTO preferences(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value));
}
export async function clearHistory() { await (await database()).runAsync('DELETE FROM history'); }
