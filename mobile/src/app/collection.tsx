import { useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Modal, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Artwork, Button, CollectionCard, Empty, IconButton, Loading, TrackRow, ui } from '../components/primitives';
import { TrackMenu } from '../components/TrackMenu';
import { MiniPlayer, openCollection } from '../screens/BrowseScreen';
import { t } from '../i18n';
import { theme } from '../theme';
import { useAppStore } from '../store';
import { provider } from '../music/providers';
import { NativeProvider } from '../music/providers/native';
import { YouTubeProvider } from '../music/providers/youtube';
import { playback } from '../music/playback';
import * as db from '../music/database';
import { nativeProviders, uniqueTracks, type ArtistDetail, type Collection, type Track } from '../music/types';

export default function CollectionRoute() {
  const { item } = useLocalSearchParams<{ item?: string }>();
  const router = useRouter();
  const store = useAppStore();
  const syncTracks = store.syncTracks;
  const collection = useMemo(() => {
    try { const value = JSON.parse(item || '{}') as Collection; return ['local', 'youtube', 'subsonic', ...nativeProviders].includes(value.provider) && ['album', 'playlist', 'artist'].includes(value.kind) && typeof value.id === 'string' ? value : null; } catch { return null; }
  }, [item]);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [artist, setArtist] = useState<ArtistDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Track | null>(null);
  const [request, setRequest] = useState(0);
  const [renaming, setRenaming] = useState(false);
  const [renameText, setRenameText] = useState('');
  const [displayTitle, setDisplayTitle] = useState<string | null>(null);
  const [savingName, setSavingName] = useState(false);
  useEffect(() => {
    if (!collection) return;
    const controller = new AbortController();
    void Promise.resolve().then(async () => {
      setLoading(true); setError(null);
      const service = await provider(collection.provider);
      let loadedTracks: Track[];
      if (collection.kind === 'artist' && service instanceof NativeProvider) {
        const detail = await service.artist(collection.remoteId || '', controller.signal);
        loadedTracks = uniqueTracks(detail.tracks);
        if (!controller.signal.aborted) setArtist(detail);
      } else if (collection.kind === 'artist' && service instanceof YouTubeProvider) {
        const detail = await service.artist(collection, controller.signal);
        loadedTracks = uniqueTracks(detail.tracks);
        if (!controller.signal.aborted) setArtist(detail);
      } else {
        const rows = await service.collection(collection, controller.signal);
        loadedTracks = uniqueTracks(rows);
        if (!controller.signal.aborted) setArtist(null);
      }
      if (!controller.signal.aborted) { setTracks(loadedTracks); void syncTracks(loadedTracks).catch(() => {}); }
    }).catch(() => { if (!controller.signal.aborted) setError('network-error'); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [collection, request, store.revision, syncTracks]);
  const remove = () => {
    if (!collection) return;
    Alert.alert(t('remove-playlist'), displayTitle || collection.title, [{ text: t('cancel'), style: 'cancel' }, { text: t('delete'), style: 'destructive', onPress: () => { void db.deletePlaylist(collection.id).then(() => { store.refresh(); router.back(); }).catch(() => setError('save-failed')); } }]);
  };
  const saveName = async () => {
    if (!collection || !renameText.trim() || savingName) return;
    setSavingName(true);
    try { await db.renamePlaylist(collection.id, renameText.trim()); setDisplayTitle(renameText.trim()); setRenaming(false); setRenameText(''); store.refresh(); }
    catch { setError('save-failed'); }
    finally { setSavingName(false); }
  };
  const title = displayTitle || artist?.name || collection?.title || '';
  const visibleLoading = !!collection && loading;
  const visibleError = error || (!collection ? 'network-error' : null);
  const play = () => { if (tracks.length) void playback.play(tracks[0], tracks); };
  const shuffle = () => {
    if (!tracks.length) return;
    playback.toggleShuffle();
    void playback.play(tracks[Math.floor(Math.random() * tracks.length)], tracks);
  };
  const header = <View style={ui.content}>
    <View style={ui.between}><IconButton glyph="‹" label={t('back')} onPress={() => router.back()} /><View style={ui.flex}><Text style={ui.small}>{collection?.kind === 'artist' ? t('artists') : collection?.kind === 'playlist' ? t('playlists') : t('collections')}</Text><Text style={ui.heading} numberOfLines={2}>{title}</Text></View>{collection?.provider === 'local' && collection.kind === 'playlist' && <><IconButton glyph="✎" label={t('rename')} onPress={() => { setRenameText(title); setRenaming(true); }} /><IconButton glyph="⌫" label={t('delete')} onPress={remove} /></>}</View>
    {collection?.kind === 'artist' ? <>
      <View style={styles.artistHero}><Artwork item={{ title, cover: artist?.cover || collection.cover }} size={236} /><Text style={[ui.muted, styles.artistSummary]}>{artist?.monthlyListeners ? t('monthly-listeners', { count: artist.monthlyListeners.toLocaleString() }) : t('artists')}</Text>{!!artist?.biography && <Text style={ui.text}>{artist.biography}</Text>}</View>
      <View style={ui.row}><Button style={styles.action} label={t('play')} disabled={!tracks.length} onPress={play} /><Button style={styles.action} label={t('shuffle')} muted disabled={!tracks.length} onPress={shuffle} /></View>
      {!!artist?.albums.length && <><Text style={ui.heading}>{t('albums')}</Text><FlatList horizontal data={artist.albums} keyExtractor={album => album.id} renderItem={({ item: album }) => <CollectionCard item={album} onPress={() => openCollection(router, album)} />} showsHorizontalScrollIndicator={false} /></>}
      <Text style={ui.heading}>{t('popular-tracks')}</Text>
    </> : <>
      {collection?.cover && <Artwork item={{ title, cover: collection.cover }} size={theme.size.card} />}
      <Text style={ui.muted}>{t('track-count', { count: tracks.length })}</Text>
      <View style={ui.row}><Button style={styles.action} label={t('play')} disabled={!tracks.length} onPress={play} /><Button style={styles.action} label={t('shuffle')} muted disabled={!tracks.length} onPress={shuffle} /></View>
    </>}
    {visibleError && <><Text style={ui.error}>{t(visibleError)}</Text><Button label={t('retry')} onPress={() => setRequest(value => value + 1)} /></>}
    {visibleLoading && <Loading />}
  </View>;
  return <SafeAreaView style={ui.screen} edges={['top', 'bottom']}><FlatList data={tracks} keyExtractor={track => track.id} refreshing={loading} onRefresh={() => setRequest(value => value + 1)} ListHeaderComponent={header}
    ListEmptyComponent={!visibleLoading ? <Empty title={t(collection?.kind === 'artist' ? 'empty-search' : 'empty-library')} /> : null} renderItem={({ item: track }) => <TrackRow track={track} onPress={() => { void playback.play(track, tracks); }} onMore={() => setSelected(track)} />} />
    <MiniPlayer onPress={() => router.push('/player')} /><TrackMenu track={selected} collection={collection || undefined} onClose={() => setSelected(null)} />
    <Modal visible={renaming} animationType="slide" onRequestClose={() => setRenaming(false)}><View style={ui.screen}><View style={ui.modal}><View style={ui.between}><Text style={[ui.heading, ui.flex]}>{t('rename')}</Text><IconButton glyph="×" label={t('close')} onPress={() => setRenaming(false)} /></View><TextInput autoFocus value={renameText} onChangeText={setRenameText} accessibilityLabel={t('playlist-name')} placeholder={t('playlist-name')} placeholderTextColor={theme.color.muted} style={ui.input} returnKeyType="done" onSubmitEditing={() => { void saveName(); }} /><Button label={t('save')} disabled={savingName || !renameText.trim()} onPress={() => { void saveName(); }} /></View></View></Modal>
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  artistHero: { alignItems: 'center', gap: theme.space.md },
  artistSummary: { textAlign: 'center' },
  action: { flex: 1, minWidth: 0 },
});
