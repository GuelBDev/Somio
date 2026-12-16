import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Collection, Feed, SearchResult, Track } from '../music/types';
import { makeTasteProfile, rankForTaste, radioQueue, tasteSearchTerms, type TasteProfile } from '../music/recommendations';

type Playlist = { id: string; title: string; tracks: Track[] };
type BrowserStore = { liked: Track[]; playlists: Playlist[]; recent: Track[]; popular: Track[]; tasteProfile: TasteProfile | null };
type ApiRecord = Record<string, unknown>;
type PlayerState = { current: Track | null; queue: Track[]; index: number; playing: boolean; position: number; duration: number; error: string | null };
type YouTubePlayer = { loadVideoById(value: string): void; playVideo(): void; pauseVideo(): void; seekTo(value: number, allowSeekAhead: boolean): void; getCurrentTime(): number; getDuration(): number; destroy(): void };

const STORE_KEY = 'somio.browser.v1';
const FAVORITES_ID = 'somio:favorites';
const YOUTUBE_ENABLED_KEY = 'somio.browser.youtube.enabled';
const YOUTUBE_TOKEN_KEY = 'somio.browser.youtube.token';
const YOUTUBE_API = 'https://www.googleapis.com/youtube/v3/';
const emptyStore = (): BrowserStore => ({ liked: [], playlists: [], recent: [], popular: [], tasteProfile: null });
const record = (value: unknown): ApiRecord => value && typeof value === 'object' ? value as ApiRecord : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown, fallback = '') => typeof value === 'string' ? value : fallback;
const imageUrl = (value: unknown) => {
  const thumbnails = record(record(value).thumbnails);
  for (const key of ['maxres', 'standard', 'high', 'medium', 'default']) {
    const url = text(record(thumbnails[key]).url);
    if (/^https:\/\//i.test(url)) return url;
  }
  return '';
};
const playlistCover = (tracks: Track[]) => tracks.find(track => track.cover)?.cover;

function getStore(): BrowserStore {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORE_KEY) || '{}') as Partial<BrowserStore>;
    return {
      liked: Array.isArray(parsed.liked) ? parsed.liked : [],
      playlists: Array.isArray(parsed.playlists) ? parsed.playlists : [],
      recent: Array.isArray(parsed.recent) ? parsed.recent : [],
      popular: Array.isArray(parsed.popular) ? parsed.popular : [],
      tasteProfile: parsed.tasteProfile || null,
    };
  } catch {
    return emptyStore();
  }
}

function putStore(value: BrowserStore) {
  localStorage.setItem(STORE_KEY, JSON.stringify(value));
  window.SomioBridge?.receive({ event: 'library-updated' });
}

function trackFromVideo(value: unknown): Track | null {
  const item = record(value);
  const snippet = record(item.snippet);
  const rawId = typeof item.id === 'string' ? item.id : text(record(item.id).videoId);
  const title = text(snippet.title).trim();
  if (!rawId || !title) return null;
  return {
    id: `youtube:${rawId}`, provider: 'youtube', remoteId: rawId, title,
    artist: text(snippet.channelTitle, 'YouTube Music'), album: text(record(snippet.videoOwnerChannelTitle).title, 'YouTube'),
    duration: 0, cover: imageUrl(snippet), playable: true,
  };
}

function collectionFromPlaylist(value: unknown): Collection | null {
  const item = record(value);
  const snippet = record(item.snippet);
  const id = text(item.id);
  const title = text(snippet.title).trim();
  if (!id || !title) return null;
  return {
    id: `youtube:playlist:${id}`, remoteId: id, provider: 'youtube', kind: 'playlist', title,
    subtitle: text(snippet.channelTitle), cover: imageUrl(snippet),
    count: Number(record(item.contentDetails).itemCount) || undefined,
  };
}

function favoriteCollection(store: BrowserStore): Collection {
  return { id: FAVORITES_ID, provider: 'local', kind: 'playlist', title: 'Músicas favoritas', subtitle: 'Somio', count: store.liked.length, cover: playlistCover(store.liked) };
}

