import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, BackHandler, Linking, Platform, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import * as db from '../music/database';
import { coreRequest } from '../music/core';
import { importAudio, downloadTrack, removeAudio } from '../music/files';
import { initializeEngine } from '../music/native-engine';
import { playback } from '../music/playback';
import { provider } from '../music/providers';
import { NativeProvider } from '../music/providers/native';
import { SubsonicProvider } from '../music/providers/subsonic';
import { YouTubeProvider } from '../music/providers/youtube';
import { saveSubsonic } from '../music/session';
import { nativeProviders, uniqueCollections, uniqueTracks, type Collection, type Feed, type NativeProviderId, type ProviderId, type Track } from '../music/types';
import { useAppStore } from '../store';
import { FAVORITES_PLAYLIST_ID, favoritesPlaylist, normalizePlaylistName, parsePlaylistLink } from './collection-model';
import { siteHtml } from './site';
import { connectYouTubeWithGoogle, remoteTasteProfile, saveTasteProfile, signInWithEmail, signInWithGoogle, signOutOfSomio, signUpWithEmail, somioAccountSnapshot } from '../auth/supabase';
import { makeTasteProfile, radioQueue, rankForTaste, tasteSearchTerms, type TasteProfile } from '../music/recommendations';

const bundledBaseUrl = 'https://somio.local/';
const hostedSiteUrl = process.env.EXPO_PUBLIC_SOMIO_SITE_URL?.trim().replace(/\/+$/, '') ?? '';
const hostedOrigin = (() => {
  try {
    const url = new URL(hostedSiteUrl);
    return url.protocol === 'https:' && url.hostname.endsWith('.vercel.app') && url.pathname === '/' && !url.search && !url.hash
      ? url.origin
      : null;
  } catch {
    return null;
  }
})();
const validErrors = new Set([
  'login-required', 'premium-required', 'session-expired', 'provider-unavailable', 'unsupported-download',
  'download-failed', 'cookie-invalid', 'insecure-server', 'url-invalid', 'native-core-required',
  'service-timeout', 'service-access-denied', 'rate-limited', 'region-unavailable', 'sign-in-timeout',
  'auth-not-configured', 'google-auth-failed', 'email-login-failed', 'email-signup-failed', 'sign-out-failed',
  'oauth-callback-invalid', 'youtube-scope-missing', 'youtube-auth-required', 'youtube-auth-expired',
  'youtube-api-error', 'native-provider-required', 'taste-sync-failed', 'taste-required',
]);

type RequestMessage = { id: string; action: string; data?: Record<string, unknown> };

