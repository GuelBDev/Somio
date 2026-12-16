import { useEffect, useState } from 'react';
import { Alert, AppState, Platform, ScrollView, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, IconButton, ui } from '../components/primitives';
import * as db from '../music/database';
import { useAppStore } from '../store';
import { t } from '../i18n';
import { theme } from '../theme';
import { addAudioUrl, importAudio } from '../music/files';
import { SubsonicProvider } from '../music/providers/subsonic';
import { getSubsonic, saveSubsonic } from '../music/session';
import { nativeProviders } from '../music/types';
import { connectYouTubeWithGoogle } from '../auth/supabase';

export default function SettingsRoute() {
  const store = useAppStore();
  const router = useRouter();
  const [server, setServer] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [cookies, setCookies] = useState('');
  const [audioUrl, setAudioUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refreshSessions = store.refreshSessions;
  const refresh = store.refresh;
  useEffect(() => { void getSubsonic().then(value => { if (value) { setServer(value.server); setUsername(value.username); } }); }, []);
  useEffect(() => {
    const listener = AppState.addEventListener('change', status => { if (status === 'active') void refreshSessions().then(refresh).catch(() => {}); });
    return () => listener.remove();
  }, [refreshSessions, refresh]);
  const run = async (operation: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await operation(); await store.refreshSessions(); store.refresh(); } catch (cause) {
      const key = cause instanceof Error && ['insecure-server', 'cookie-invalid', 'session-expired', 'url-invalid', 'login-required', 'auth-not-configured', 'google-auth-failed', 'sign-in-cancelled', 'youtube-scope-missing'].includes(cause.message) ? cause.message : 'network-error';
      setError(key);
    } finally { setBusy(false); }
  };
  const disconnect = (id: 'subsonic' | 'youtube') => Alert.alert(t('disconnect'), t('signout-confirm'), [{ text: t('cancel'), style: 'cancel' }, { text: t('disconnect'), style: 'destructive', onPress: () => { void run(() => store.disconnect(id)); } }]);
  return <SafeAreaView style={ui.screen} edges={['top', 'bottom']}><ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={ui.content}>
    <View style={ui.between}><Text style={[ui.title, ui.flex]}>{t('settings')}</Text><IconButton label={t('close')} glyph="×" onPress={() => router.back()} /></View>
    {error && <Text style={ui.error}>{t(error)}</Text>}
    {Platform.OS === 'android' && nativeProviders.map(id => {
      const account = store.accounts.find(account => account.id === id);
      return <View style={ui.card} key={id}><Text style={ui.heading}>{t(id)}</Text><Text style={ui.small}>{account?.connected ? account.name || t('connected') : account?.stored ? t('session-saved') : t('account-not-connected')}</Text>{id === 'spotify' && <Text style={ui.small}>{t('spotify-premium-note')}</Text>}<Button label={t(account?.stored || account?.connected ? 'reconnect' : 'connect')} disabled={busy} onPress={() => router.push({ pathname: '/connect', params: { id } })} />{(account?.stored || account?.connected) && <Button label={t('disconnect')} muted disabled={busy} onPress={() => Alert.alert(t('disconnect'), t('signout-confirm'), [{ text: t('cancel'), style: 'cancel' }, { text: t('disconnect'), style: 'destructive', onPress: () => { void run(() => store.disconnect(id)); } }])} />}</View>;
    })}
    <View style={ui.card}><Text style={ui.heading}>{t('local')}</Text><Text style={ui.muted}>{t('import-copy')}</Text><Button label={t('import')} disabled={busy} onPress={() => { void run(() => importAudio()); }} /><TextInput style={ui.input} accessibilityLabel={t('audio-url')} placeholder={t('audio-url-placeholder')} placeholderTextColor={theme.color.muted} autoCapitalize="none" autoCorrect={false} keyboardType="url" value={audioUrl} onChangeText={setAudioUrl} /><Button label={t('audio-url')} muted disabled={busy || !audioUrl.trim()} onPress={() => { void run(async () => { await addAudioUrl(audioUrl); setAudioUrl(''); }); }} /></View>
    <View style={ui.card}><Text style={ui.heading}>{t('youtube')}</Text><Text style={ui.small}>{store.hasYouTube ? t('connected') : t('guest')}</Text><Text style={ui.small}>{t('youtube-premium-note')}</Text><Text style={ui.muted}>{t('youtube-system-login-help')}</Text><Button label={t('youtube-connect')} disabled={busy} onPress={() => { void run(() => connectYouTubeWithGoogle()); }} /><Text style={ui.text}>{t('youtube-cookies')}</Text><Text style={ui.muted}>{t('cookie-help')}</Text><TextInput style={ui.input} value={cookies} onChangeText={setCookies} secureTextEntry autoCapitalize="none" autoCorrect={false} accessibilityLabel={t('cookie-placeholder')} placeholder={t('cookie-placeholder')} placeholderTextColor={theme.color.muted} /><Button label={t('connect')} muted disabled={busy || !cookies.trim()} onPress={() => { void run(async () => { await store.connectYouTube(cookies); setCookies(''); }); }} />{store.hasYouTube && <Button label={t('disconnect')} muted disabled={busy} onPress={() => disconnect('youtube')} />}</View>
    <View style={ui.card}><Text style={ui.heading}>{t('subsonic')}</Text><Text style={ui.muted}>{t('server-help')}</Text><TextInput style={ui.input} value={server} onChangeText={setServer} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder={t('server')} accessibilityLabel={t('server')} placeholderTextColor={theme.color.muted} /><TextInput style={ui.input} value={username} onChangeText={setUsername} autoCapitalize="none" autoCorrect={false} autoComplete="username" placeholder={t('username')} accessibilityLabel={t('username')} placeholderTextColor={theme.color.muted} /><TextInput style={ui.input} value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoComplete="current-password" placeholder={t('password')} accessibilityLabel={t('password')} placeholderTextColor={theme.color.muted} /><Button label={t(store.hasSubsonic ? 'save' : 'connect')} disabled={busy || !server || !username || !password} onPress={() => { void run(async () => { const service = await SubsonicProvider.authenticate(server, username, password); await saveSubsonic(service.credentials); setPassword(''); store.selectSource('subsonic'); }); }} />{store.hasSubsonic && <Button label={t('disconnect')} muted disabled={busy} onPress={() => disconnect('subsonic')} />}</View>
    <Button label={t('clear-history')} muted disabled={busy} onPress={() => { void run(() => db.clearHistory()); }} />
    <View style={ui.card}><Text style={ui.heading}>{t('about')}</Text><Text style={ui.text}>{t('version')}</Text><Text style={ui.muted}>{t('license')}</Text><Text style={ui.small}>{t('privacy')}</Text></View>
  </ScrollView></SafeAreaView>;
}
