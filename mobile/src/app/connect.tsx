import { useEffect, useRef, useState } from 'react';
import { AppState, Linking, ScrollView, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, IconButton, Loading, ui } from '../components/primitives';
import { coreRequest } from '../music/core';
import { playback } from '../music/playback';
import { initializeEngine, clearAccountBrowser } from '../music/native-engine';
import { nativeProviders, type NativeProviderId } from '../music/types';
import { useAppStore } from '../store';
import { theme } from '../theme';
import { t } from '../i18n';

type AuthState = { status: 'pending' | 'connected' | 'error'; error?: string; name?: string; prompt?: { type: 'url' | 'code' | 'secret' | 'accounts'; url?: string; code?: string; accounts?: { id: string; name: string; detail?: string }[] } };

/** Open a provider authorization page only when it belongs to that provider. */
async function openProviderAuth(url: string, provider: NativeProviderId) {
  const target = new URL(url);
  const domain = provider === 'spotify' ? 'spotify.com' : provider === 'tidal' ? 'tidal.com' : undefined;
  if (target.protocol !== 'https:' || !domain || !(target.hostname === domain || target.hostname.endsWith(`.${domain}`))) {
    throw new Error('provider-unavailable');
  }
  await Linking.openURL(url);
}

/** Interactive original-provider sign-in. Tokens never enter navigation URLs or chat. */
export default function ConnectRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const provider = nativeProviders.includes(id as NativeProviderId) ? id as NativeProviderId : 'spotify';
  const router = useRouter(); const store = useAppStore();
  const refreshSessions = store.refreshSessions; const refresh = store.refresh; const selectSource = store.selectSource;
  const flow = useRef<string | undefined>(undefined); const completed = useRef(false); const opened = useRef('');
  const [state, setState] = useState<AuthState>({ status: 'pending' });
  const [secret, setSecret] = useState(''); const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true; let timer: ReturnType<typeof setTimeout> | undefined; let polling = false;
    if (playback.snapshot().current?.provider === provider) playback.stop();
    const poll = async () => {
      if (!active || !flow.current || polling) return;
      polling = true;
      let pending = false;
      try {
        const value = await coreRequest<AuthState>({ op: 'auth', flow: flow.current });
        if (!active) return;
        setState(value);
        if (value.status === 'connected') {
          completed.current = true; await refreshSessions(); refresh(); selectSource(provider); return;
        }
        const url = value.prompt?.url;
        if (url && url !== opened.current) {
          opened.current = url;
          await openProviderAuth(url, provider);
        }
        pending = value.status === 'pending';
      } catch (error) { if (active) setState({ status: 'error', error: error instanceof Error ? error.message : 'provider-unavailable' }); }
      finally {
        polling = false;
        if (active && pending && !completed.current) timer = setTimeout(() => { void poll(); }, 700);
      }
    };
    const appState = AppState.addEventListener('change', status => {
      if (status !== 'active' || !flow.current || completed.current) return;
      if (timer) clearTimeout(timer);
      void poll();
    });
    void initializeEngine().then(() => coreRequest<{ flow: string }>({ op: 'sign-in', provider })).then(value => {
      if (!active) { void coreRequest({ op: 'auth', action: 'cancel', flow: value.flow }); return; }
      flow.current = value.flow; void poll();
    }).catch(() => { if (active) setState({ status: 'error', error: 'provider-unavailable' }); });
    return () => { active = false; appState.remove(); clearTimeout(timer); if (flow.current && !completed.current) void coreRequest({ op: 'auth', action: 'cancel', flow: flow.current }).catch(() => {}); };
  // selectSource is a store action; it changes with snapshots and must not restart OAuth.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, retry, refreshSessions, refresh]);

  const input = async (value: string) => {
    try { await coreRequest({ op: 'auth', action: 'input', flow: flow.current, value }); setSecret(''); }
    catch { setState({ status: 'error', error: 'session-expired' }); }
  };
  return <SafeAreaView style={ui.screen} edges={['top', 'bottom']}><ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={ui.content}>
    <View style={ui.between}><Text style={[ui.title, ui.flex]}>{t(provider)}</Text><IconButton label={t('close')} glyph="×" onPress={() => router.back()} /></View>
    {state.status === 'connected' ? <View style={ui.card}><Text style={ui.heading}>{state.name || t('connected')}</Text><Button label={t('listen-now')} onPress={() => router.replace('/(tabs)')} /></View> : state.status === 'error' ? <View style={ui.card}><Text style={ui.error}>{t(state.error || 'provider-unavailable')}</Text><Button label={t('retry')} onPress={() => { completed.current = false; opened.current = ''; setState({ status: 'pending' }); setRetry(value => value + 1); }} /></View> : <>
      {state.prompt?.type === 'secret' ? <View style={ui.card}><Text style={ui.text}>{t(provider === 'deezer' ? 'deezer-login-help' : 'apple-login-help')}</Text><Button label={t('account-browser-login')} onPress={() => { void clearAccountBrowser(provider).then(() => router.push({ pathname: '/service', params: { id: provider, flow: flow.current } })).catch(() => setState({ status: 'error', error: 'browser-error' })); }} /><TextInput style={ui.input} value={secret} onChangeText={setSecret} secureTextEntry autoCapitalize="none" autoCorrect={false} placeholder={t('account-session-token')} accessibilityLabel={t('account-session-token')} placeholderTextColor={theme.color.muted} /><Button label={t('connect')} muted disabled={!secret.trim()} onPress={() => { void input(secret.trim()); }} /></View> : state.prompt?.type === 'accounts' ? state.prompt.accounts?.map(account => <Button key={account.id} label={`${account.name}${account.detail ? ` · ${account.detail}` : ''}`} onPress={() => { void input(account.id); }} />) : <View style={ui.card}><Loading /><Text style={ui.text}>{t('authorize-account')}</Text>{state.prompt?.code && <Text selectable style={ui.title}>{state.prompt.code}</Text>}{state.prompt?.url && <Button label={t('open-browser')} onPress={() => { void openProviderAuth(state.prompt!.url!, provider).catch(() => setState({ status: 'error', error: 'browser-error' })); }} />}</View>}
    </>}
  </ScrollView></SafeAreaView>;
}
