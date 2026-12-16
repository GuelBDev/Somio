import { useEffect, useState } from 'react';
import { Alert, Modal, ScrollView, Share, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, IconButton, ui } from './primitives';
import { t } from '../i18n';
import { theme } from '../theme';
import { useAppStore } from '../store';
import * as db from '../music/database';
import { downloadTrack, removeAudio } from '../music/files';
import { playback } from '../music/playback';
import { provider } from '../music/providers';
import { SubsonicProvider } from '../music/providers/subsonic';
import { YouTubeProvider } from '../music/providers/youtube';
import type { Collection, Track } from '../music/types';
import { isNativeProvider } from '../music/types';
import { NativeProvider } from '../music/providers/native';

export function TrackMenu({ track, onClose, collection }: { track: Track | null; onClose(): void; collection?: Collection }) {
  const store = useAppStore();
  const [selecting, setSelecting] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [remoteLists, setRemoteLists] = useState<{ track: string; items: Collection[] } | null>(null);
  useEffect(() => {
    if (!selecting || !track || track.provider === 'local') return;
    const controller = new AbortController();
    void provider(track.provider).then(service => service.library(controller.signal)).then(feed => { if (!controller.signal.aborted) setRemoteLists({ track: track.id, items: feed.collections.filter(item => item.kind === 'playlist') }); }).catch(() => {});
    return () => controller.abort();
  }, [selecting, track]);
  const close = () => { setSelecting(false); setName(''); setError(null); onClose(); };
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await action(); store.refresh(); close(); } catch { setError(t('save-failed')); } finally { setBusy(false); }
  };
  if (!track) return null;
  const saved = store.liked.includes(track.id);
  const share = async () => {
    const url = track.provider === 'youtube' ? `https://music.youtube.com/watch?v=${encodeURIComponent(track.remoteId)}` : track.provider === 'local' && track.uri?.startsWith('https:') ? track.uri : '';
    await Share.share({ message: `${track.title} — ${track.artist}${url ? `\n${url}` : ''}` });
  };
  return <Modal visible transparent={false} animationType="slide" onRequestClose={close}><SafeAreaView style={ui.modal}><View style={ui.between}><View style={ui.flex}><Text style={ui.heading} numberOfLines={2}>{track.title}</Text><Text style={ui.muted}>{track.artist}</Text></View><IconButton glyph="×" label={t('close')} onPress={close} /></View><ScrollView contentContainerStyle={{ gap: theme.space.md }}>
    {error && <Text style={ui.error}>{error}</Text>}
    {selecting ? <><Text style={ui.heading}>{t('add-playlist')}</Text>{store.playlists.map(item => <Button key={item.id} label={item.title} muted disabled={busy} onPress={() => { void run(() => db.addToPlaylist(item.id, [track])); }} />)}{remoteLists?.track === track.id && remoteLists.items.map(item => <Button key={item.id} label={`${item.title} · ${t(item.provider)}`} muted disabled={busy} onPress={() => { void run(async () => { const service = await provider(item.provider); if (service instanceof YouTubeProvider || service instanceof SubsonicProvider || service instanceof NativeProvider) await service.addTracks(item, [track]); }); }} />)}<TextInput value={name} onChangeText={setName} accessibilityLabel={t('playlist-name')} placeholder={t('playlist-name')} placeholderTextColor={theme.color.muted} style={ui.input} /><Button label={t('new-playlist')} disabled={busy || !name.trim()} onPress={() => { void run(async () => { const id = await db.createPlaylist(name); await db.addToPlaylist(id, [track]); }); }} /></> : <>
      <Button label={saved ? t('remove-favorite') : t('add-favorite')} disabled={busy} onPress={() => { void run(() => store.toggleLike(track)); }} />
      <Button label={t('add-queue')} muted onPress={() => { playback.enqueue(track); close(); }} />
      <Button label={t('add-playlist')} muted onPress={() => setSelecting(true)} />
      {collection && collection.provider === track.provider && collection.provider !== 'local' && <Button label={`${t('add-playlist')}: ${collection.title}`} muted disabled={busy} onPress={() => { void run(async () => { const service = await provider(track.provider); if (service instanceof SubsonicProvider || service instanceof YouTubeProvider || service instanceof NativeProvider) await service.addTracks(collection, [track]); }); }} />}
      {(track.provider === 'subsonic' || isNativeProvider(track.provider) && track.provider !== 'apple') && !track.downloadedUri && !track.nativeDownloaded && <Button label={busy ? t('downloading') : t('download')} muted disabled={busy} onPress={() => { void run(() => downloadTrack(track)); }} />}
      {(track.downloadedUri || track.nativeDownloaded) && <Button label={t('remove-download')} muted disabled={busy} onPress={() => { void run(() => removeAudio(track, true)); }} />}
      {isNativeProvider(track.provider) && <Button label={t('start-radio')} muted disabled={busy} onPress={() => { void run(async () => { const tracks = await new NativeProvider(track.provider as import('../music/types').NativeProviderId).radio(track); if (tracks.length) await playback.play(tracks[0], tracks); }); }} />}
      <Button label={t('share')} muted onPress={() => { void run(share); }} />
      {collection?.provider === 'local' && <Button label={t('remove')} muted disabled={busy} onPress={() => { void run(() => db.removeFromPlaylist(collection.id, track.id)); }} />}
      {track.provider === 'local' && <Button label={t('remove-local')} muted onPress={() => Alert.alert(t('remove-local'), t('confirm-remove'), [{ text: t('cancel'), style: 'cancel' }, { text: t('remove'), style: 'destructive', onPress: () => { if (playback.snapshot().current?.id === track.id) playback.stop(); void run(() => removeAudio(track)); } }])} />}
    </>}
  </ScrollView></SafeAreaView></Modal>;
}
