import { useEffect, useRef, useState } from 'react';
import { Alert, AppState, Linking, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, IconButton, Loading, ui } from '../components/primitives';
import { t } from '../i18n';
import { theme } from '../theme';
import { youtubeCookies } from '../music/session';
import { useAppStore } from '../store';
import { playback } from '../music/playback';
import { browserAccountCookies } from '../music/native-engine';
import { coreRequest } from '../music/core';

const accounts = {
  spotify: { initial: '', domains: ['spotify.com', 'scdn.co', 'google.com', 'googleusercontent.com', 'facebook.com', 'apple.com'] },
  youtube: { initial: 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fmusic.youtube.com%2F', domains: ['youtube.com', 'google.com', 'googleusercontent.com'] },
  deezer: { initial: 'https://www.deezer.com/login', domains: ['deezer.com', 'google.com', 'googleusercontent.com', 'facebook.com', 'apple.com'] },
  apple: { initial: 'https://music.apple.com/', domains: ['apple.com', 'itunes.com', 'cdn-apple.com', 'mzstatic.com'] },
};

/** Browser used only for signing in; playback always returns to the native Sonora player. */
export default function ServiceRoute() {
  const params = useLocalSearchParams<{ id?: string; flow?: string }>();
  const id = params.id === 'spotify' || params.id === 'deezer' || params.id === 'apple' ? params.id : 'youtube';
  const { domains } = accounts[id];
  const [initial, setInitial] = useState(accounts[id].initial);
  const router = useRouter();
  const store = useAppStore();
  const ref = useRef<WebView>(null);
  const submitted = useRef(false);
  const [url, setUrl] = useState(initial);
  const [canGoBack, setCanGoBack] = useState(false);
  const [error, setError] = useState(false);
  const refreshSessions = store.refreshSessions;
  const refresh = store.refresh;
  useEffect(() => {
    if (id !== 'spotify') return;
    let active = true;
    void coreRequest<{ status: string; prompt?: { url?: string } }>({ op: 'auth', flow: params.flow }).then(value => {
      const authorization = value.prompt?.url;
      if (!authorization || new URL(authorization).origin !== 'https://accounts.spotify.com') throw new Error('browser-error');
      if (active) { setInitial(authorization); setUrl(authorization); }
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [id, params.flow]);
  useEffect(() => {
    playback.pause();
    return () => { void refreshSessions().then(refresh).catch(() => {}); };
  }, [refreshSessions, refresh]);
  useEffect(() => {
    if (id === 'spotify') return;
    let active = true;
    const timer = setInterval(() => {
      if (submitted.current) return;
      void (id === 'youtube' ? youtubeCookies() : browserAccountCookies(id)).then(async cookies => {
        const authenticated = id === 'youtube' ? /(?:^|;\s*)(?:SAPISID|__Secure-3PAPISID)=/.test(cookies) : id === 'deezer' ? /(?:^|;\s*)arl=[^;]+/.test(cookies) : /(?:^|;\s*)media-user-token=[^;]+/.test(cookies);
        if (!active || !authenticated || submitted.current) return;
        submitted.current = true;
        if (id === 'youtube') { await refreshSessions(); refresh(); }
        else await coreRequest({ op: 'auth', action: 'input', flow: params.flow, value: cookies });
        if (active) router.back();
      }).catch(() => { if (active) { submitted.current = false; setError(true); } });
    }, 1000);
    return () => { active = false; clearInterval(timer); };
  }, [id, params.flow, refreshSessions, refresh, router]);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', status => {
      if (status !== 'active') ref.current?.injectJavaScript("document.querySelectorAll('audio,video').forEach(function(v){v.pause()});true;");
    });
    return () => subscription.remove();
  }, []);
  const spotifyCallback = (value: string) => {
    if (id !== 'spotify') return false;
    let target: URL;
    try { target = new URL(value); } catch { return false; }
    if (target.origin !== 'http://127.0.0.1:8989' || target.pathname !== '/login') return false;
    if (!submitted.current) {
      submitted.current = true;
      void coreRequest({ op: 'auth', action: 'callback', flow: params.flow, value }).then(() => router.back()).catch(() => { submitted.current = false; setError(true); });
    }
    return true;
  };
  const external = (value: string) => Alert.alert(t('external-link'), t('external-link-copy'), [{ text: t('cancel'), style: 'cancel' }, { text: t('open-browser'), onPress: () => { void Linking.openURL(value).catch(() => setError(true)); } }]);
  return <SafeAreaView style={ui.screen} edges={['top', 'bottom']}><View style={[ui.between, { paddingHorizontal: theme.space.lg }]}><IconButton glyph="‹" label={t('back')} onPress={() => canGoBack ? ref.current?.goBack() : router.back()} /><Text style={[ui.heading, ui.flex]}>{t(id)}</Text><IconButton glyph="↗" label={t('open-browser')} onPress={() => external(url)} /><IconButton glyph="×" label={t('close')} onPress={() => router.back()} /></View>
    {error && <View style={ui.content}><Text style={ui.error}>{t('browser-error')}</Text><Button label={t('retry')} onPress={() => { setError(false); ref.current?.reload(); }} /><Button label={t('open-browser')} muted onPress={() => external(url)} /></View>}
    {!initial ? <Loading /> : <WebView ref={ref} source={{ uri: initial }} style={{ flex: 1, backgroundColor: theme.color.background }} javaScriptEnabled domStorageEnabled sharedCookiesEnabled thirdPartyCookiesEnabled allowsInlineMediaPlayback mediaPlaybackRequiresUserAction allowsBackForwardNavigationGestures startInLoadingState renderLoading={() => <Loading />} setSupportMultipleWindows={false}
      userAgent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
      onNavigationStateChange={state => {
        if (spotifyCallback(state.url)) return;
        setUrl(state.url); setCanGoBack(state.canGoBack);
        if (id === 'youtube' && !submitted.current && !state.loading && state.url.startsWith('https://music.youtube.com/')) {
          void youtubeCookies().then(async cookies => {
            if (/(?:^|;\s*)(?:SAPISID|__Secure-3PAPISID)=/.test(cookies)) {
              if (!submitted.current) { submitted.current = true; await refreshSessions(); refresh(); router.back(); }
            }
          }).catch(() => setError(true));
        }
      }} onError={() => setError(true)} onHttpError={event => { if (event.nativeEvent.statusCode >= 400 && event.nativeEvent.url === url) setError(true); }}
      onShouldStartLoadWithRequest={request => {
        if (spotifyCallback(request.url)) return false;
        if (request.url === 'about:blank') return true;
        try {
          const target = new URL(request.url);
          if (target.protocol !== 'https:') { if (['spotify:', 'tidal:', 'deezer:', 'music:', 'itms:'].includes(target.protocol)) external(request.url); return false; }
          if (target.hostname.endsWith('youtube.com') && target.pathname === '/watch') return false;
          if (domains.some(domain => target.hostname === domain || target.hostname.endsWith(`.${domain}`))) return true;
          if (request.isTopFrame !== false) external(request.url);
          return request.isTopFrame === false;
        } catch { return false; }
      }} />}
  </SafeAreaView>;
}