/** Renders the bundled offline-first website and keeps media and account operations in native code. */
export function SomioWebView() {
  const store = useAppStore();
  const view = useRef<WebView>(null);
  const [epoch, setEpoch] = useState(0);
  const [useHostedSite, setUseHostedSite] = useState(Boolean(hostedOrigin));
  const pageCanGoBack = useRef(false);
  const lastRootBackAt = useRef(0);
  const exitHintAfterReload = useRef(false);
  const openedAuth = useRef(new Map<string, string>());
  const authProviders = useRef(new Map<string, NativeProviderId>());

  const send = useCallback((message: Record<string, unknown>) => {
    const encoded = JSON.stringify(message).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    view.current?.injectJavaScript(`window.SomioBridge&&window.SomioBridge.receive(${encoded});true;`);
  }, []);

  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (pageCanGoBack.current) {
        lastRootBackAt.current = 0;
        send({ event: 'android-back' });
        return true;
      }

      const now = Date.now();
      if (lastRootBackAt.current && now - lastRootBackAt.current <= 2000) {
        lastRootBackAt.current = 0;
        return false;
      }

      lastRootBackAt.current = now;
      exitHintAfterReload.current = true;
      if (!view.current) return false;
      view.current.reload();
      return true;
    });

    return () => subscription.remove();
  }, [send]));

  useEffect(() => playback.subscribe(() => send({ event: 'playback', data: playback.snapshot() })), [send]);
  useEffect(() => send({ event: 'library-updated' }), [store.revision, send]);
  useEffect(() => {
    const listener = AppState.addEventListener('change', status => {
      if (status === 'active') send({ event: 'app-resume' });
    });
    return () => listener.remove();
  }, [send]);

  const activeProviders = useCallback((): ProviderId[] => {
    const ids: ProviderId[] = ['local', 'youtube'];
    for (const account of store.accounts) {
      if ((account.connected || account.stored) && nativeProviders.includes(account.id)) ids.push(account.id);
    }
    if (store.hasSubsonic) ids.push('subsonic');
    const order: ProviderId[] = ['spotify', 'youtube', 'tidal', 'deezer', 'apple', 'subsonic', 'local'];
    return [...new Set(ids)].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  }, [store.accounts, store.hasSubsonic]);

  const snapshot = useCallback(async () => {
    const [ids, favorites, recent, popular, library, playlists, account] = await Promise.all([
      db.favoriteIds(), db.savedTracks('favorites'), db.savedTracks('history'), db.savedTracks('popular'),
      db.savedTracks(), db.localPlaylists(), somioAccountSnapshot(),
    ]);
    const key = `taste:${account.id || 'guest'}`;
    const [localTaste, remoteTaste] = await Promise.all([
      db.preference<TasteProfile | null>(key, null), remoteTasteProfile(),
    ]);
    const normalizedRemote = remoteTaste ? makeTasteProfile({
      genres: Array.isArray(remoteTaste.genres) ? remoteTaste.genres.filter((item): item is string => typeof item === 'string') : [],
      artists: Array.isArray(remoteTaste.artists) ? remoteTaste.artists.filter((item): item is string => typeof item === 'string') : [],
      songs: Array.isArray(remoteTaste.songs) ? remoteTaste.songs.filter((item): item is string => typeof item === 'string') : [],
    }, typeof remoteTaste.updatedAt === 'number' ? remoteTaste.updatedAt : 0) : null;
    const tasteProfile = normalizedRemote && (!localTaste || normalizedRemote.updatedAt > localTaste.updatedAt) ? normalizedRemote : localTaste;
    if (tasteProfile && tasteProfile !== localTaste) await db.setPreference(key, tasteProfile);
    return {
      accounts: store.accounts, liked: ids, favorites, recent, popular,
      library: { tracks: library, collections: [] }, playlists: [favoritesPlaylist(favorites), ...playlists],
      hasYouTube: store.hasYouTube, hasSubsonic: store.hasSubsonic, player: playback.snapshot(), account, tasteProfile,
    };
  }, [store.accounts, store.hasYouTube, store.hasSubsonic]);

  const includeDownloads = useCallback(async (tracks: Track[]) => Promise.all(tracks.map(async track => {
    const stored = await db.trackById(track.id);
    return { ...track, downloadedUri: track.downloadedUri ?? stored?.downloadedUri, nativeDownloaded: track.nativeDownloaded ?? stored?.nativeDownloaded };
  })), []);

  const fetchFeed = useCallback(async (kind: 'home' | 'search' | 'library', query = ''): Promise<Feed> => {
    const ids = activeProviders();
    const responses = await Promise.allSettled(ids.map(async id => {
      const service = await provider(id);
      const result = kind === 'search' ? await service.search(query) : kind === 'library' ? await service.library() : await service.home();
      return { id, result };
    }));
    const successful = responses.flatMap(item => item.status === 'fulfilled' ? [item.value] : []);
    if (!successful.length) {
      const failure = responses.find((item): item is PromiseRejectedResult => item.status === 'rejected');
      throw failure?.reason || new Error('network-error');
    }
    let tracks = uniqueTracks(successful.flatMap(item => item.result.tracks));
    if (kind === 'home') {
      const account = await somioAccountSnapshot();
      const taste = await db.preference<TasteProfile | null>(`taste:${account.id || 'guest'}`, null);
      if (taste?.completed) {
        const source = store.source === 'local' ? 'youtube' : store.source;
        const service = await provider(source);
        const terms = tasteSearchTerms(taste).slice(0, source === 'youtube' ? 1 : 4);
        const suggestions = await Promise.allSettled(terms.map(term => service.search(term.query)));
        const tailored = suggestions.flatMap((result, index) => result.status === 'fulfilled'
          ? result.value.tracks.map(track => ({ ...track, tasteTags: terms[index].genre ? [terms[index].genre!] : track.tasteTags }))
          : []);
        tracks = rankForTaste(uniqueTracks([...tracks, ...tailored]), taste);
      }
    }
    await store.syncTracks(tracks);
    return {
      tracks: await includeDownloads(tracks),
      collections: uniqueCollections(successful.flatMap(item => item.result.collections)),
      continuation: undefined,
    };
  }, [activeProviders, includeDownloads, store]);

  const loadLibrary = useCallback(async () => {
    const [feed, data] = await Promise.all([fetchFeed('library').catch(() => ({ tracks: [], collections: [] })), snapshot()]);
    return { feed, ...data };
  }, [fetchFeed, snapshot]);

  const collectionData = useCallback(async (item: Collection) => {
    if (item.id === FAVORITES_PLAYLIST_ID && item.kind === 'playlist') {
      const tracks = await db.savedTracks('favorites');
      await store.syncTracks(tracks);
      return { item, detail: null, tracks: await includeDownloads(uniqueTracks(tracks)) };
    }
    const service = await provider(item.provider);
    if (item.kind === 'artist' && service instanceof NativeProvider) {
      const detail = await service.artist(item.remoteId || '');
      await store.syncTracks(detail.tracks);
      return { item, detail, tracks: await includeDownloads(uniqueTracks(detail.tracks)) };
    }
    if (item.kind === 'artist' && service instanceof YouTubeProvider) {
      const detail = await service.artist(item);
      await store.syncTracks(detail.tracks);
      return { item, detail, tracks: await includeDownloads(uniqueTracks(detail.tracks)) };
    }
    const tracks = item.provider === 'local' && item.kind === 'playlist'
      ? await db.playlistTracks(item.id)
      : await service.collection(item);
    await store.syncTracks(tracks);
    return { item, detail: null, tracks: await includeDownloads(uniqueTracks(tracks)) };
  }, [includeDownloads, store]);

  const importCollection = useCallback(async (input: string) => {
    const imported = parsePlaylistLink(input);
    const item: Collection = {
      id: `${imported.provider}:playlist:${imported.remoteId}`, remoteId: imported.remoteId,
      provider: imported.provider, kind: 'playlist', title: imported.title,
    };
    const tracks = uniqueTracks(await (await provider(imported.provider)).collection(item));
    if (!tracks.length) throw new Error('provider-unavailable');
    const id = await db.createPlaylist(item.title);
    await db.addToPlaylist(id, tracks);
    await store.syncTracks(tracks);
    store.refresh();
    return { id, count: tracks.length };
  }, [store]);

  const pollAuth = useCallback(async (flow: string) => {
    const result = await coreRequest<{ status: string; prompt?: { url?: string } }>({ op: 'auth', flow });
    const url = result.prompt?.url;
    if (url && openedAuth.current.get(flow) !== url) {
      const hosts: Record<string, string[]> = {
        spotify: ['spotify.com'], tidal: ['tidal.com'], deezer: ['deezer.com'], apple: ['apple.com'],
      };
      const providerId = authProviders.current.get(flow);
      const allowed = providerId ? hosts[providerId] || [] : [];
      const target = new URL(url);
      if (target.protocol !== 'https:' || !allowed.some(host => target.hostname === host || target.hostname.endsWith(`.${host}`))) throw new Error('provider-unavailable');
      openedAuth.current.set(flow, url);
      await Linking.openURL(url);
    }
    if (result.status === 'connected') {
      openedAuth.current.delete(flow);
      authProviders.current.delete(flow);
      await store.refreshSessions();
      store.refresh();
    }
    return result;
  }, [store]);

  const dispatch = useCallback(async (message: RequestMessage) => {
    const data = message.data || {};
    switch (message.action) {
      case 'init': {
        for (let attempt = 0; !store.ready && attempt < 200; attempt++) await new Promise(resolve => setTimeout(resolve, 100));
        if (!store.ready) throw new Error('service-timeout');
        await store.refreshSessions();
        return snapshot();
      }
      case 'snapshot': return snapshot();
      case 'home': return fetchFeed('home');
      case 'search': return fetchFeed('search', String(data.query || '').slice(0, 160));
      case 'library': return loadLibrary();
      case 'collection': {
        const item = data.item as Collection | undefined;
        if (!item || !['album', 'playlist', 'artist'].includes(item.kind) || typeof item.id !== 'string') throw new Error('url-invalid');
        return collectionData(item);
      }
      case 'play': {
        const track = data.track as Track | undefined;
        const queue = Array.isArray(data.queue) ? data.queue as Track[] : [track].filter(Boolean) as Track[];
        if (!track || queue.length > 1000) throw new Error('url-invalid');
        await playback.play(track, queue, Number.isInteger(data.index) ? Number(data.index) : undefined);
        return null;
      }
      case 'toggle': playback.toggle(); return null;
      case 'next': playback.next(); return null;
      case 'previous': playback.previous(); return null;
      case 'seek': playback.seek(Number(data.position) || 0); return null;
      case 'shuffle': playback.toggleShuffle(); return null;
      case 'repeat': playback.cycleRepeat(); return null;
      case 'enqueue': if (data.track) playback.enqueue(data.track as Track); return null;
      case 'favorite': {
        const track = data.track as Track | undefined;
        if (!track) throw new Error('url-invalid');
        await store.toggleLike(track);
        return null;
      }
      case 'account-snapshot': return somioAccountSnapshot();
      case 'account-google': {
        await signInWithGoogle();
        return somioAccountSnapshot();
      }
      case 'account-email-login': {
        await signInWithEmail(String(data.email || ''), String(data.password || ''));
        return somioAccountSnapshot();
      }
      case 'account-email-signup': {
        const result = await signUpWithEmail(String(data.email || ''), String(data.password || ''));
        return { ...result, account: await somioAccountSnapshot() };
      }
      case 'account-signout': {
        await signOutOfSomio();
        await store.refreshSessions();
        store.refresh();
        return somioAccountSnapshot();
      }
      case 'connect-youtube': {
        await connectYouTubeWithGoogle();
        await store.refreshSessions();
        store.refresh();
        return somioAccountSnapshot();
      }
      case 'taste-save': {
        const profile = makeTasteProfile({
          genres: Array.isArray(data.genres) ? data.genres.filter((item): item is string => typeof item === 'string') : [],
          artists: String(data.artists || '').split(','),
          songs: String(data.songs || '').split(','),
        });
        if (!profile.completed) throw new Error('taste-required');
        const account = await somioAccountSnapshot();
        await db.setPreference(`taste:${account.id || 'guest'}`, profile);
        try { await saveTasteProfile(profile); } catch { return { profile, synced: false }; }
        return { profile, synced: !!account.id };
      }
      case 'start-radio': {
        const track = data.track as Track | undefined;
        if (!track || typeof track.id !== 'string') throw new Error('url-invalid');
        const account = await somioAccountSnapshot();
        const taste = await db.preference<TasteProfile | null>(`taste:${account.id || 'guest'}`, null)
          || makeTasteProfile({ genres: [], artists: [], songs: [] });
        const source = track.provider === 'local' ? 'youtube' : track.provider;
        const service = await provider(source);
        const terms = tasteSearchTerms(taste, track).slice(0, 3);
        const pages = await Promise.allSettled(terms.slice(0, source === 'youtube' ? 1 : 3).map(term => service.search(term.query)));
        const candidates = pages.flatMap((page, index) => page.status === 'fulfilled'
          ? page.value.tracks.map(candidate => ({ ...candidate, tasteTags: terms[index].genre ? [terms[index].genre!] : candidate.tasteTags }))
          : []);
        const queue = [track, ...radioQueue(candidates, track, taste)];
        if (queue.length < 2) throw new Error('provider-unavailable');
        await playback.play(track, queue, 0);
        return null;
      }
      case 'create-playlist': {
        const name = normalizePlaylistName(String(data.name || ''));
        const id = await db.createPlaylist(name);
        store.refresh();
        return { id };
      }
      case 'add-to-playlist': {
        const list = data.playlist as Collection | undefined;
        const track = data.track as Track | undefined;
        if (!list || !track || list.provider !== 'local' || list.kind !== 'playlist') throw new Error('url-invalid');
        if (list.id === FAVORITES_PLAYLIST_ID) {
          if (!(await db.favoriteIds()).includes(track.id)) await store.toggleLike(track);
          return null;
        }
        await db.addToPlaylist(list.id, [track]);
        store.refresh();
        return null;
      }
      case 'remove-from-playlist': {
        const item = data.item as Collection | undefined;
        const track = data.track as Track | undefined;
        if (!item || item.provider !== 'local' || item.kind !== 'playlist' || !track) throw new Error('url-invalid');
        if (item.id === FAVORITES_PLAYLIST_ID) {
          if ((await db.favoriteIds()).includes(track.id)) await store.toggleLike(track);
          return null;
        }
        await db.removeFromPlaylist(item.id, track.id);
        store.refresh();
        return null;
      }
      case 'import-playlist': return importCollection(String(data.url || ''));
      case 'rename-playlist': {
        const item = data.item as Collection | undefined;
        const name = normalizePlaylistName(String(data.name || ''));
        if (!item || item.id === FAVORITES_PLAYLIST_ID || item.provider !== 'local' || item.kind !== 'playlist') throw new Error('url-invalid');
        await db.renamePlaylist(item.id, name);
        store.refresh();
        return null;
      }
      case 'delete-playlist': {
        const item = data.item as Collection | undefined;
        if (!item || item.id === FAVORITES_PLAYLIST_ID || item.provider !== 'local' || item.kind !== 'playlist') throw new Error('url-invalid');
        await db.deletePlaylist(item.id);
        store.refresh();
        return null;
      }
      case 'download': {
        const track = data.track as Track | undefined;
        if (!track) throw new Error('url-invalid');
        await downloadTrack(track);
        store.refresh();
        return null;
      }
      case 'remove-download': {
        const track = data.track as Track | undefined;
        if (!track) throw new Error('url-invalid');
        await removeAudio(track, true);
        store.refresh();
        return null;
      }
      case 'import-audio': {
        const tracks = await importAudio();
        await store.syncTracks(tracks);
        store.refresh();
        return { count: tracks.length };
      }
      case 'auth-begin': {
        const id = String(data.provider || '') as NativeProviderId;
        if (!nativeProviders.includes(id)) throw new Error('provider-unavailable');
        await initializeEngine();
        const result = await coreRequest<{ flow: string }>({ op: 'sign-in', provider: id });
        authProviders.current.set(result.flow, id);
        return result;
      }
      case 'auth-poll': {
        const flow = String(data.flow || '');
        if (!/^[a-f0-9]{32}$/.test(flow)) throw new Error('sign-in-timeout');
        return pollAuth(flow);
      }
      case 'auth-input': {
        const flow = String(data.flow || ''), value = String(data.value || '').slice(0, 8192);
        if (!/^[a-f0-9]{32}$/.test(flow)) throw new Error('sign-in-timeout');
        return coreRequest({ op: 'auth', action: 'input', flow, value });
      }
      case 'auth-cancel': {
        const flow = String(data.flow || '');
        openedAuth.current.delete(flow);
        authProviders.current.delete(flow);
        if (/^[a-f0-9]{32}$/.test(flow)) await coreRequest({ op: 'auth', action: 'cancel', flow });
        return null;
      }
      case 'disconnect': {
        const id = String(data.provider || '') as Exclude<ProviderId, 'local'>;
        if (id !== 'youtube' && id !== 'subsonic' && !nativeProviders.includes(id as NativeProviderId)) throw new Error('provider-unavailable');
        await store.disconnect(id);
        return null;
      }
      case 'youtube-cookie': {
        const value = String(data.value || '');
        if (value.length > 16384) throw new Error('cookie-invalid');
        await store.connectYouTube(value);
        return null;
      }
      case 'youtube-browser':
        await Linking.openURL('https://music.youtube.com/');
        return null;
      case 'subsonic-connect': {
        const server = String(data.server || ''), username = String(data.username || ''), password = String(data.password || '');
        const session = await SubsonicProvider.authenticate(server, username, password);
        await saveSubsonic(session.credentials);
        store.selectSource('subsonic');
        await store.refreshSessions();
        store.refresh();
        return null;
      }
      case 'clear-history': await db.clearHistory(); store.refresh(); return null;
      default: throw new Error('provider-unavailable');
    }
  }, [collectionData, fetchFeed, importCollection, loadLibrary, pollAuth, snapshot, store]);

  const onMessage = useCallback((event: WebViewMessageEvent) => {
    if (event.nativeEvent.data.length > 1024 * 1024) return;
    let message: unknown;
    try { message = JSON.parse(event.nativeEvent.data) as unknown; } catch { return; }
    if (!message || typeof message !== 'object') return;
    if ('type' in message && message.type === 'somio-navigation') {
      pageCanGoBack.current = 'canGoBack' in message && message.canGoBack === true;
      if (pageCanGoBack.current) lastRootBackAt.current = 0;
      return;
    }
    const request = message as RequestMessage;
    if (typeof request.id !== 'string' || !/^[0-9]{1,12}$/.test(request.id) || typeof request.action !== 'string') return;
    void dispatch(request).then(data => send({ id: request.id, ok: true, data })).catch(error => {
      const value = error instanceof Error ? error.message : '';
      send({ id: request.id, ok: false, error: validErrors.has(value) ? value : 'network-error' });
    });
  }, [dispatch, send]);

  const shouldStart = useCallback((request: { url: string }) => {
    try {
      const url = new URL(request.url);
      return url.origin === 'https://somio.local' || Boolean(hostedOrigin && url.origin === hostedOrigin);
    } catch {
      return false;
    }
  }, []);
  const recoverWebView = useCallback(() => { setEpoch(value => value + 1); return true; }, []);
  const fallbackToBundledSite = useCallback(() => {
    if (useHostedSite) setUseHostedSite(false);
  }, [useHostedSite]);

  // Static HTML needs a wildcard origin whitelist; `shouldStart` still rejects external navigation.
  return <SafeAreaView style={styles.screen} edges={['top', 'bottom']}>
    <WebView
      key={`${epoch}:${useHostedSite ? 'hosted' : 'bundled'}`}
      ref={view}
      source={useHostedSite && hostedSiteUrl ? { uri: hostedSiteUrl } : { html: siteHtml, baseUrl: bundledBaseUrl }}
      originWhitelist={['*']}
      onShouldStartLoadWithRequest={shouldStart}
      onError={fallbackToBundledSite}
      onMessage={onMessage}
      onLoadEnd={() => {
        send({ event: 'playback', data: playback.snapshot() });
        if (exitHintAfterReload.current) {
          exitHintAfterReload.current = false;
          send({ event: 'exit-hint' });
        }
      }}
      onRenderProcessGone={Platform.OS === 'android' ? recoverWebView : undefined}
      onContentProcessDidTerminate={Platform.OS === 'ios' ? recoverWebView : undefined}
      javaScriptEnabled
      javaScriptCanOpenWindowsAutomatically={false}
      domStorageEnabled
      cacheEnabled
      cacheMode={Platform.OS === 'android' ? 'LOAD_DEFAULT' : undefined}
      saveFormDataDisabled={Platform.OS === 'android'}
      allowFileAccess={false}
      allowFileAccessFromFileURLs={false}
      allowUniversalAccessFromFileURLs={false}
      sharedCookiesEnabled={false}
      thirdPartyCookiesEnabled={false}
      mixedContentMode="never"
      setSupportMultipleWindows={false}
      mediaPlaybackRequiresUserAction
      pullToRefreshEnabled={false}
      startInLoadingState
      renderLoading={() => <View style={styles.loading}><ActivityIndicator color="#c3f36b" /><Text style={styles.loadingText}>Abrindo o Somio…</Text></View>}
      style={styles.webview}
    />
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#101014' },
  webview: { flex: 1, backgroundColor: '#101014' },
  loading: { ...StyleSheet.absoluteFill, backgroundColor: '#101014', alignItems: 'center', justifyContent: 'center', gap: 14 },
  loadingText: { color: '#f7f5f7', fontSize: 15 },
});
