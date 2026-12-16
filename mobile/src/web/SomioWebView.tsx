import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Linking, Platform, StyleSheet, Text, View } from 'react-native';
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
import { siteHtml } from './site';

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
]);

type RequestMessage = { id: string; action: string; data?: Record<string, unknown> };

/** Renders the bundled offline-first website and keeps media and account operations in native code. */
export function SomioWebView() {
  const store = useAppStore();
  const view = useRef<WebView>(null);
  const [epoch, setEpoch] = useState(0);
  const [useHostedSite, setUseHostedSite] = useState(Boolean(hostedOrigin));
  const openedAuth = useRef(new Map<string, string>());
  const authProviders = useRef(new Map<string, NativeProviderId>());

  const send = useCallback((message: Record<string, unknown>) => {
    const encoded = JSON.stringify(message).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    view.current?.injectJavaScript(`window.SomioBridge&&window.SomioBridge.receive(${encoded});true;`);
  }, []);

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
    const [ids, favorites, recent, popular, library, playlists] = await Promise.all([
      db.favoriteIds(), db.savedTracks('favorites'), db.savedTracks('history'), db.savedTracks('popular'),
      db.savedTracks(), db.localPlaylists(),
    ]);
    return {
      accounts: store.accounts, liked: ids, favorites, recent, popular,
      library: { tracks: library, collections: [] }, playlists,
      hasYouTube: store.hasYouTube, hasSubsonic: store.hasSubsonic, player: playback.snapshot(),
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
    const tracks = uniqueTracks(successful.flatMap(item => item.result.tracks));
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
    const value = input.trim();
    let providerId: 'spotify' | 'youtube';
    let remoteId: string;
    if (/^spotify:playlist:[a-zA-Z0-9]+$/.test(value)) {
      providerId = 'spotify';
      remoteId = value.split(':').pop()!;
    } else {
      let url: URL;
      try { url = new URL(value); } catch { throw new Error('url-invalid'); }
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error('url-invalid');
      const host = url.hostname.toLowerCase();
      const playlistId = url.searchParams.get('list');
      if ((host === 'open.spotify.com' || host === 'spotify.com' || host.endsWith('.spotify.com')) && /^\/playlist\/[a-zA-Z0-9]+/.test(url.pathname)) {
        providerId = 'spotify';
        remoteId = url.pathname.match(/^\/playlist\/([a-zA-Z0-9]+)/)![1];
      } else if ((host === 'music.youtube.com' || host === 'youtube.com' || host === 'www.youtube.com') && playlistId && /^[a-zA-Z0-9_-]{8,160}$/.test(playlistId)) {
        providerId = 'youtube';
        remoteId = playlistId.startsWith('VL') ? playlistId : `VL${playlistId}`;
      } else throw new Error('url-invalid');
    }
    const item: Collection = {
      id: `${providerId}:playlist:${remoteId}`, remoteId, provider: providerId, kind: 'playlist',
      title: providerId === 'spotify' ? 'Playlist do Spotify' : 'Playlist do YouTube Music',
    };
    const tracks = uniqueTracks(await (await provider(providerId)).collection(item));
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
      case 'create-playlist': {
        const name = String(data.name || '').trim();
        if (!name) throw new Error('url-invalid');
        const id = await db.createPlaylist(name);
        store.refresh();
        return { id };
      }
      case 'add-to-playlist': {
        const list = data.playlist as Collection | undefined;
        const track = data.track as Track | undefined;
        if (!list || !track || list.provider !== 'local' || list.kind !== 'playlist') throw new Error('url-invalid');
        await db.addToPlaylist(list.id, [track]);
        store.refresh();
        return null;
      }
      case 'remove-from-playlist': {
        const item = data.item as Collection | undefined;
        const track = data.track as Track | undefined;
        if (!item || item.provider !== 'local' || item.kind !== 'playlist' || !track) throw new Error('url-invalid');
        await db.removeFromPlaylist(item.id, track.id);
        store.refresh();
        return null;
      }
      case 'import-playlist': return importCollection(String(data.url || ''));
      case 'rename-playlist': {
        const item = data.item as Collection | undefined;
        const name = String(data.name || '').trim();
        if (!item || item.provider !== 'local' || item.kind !== 'playlist' || !name) throw new Error('url-invalid');
        await db.renamePlaylist(item.id, name);
        store.refresh();
        return null;
      }
      case 'delete-playlist': {
        const item = data.item as Collection | undefined;
        if (!item || item.provider !== 'local' || item.kind !== 'playlist') throw new Error('url-invalid');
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
    let message: RequestMessage;
    try { message = JSON.parse(event.nativeEvent.data) as RequestMessage; } catch { return; }
    if (!message || typeof message.id !== 'string' || !/^[0-9]{1,12}$/.test(message.id) || typeof message.action !== 'string') return;
    void dispatch(message).then(data => send({ id: message.id, ok: true, data })).catch(error => {
      const value = error instanceof Error ? error.message : '';
      send({ id: message.id, ok: false, error: validErrors.has(value) ? value : 'network-error' });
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
      onLoadEnd={() => send({ event: 'playback', data: playback.snapshot() })}
      onRenderProcessGone={Platform.OS === 'android' ? recoverWebView : undefined}
      onContentProcessDidTerminate={Platform.OS === 'ios' ? recoverWebView : undefined}
      javaScriptEnabled
      javaScriptCanOpenWindowsAutomatically={false}
      domStorageEnabled={false}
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
