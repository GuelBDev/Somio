import { createContext, type PropsWithChildren, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import * as db from './music/database';
import { playback } from './music/playback';
import { hydrateTrack, provider } from './music/providers';
import { clearYouTube, getSubsonic, saveSubsonic, setYouTubeCookies, youtubeCookies } from './music/session';
import type { Collection, ProviderId, Track } from './music/types';
import { isNativeProvider, uniqueTracks } from './music/types';
import { nativeAccounts, signOutNative, type NativeAccount } from './music/native-engine';
import { reconcileAutomaticOffline } from './music/offline';
import { disconnectYouTubeAccount, youtubeAccessToken } from './auth/supabase';

type Store = {
  source: ProviderId; selectSource(id: ProviderId): void;
  ready: boolean; revision: number; refresh(): void;
  liked: string[]; favorites: Track[]; recent: Track[]; popular: Track[]; library: Track[]; playlists: Collection[];
  hasSubsonic: boolean; hasYouTube: boolean; error: string | null; clearError(): void;
  accounts: NativeAccount[];
  toggleLike(track: Track): Promise<void>;
  connectYouTube(value: string): Promise<void>;
  refreshSessions(): Promise<void>;
  syncTracks(tracks: Track[]): Promise<void>;
  disconnect(id: Exclude<ProviderId, 'local'>): Promise<void>;
};
const StoreContext = createContext<Store | null>(null);

export function AppStoreProvider({ children }: PropsWithChildren) {
  const [source, setSource] = useState<ProviderId>('youtube');
  const [ready, setReady] = useState(false);
  const [revision, setRevision] = useState(0);
  const [liked, setLiked] = useState<string[]>([]);
  const [favorites, setFavorites] = useState<Track[]>([]);
  const [recent, setRecent] = useState<Track[]>([]);
  const [popular, setPopular] = useState<Track[]>([]);
  const [library, setLibrary] = useState<Track[]>([]);
  const [playlists, setPlaylists] = useState<Collection[]>([]);
  const [hasSubsonic, setHasSubsonic] = useState(false);
  const [hasYouTube, setHasYouTube] = useState(false);
  const [accounts, setAccounts] = useState<NativeAccount[]>([]);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  const syncTracks = useCallback(async (tracks: Track[]) => {
    await db.remember(tracks, false, true);
    const [ids, favs, popularTracks, libraryTracks] = await Promise.all([db.favoriteIds(), db.savedTracks('favorites'), db.savedTracks('popular'), db.savedTracks()]);
    const [hydratedFavorites, hydratedPopular, hydratedLibrary] = await Promise.all([Promise.all(favs.map(item => hydrateTrack(item))), Promise.all(popularTracks.map(item => hydrateTrack(item))), Promise.all(libraryTracks.map(item => hydrateTrack(item)))]);
    setLiked(ids); setFavorites(uniqueTracks(hydratedFavorites)); setPopular(uniqueTracks(hydratedPopular)); setLibrary(uniqueTracks(hydratedLibrary));
  }, []);
  const refreshSessions = useCallback(async () => {
    const [server, cookies, youtubeToken, accounts] = await Promise.all([getSubsonic(), youtubeCookies(), youtubeAccessToken(), nativeAccounts().catch(() => [])]);
    setAccounts(accounts);
    setHasSubsonic(!!server);
    setHasYouTube(!!youtubeToken || /(?:^|;\s*)(?:SAPISID|__Secure-3PAPISID)=/.test(cookies));
  }, []);
  useEffect(() => {
    let active = true;
    void (async () => {
      await db.database();
      const stored = await db.preference<ProviderId>('source', 'youtube');
      await refreshSessions();
      await playback.initialize();
      if (active) { setSource(stored); setReady(true); }
    })().catch(() => { if (active) setError('save-failed'); });
    return () => { active = false; };
  }, [refreshSessions]);
  useEffect(() => {
    if (!ready) return;
    let active = true;
    void Promise.all([db.favoriteIds(), db.savedTracks('favorites'), db.savedTracks('history'), db.savedTracks('popular'), db.savedTracks(), db.localPlaylists()]).then(async ([ids, favs, history, mostPlayed, tracks, lists]) => {
      const hydrated = await Promise.all([favs, history, mostPlayed, tracks].map(items => Promise.all(items.map(item => hydrateTrack(item)))));
      if (!active) return;
      setLiked(ids); setFavorites(uniqueTracks(hydrated[0])); setRecent(uniqueTracks(hydrated[1])); setPopular(uniqueTracks(hydrated[2])); setLibrary(uniqueTracks(hydrated[3])); setPlaylists(lists);
    }).catch(() => { if (active) setError('save-failed'); });
    return () => { active = false; };
  }, [ready, revision]);
  useEffect(() => {
    if (ready) void reconcileAutomaticOffline(favorites, popular).then(changed => { if (changed) refresh(); });
  }, [ready, favorites, popular, refresh]);
  useEffect(() => {
    let previous = '';
    return playback.subscribe(() => {
      const state = playback.snapshot();
      const id = state.playing ? state.current?.id || '' : '';
      if (id && id !== previous) setTimeout(refresh, 800);
      previous = id;
    });
  }, [refresh]);
  const value = useMemo<Store>(() => ({
    source, ready, revision, refresh, liked, favorites, recent, popular, library, playlists, hasSubsonic, hasYouTube, accounts, error,
    clearError: () => setError(null), refreshSessions, syncTracks,
    selectSource: id => { setSource(id); void db.setPreference('source', id).catch(() => setError('save-failed')); },
    toggleLike: async track => {
      const saved = !liked.includes(track.id);
      await (await provider(track.provider)).setSaved(track, saved);
      await db.saveFavorite(track, saved);
      refresh();
    },
    connectYouTube: async cookies => { await setYouTubeCookies(cookies); await refreshSessions(); refresh(); },
    disconnect: async id => {
      if (playback.snapshot().queue.some(track => track.provider === id)) playback.stop();
      if (id === 'youtube') { await Promise.all([clearYouTube(), disconnectYouTubeAccount()]); } else if (isNativeProvider(id)) await signOutNative(id); else await saveSubsonic(null);
      await (await db.database()).runAsync('DELETE FROM tracks WHERE provider=?', id);
      await refreshSessions(); refresh();
      if (source === id) { setSource('local'); await db.setPreference('source', 'local'); }
    },
  }), [source, ready, revision, refresh, liked, favorites, recent, popular, library, playlists, hasSubsonic, hasYouTube, accounts, error, refreshSessions, syncTracks]);
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}
export function useAppStore() {
  const store = useContext(StoreContext);
  if (!store) throw new Error('useAppStore must be used inside AppStoreProvider');
  return store;
}