declare global {
  interface Window {
    SomioBridge?: { receive(message: ApiRecord): void };
    YT?: { Player: new (element: HTMLElement, options: ApiRecord) => YouTubePlayer };
    onYouTubeIframeAPIReady?: () => void;
    SomioBrowser?: { request(action: string, data: ApiRecord): Promise<unknown>; mountPlayer(): void };
  }
}

export function installBrowserRuntime(config: { supabaseUrl: string; supabaseKey: string }) {
  let supabase: SupabaseClient | null = null;
  if (config.supabaseUrl && config.supabaseKey) {
    supabase = createClient(config.supabaseUrl, config.supabaseKey, {
      auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: true, flowType: 'pkce' },
    });
  }

  let player: YouTubePlayer | null = null;
  let playerReady: Promise<void> | null = null;
  let playback: PlayerState = { current: null, queue: [], index: -1, playing: false, position: 0, duration: 0, error: null };
  let timer: number | undefined;
  const apiCache = new Map<string, { until: number; value: ApiRecord }>();

  async function session() {
    if (!supabase) throw new Error('auth-not-configured');
    const { data, error } = await supabase.auth.getSession();
    if (error) throw new Error('network-error');
    if (data.session?.provider_token && localStorage.getItem(YOUTUBE_ENABLED_KEY) === 'pending') {
      localStorage.setItem(YOUTUBE_TOKEN_KEY, data.session.provider_token);
      localStorage.setItem(YOUTUBE_ENABLED_KEY, 'true');
    }
    return data.session;
  }

  async function youtube(path: string, params: Record<string, string>) {
    await session();
    const token = localStorage.getItem(YOUTUBE_ENABLED_KEY) === 'true' ? localStorage.getItem(YOUTUBE_TOKEN_KEY) : null;
    if (!token) throw new Error('youtube-auth-required');
    const url = new URL(path, YOUTUBE_API);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const cached = apiCache.get(url.toString());
    if (cached && cached.until > Date.now()) return cached.value;
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (response.status === 401) throw new Error('youtube-auth-expired');
    if (!response.ok) throw new Error(response.status === 403 ? 'youtube-api-error' : 'network-error');
    const value = await response.json() as ApiRecord;
    apiCache.set(url.toString(), { until: Date.now() + 45_000, value });
    return value;
  }

  async function search(query: string): Promise<SearchResult> {
    const value = await youtube('search', { part: 'snippet', type: 'video,playlist', videoCategoryId: '10', videoEmbeddable: 'true', maxResults: '20', regionCode: 'BR', q: query.slice(0, 100) });
    const tracks = list(value.items).map(trackFromVideo).filter((item): item is Track => !!item);
    const collections = list(value.items).map(item => record(item).id && typeof record(record(item).id).playlistId === 'string'
      ? collectionFromPlaylist({ id: record(record(item).id).playlistId, snippet: record(item).snippet }) : null).filter((item): item is Collection => !!item);
    return { tracks, collections };
  }

  async function taste(): Promise<TasteProfile> {
    const store = getStore();
    if (store.tasteProfile?.completed) return store.tasteProfile;
    const activeSession = supabase ? (await supabase.auth.getSession()).data.session : null;
    const remote = record(activeSession?.user.user_metadata?.somio_taste_profile);
    if (remote && remote.completed === true) {
      const profile = makeTasteProfile({
        genres: list(remote.genres).filter((item): item is string => typeof item === 'string'),
        artists: list(remote.artists).filter((item): item is string => typeof item === 'string'),
        songs: list(remote.songs).filter((item): item is string => typeof item === 'string'),
      }, Number(remote.updatedAt) || 0);
      store.tasteProfile = profile;
      putStore(store);
      return profile;
    }
    return makeTasteProfile({ genres: [], artists: [], songs: [] });
  }

  async function feed(query?: string): Promise<Feed> {
    const profile = await taste();
    const terms = query || [profile.artists[0], profile.genres[0], profile.songs[0]].filter(Boolean).join(' ') || 'música popular Brasil';
    const result = await search(terms);
    return { ...result, tracks: profile.completed ? rankForTaste(result.tracks, profile) : result.tracks, title: query ? 'Resultados da busca' : 'Escolhas para você' };
  }

  async function playlistTracks(id: string): Promise<Track[]> {
    const value = await youtube('playlistItems', { part: 'snippet,contentDetails', playlistId: id.replace(/^VL/, ''), maxResults: '50' });
    return list(value.items).map(item => {
      const itemRecord = record(item);
      const snippet = record(itemRecord.snippet);
      const videoId = text(record(itemRecord.contentDetails).videoId) || text(record(snippet.resourceId).videoId);
      return trackFromVideo({ id: videoId, snippet: { ...snippet, thumbnails: snippet.thumbnails } });
    }).filter((item): item is Track => !!item);
  }

  async function library() {
    const store = getStore();
    const activeSession = supabase ? (await supabase.auth.getSession()).data.session : null;
    const accountLists: Collection[] = [];
    let accountTracks: Track[] = [];
    if (activeSession && localStorage.getItem(YOUTUBE_ENABLED_KEY) === 'true' && localStorage.getItem(YOUTUBE_TOKEN_KEY)) {
      const result = await youtube('playlists', { part: 'snippet,contentDetails', mine: 'true', maxResults: '25' });
      accountLists.push(...list(result.items).map(collectionFromPlaylist).filter((item): item is Collection => !!item));
      const likes = await youtube('videos', { part: 'snippet', myRating: 'like', maxResults: '50' });
      accountTracks = list(likes.items).map(trackFromVideo).filter((item): item is Track => !!item);
    }
    const current = await snapshot();
    return {
      feed: { tracks: [...accountTracks, ...store.liked], collections: accountLists },
      ...current,
      playlists: [...current.playlists, ...accountLists],
    };
  }

  async function collection(item: Collection) {
    const store = getStore();
    let tracks: Track[] = [];
    if (item.id === FAVORITES_ID) tracks = store.liked;
    else if (item.provider === 'local') tracks = store.playlists.find(value => value.id === item.id)?.tracks || [];
    else if (item.provider === 'youtube' && item.remoteId && item.kind === 'playlist') tracks = await playlistTracks(item.remoteId);
    else if (item.provider === 'youtube' && item.remoteId && item.kind === 'artist') {
      const result = await youtube('search', { part: 'snippet', type: 'video', videoCategoryId: '10', channelId: item.remoteId, order: 'viewCount', maxResults: '20', q: 'music' });
      tracks = list(result.items).map(trackFromVideo).filter((track): track is Track => !!track);
      const detail = { name: item.title, cover: item.cover, tracks, albums: [] };
      return { item: { ...item, count: tracks.length }, detail, tracks };
    }
    else throw new Error('native-provider-required');
    return { item: { ...item, cover: item.cover || playlistCover(tracks), count: tracks.length }, detail: null, tracks };
  }

  async function ensurePlayer() {
    if (playerReady) return playerReady;
    playerReady = new Promise<void>((resolve, reject) => {
      const attach = () => {
        if (!window.YT?.Player) { reject(new Error('provider-unavailable')); return; }
        let host = document.getElementById('somio-youtube-player');
        if (!host) {
          host = document.createElement('div');
          host.id = 'somio-youtube-player';
          host.setAttribute('aria-label', 'Player oficial do YouTube');
          host.style.cssText = 'position:fixed;z-index:7;right:16px;bottom:calc(148px + env(safe-area-inset-bottom));width:min(320px,44vw);aspect-ratio:16/9;background:#000;border:1px solid #41414b;border-radius:12px;overflow:hidden;box-shadow:0 8px 32px #0008';
          document.body.append(host);
        }
        player = new window.YT.Player(host, {
          width: '100%', height: '100%', videoId: playback.current?.remoteId || '',
          playerVars: { autoplay: 1, playsinline: 1, controls: 1, origin: location.origin, rel: 0 },
          events: {
            onReady: (event: { target: YouTubePlayer }) => { player = event.target; if (playback.current) player.loadVideoById(playback.current.remoteId); resolve(); },
            onStateChange: (event: { data: number }) => {
              playback.playing = event.data === 1;
              if (event.data === 1) playback.error = null;
              if (event.data === 0) void next();
              publishPlayback();
            },
            onError: () => { playback.playing = false; playback.error = 'provider-unavailable'; publishPlayback(); },
          },
        });
      };
      if (window.YT?.Player) { attach(); return; }
      const prior = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { prior?.(); attach(); };
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      script.onerror = () => reject(new Error('provider-unavailable'));
      document.head.append(script);
    }).catch((error: unknown) => { playerReady = null; throw error; });
    return playerReady;
  }

  function publishPlayback() {
    window.SomioBridge?.receive({ event: 'playback', data: { ...playback } });
  }

  function savePlayed(track: Track) {
    const store = getStore();
    store.recent = [track, ...store.recent.filter(item => item.id !== track.id)].slice(0, 100);
    store.popular = [track, ...store.popular.filter(item => item.id !== track.id)].slice(0, 100);
    putStore(store);
  }

  async function play(track: Track, queue: Track[] = [track], index = 0) {
    if (track.provider !== 'youtube') throw new Error('native-provider-required');
    if (!/^[A-Za-z0-9_-]{6,20}$/.test(track.remoteId)) throw new Error('url-invalid');
    playback = { current: track, queue: queue.length ? queue : [track], index: Math.max(0, index), playing: false, position: 0, duration: track.duration || 0, error: null };
    savePlayed(track);
    await ensurePlayer();
    player?.loadVideoById(track.remoteId);
    if (timer) window.clearInterval(timer);
    timer = window.setInterval(() => {
      if (!player || !playback.current) return;
      playback.position = player.getCurrentTime() || 0;
      playback.duration = player.getDuration() || playback.duration;
      publishPlayback();
    }, 1000);
    publishPlayback();
  }

  async function next() {
    const current = playback.current;
    if (!current || !playback.queue.length) return;
    const index = playback.index + 1;
    if (index >= playback.queue.length) { playback.playing = false; publishPlayback(); return; }
    await play(playback.queue[index], playback.queue, index);
  }

  async function connectGoogle(scopes: string) {
    if (!supabase) throw new Error('auth-not-configured');
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google', options: { scopes, redirectTo: `${location.origin}${location.pathname}`, queryParams: { prompt: 'consent' } },
    });
    if (error) throw new Error('google-auth-failed');
  }

  async function connectYouTube() {
    if (!supabase) throw new Error('auth-not-configured');
    localStorage.setItem(YOUTUBE_ENABLED_KEY, 'pending');
    const { data } = await supabase.auth.getUser();
    const linked = data.user?.identities?.some(identity => identity.provider === 'google') || false;
    if (data.user && !linked) {
      const { error } = await supabase.auth.linkIdentity({ provider: 'google', options: {
        scopes: 'openid email profile https://www.googleapis.com/auth/youtube.readonly',
        redirectTo: `${location.origin}${location.pathname}`, queryParams: { prompt: 'consent' },
      } });
      if (error) throw new Error('google-auth-failed');
    } else await connectGoogle('openid email profile https://www.googleapis.com/auth/youtube.readonly');
  }

  async function accountSnapshot() {
    const active = supabase ? await session() : null;
    const user = active?.user;
    return {
      id: user?.id, email: user?.email,
      name: text(user?.user_metadata?.full_name) || text(user?.user_metadata?.name),
      youtubeConnected: localStorage.getItem(YOUTUBE_ENABLED_KEY) === 'true' && !!localStorage.getItem(YOUTUBE_TOKEN_KEY) && (user?.identities || []).some(identity => identity.provider === 'google'),
    };
  }

  async function snapshot() {
    const store = getStore();
    const account = await accountSnapshot();
    const active = supabase ? (await supabase.auth.getSession()).data.session : null;
    if (!store.tasteProfile?.completed && active?.user.user_metadata?.somio_taste_profile) await taste();
    return {
      accounts: [], liked: store.liked.map(item => item.id), favorites: store.liked,
      recent: store.recent, popular: store.popular,
      library: { tracks: store.liked, collections: [] },
      playlists: [favoriteCollection(store), ...store.playlists.map(item => ({ id: item.id, provider: 'local' as const, kind: 'playlist' as const, title: item.title, subtitle: `${item.tracks.length} músicas`, count: item.tracks.length, cover: playlistCover(item.tracks) }))],
      hasYouTube: account.youtubeConnected, hasSubsonic: false, account, tasteProfile: store.tasteProfile,
      player: playback,
    };
  }

  async function request(action: string, data: ApiRecord = {}): Promise<unknown> {
    const store = getStore();
    switch (action) {
      case 'init': case 'snapshot': return snapshot();
      case 'account-snapshot': return accountSnapshot();
      case 'home': return feed();
      case 'search': return feed(text(data.query));
      case 'library': return library();
      case 'collection': return collection(data.item as Collection);
      case 'play': return play(data.track as Track, list(data.queue).filter((item): item is Track => !!item && typeof item === 'object') as Track[], Number(data.index) || 0);
      case 'toggle': if (playback.playing) player?.pauseVideo(); else player?.playVideo(); return null;
      case 'next': return next();
      case 'previous': {
        if (playback.position > 3) { player?.seekTo(0, true); return null; }
        const index = Math.max(0, playback.index - 1);
        if (playback.queue[index]) return play(playback.queue[index], playback.queue, index);
        player?.seekTo(0, true); return null;
      }
      case 'seek': player?.seekTo(Math.max(0, Number(data.position) || 0), true); return null;
      case 'shuffle': case 'repeat': case 'enqueue': return null;
      case 'favorite': {
        const track = data.track as Track;
        store.liked = store.liked.some(item => item.id === track.id) ? store.liked.filter(item => item.id !== track.id) : [track, ...store.liked];
        putStore(store); return null;
      }
      case 'create-playlist': {
        const title = text(data.name).trim().slice(0, 100);
        if (!title) throw new Error('url-invalid');
        const id = `local:${crypto.randomUUID()}`;
        store.playlists.unshift({ id, title, tracks: [] }); putStore(store); return { id };
      }
      case 'add-to-playlist': {
        const item = data.playlist as Collection; const track = data.track as Track;
        if (item.id === FAVORITES_ID) { if (!store.liked.some(value => value.id === track.id)) store.liked.unshift(track); }
        else { const playlist = store.playlists.find(value => value.id === item.id); if (!playlist) throw new Error('url-invalid'); if (!playlist.tracks.some(value => value.id === track.id)) playlist.tracks.push(track); }
        putStore(store); return null;
      }
      case 'remove-from-playlist': {
        const item = data.item as Collection; const track = data.track as Track;
        if (item.id === FAVORITES_ID) store.liked = store.liked.filter(value => value.id !== track.id);
        else { const playlist = store.playlists.find(value => value.id === item.id); if (playlist) playlist.tracks = playlist.tracks.filter(value => value.id !== track.id); }
        putStore(store); return null;
      }
      case 'rename-playlist': {
        const item = data.item as Collection; const title = text(data.name).trim().slice(0, 100);
        const playlist = store.playlists.find(value => value.id === item.id);
        if (!playlist || !title) throw new Error('url-invalid'); playlist.title = title; putStore(store); return null;
      }
      case 'delete-playlist': store.playlists = store.playlists.filter(value => value.id !== (data.item as Collection).id); putStore(store); return null;
      case 'import-playlist': {
        const raw = text(data.url).trim();
        const url = (() => { try { return new URL(raw); } catch { return null; } })();
        const id = url?.searchParams.get('list');
        if (!url || url.protocol !== 'https:' || !['youtube.com', 'music.youtube.com', 'www.youtube.com'].includes(url.hostname) || !id || !/^[A-Za-z0-9_-]{8,160}$/.test(id)) throw new Error('native-provider-required');
        const tracks = await playlistTracks(id);
        const newId = `local:${crypto.randomUUID()}`;
        store.playlists.unshift({ id: newId, title: 'Playlist do YouTube Music', tracks }); putStore(store);
        return { id: newId, count: tracks.length };
      }
      case 'account-google': return connectGoogle('openid email profile');
      case 'connect-youtube': case 'youtube-browser': return connectYouTube();
      case 'account-email-login': {
        if (!supabase) throw new Error('auth-not-configured');
        const { error } = await supabase.auth.signInWithPassword({ email: text(data.email), password: text(data.password) });
        if (error) throw new Error('email-login-failed'); return accountSnapshot();
      }
      case 'account-email-signup': {
        if (!supabase) throw new Error('auth-not-configured');
        const { data: created, error } = await supabase.auth.signUp({ email: text(data.email), password: text(data.password), options: { emailRedirectTo: `${location.origin}${location.pathname}` } });
        if (error) throw new Error('email-signup-failed'); return { confirmationPending: !created.session, account: await accountSnapshot() };
      }
      case 'account-signout': {
        localStorage.removeItem(YOUTUBE_ENABLED_KEY); localStorage.removeItem(YOUTUBE_TOKEN_KEY);
        if (supabase) { const { error } = await supabase.auth.signOut(); if (error) throw new Error('sign-out-failed'); }
        return null;
      }
      case 'taste-save': {
        const profile = makeTasteProfile({ genres: list(data.genres).filter((item): item is string => typeof item === 'string'), artists: text(data.artists).split(','), songs: text(data.songs).split(',') });
        if (!profile.completed) throw new Error('taste-required');
        store.tasteProfile = profile; putStore(store);
        if (supabase) { const { error } = await supabase.auth.updateUser({ data: { somio_taste_profile: profile } }); if (error) return { profile, synced: false }; }
        return { profile, synced: !!supabase };
      }
      case 'start-radio': {
        const anchor = data.track as Track; const profile = await taste();
        const terms = tasteSearchTerms(profile, anchor).map(item => item.query).slice(0, 1);
        const results = await Promise.all(terms.map(term => search(term)));
        const candidates = results.flatMap(result => result.tracks);
        const queue = radioQueue(candidates, anchor, profile, Math.random, 24);
        if (!queue.length) throw new Error('provider-unavailable');
        return play(queue[0], [anchor, ...queue], 1);
      }
      case 'save-offline': case 'download': throw new Error('unsupported-download');
      case 'remove-offline': case 'remove-download': return null;
      case 'disconnect': if (data.provider === 'youtube') { localStorage.removeItem(YOUTUBE_ENABLED_KEY); localStorage.removeItem(YOUTUBE_TOKEN_KEY); return null; } throw new Error('native-provider-required');
      case 'clear-history': store.recent = []; putStore(store); return null;
      case 'native-provider-required': default: throw new Error('native-provider-required');
    }
  }

  window.SomioBrowser = {
    request: (action, data) => request(action, data).then(value => {
      if (['favorite', 'create-playlist', 'add-to-playlist', 'remove-from-playlist', 'rename-playlist', 'delete-playlist', 'import-playlist', 'taste-save', 'account-signout'].includes(action)) {
        window.SomioBridge?.receive({ event: 'library-updated' });
      }
      return value;
    }),
    mountPlayer: () => {
      if (!playback.current || playback.current.provider !== 'youtube') return;
      void ensurePlayer().then(() => { if (playback.current && player) player.loadVideoById(playback.current.remoteId); }).catch(() => {});
    },
  };

  void session().then(() => { apiCache.clear(); }).catch(() => {});
}
