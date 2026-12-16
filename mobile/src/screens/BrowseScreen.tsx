import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppSymbol, Artwork, Button, CollectionCard, Empty, IconButton, Loading, TrackRow, ui } from '../components/primitives';
import { TrackMenu } from '../components/TrackMenu';
import { t } from '../i18n';
import { theme } from '../theme';
import { useAppStore } from '../store';
import { importAudio } from '../music/files';
import * as db from '../music/database';
import { playback, usePlayback } from '../music/playback';
import { provider } from '../music/providers';
import { uniqueCollections, uniqueTracks, nativeProviders, type Collection, type Feed, type ProviderId, type Track } from '../music/types';

type Tab = 'home' | 'search' | 'library';
type Filter = 'all' | 'favorites' | 'downloads' | 'playlists';
const blank: Feed = { tracks: [], collections: [] };

export function openCollection(router: ReturnType<typeof useRouter>, collection: Collection) {
  const { id, remoteId, provider, kind, title, subtitle, cover, count } = collection;
  router.push({ pathname: '/collection', params: { item: JSON.stringify({ id, remoteId, provider, kind, title, subtitle, cover, count }) } });
}

function activeProviderIds(store: ReturnType<typeof useAppStore>, tab: Tab): ProviderId[] {
  const ids: ProviderId[] = ['local'];
  if (tab !== 'library' || store.hasYouTube) ids.push('youtube');
  for (const id of nativeProviders) if (store.accounts.some(account => account.id === id && (account.connected || account.stored))) ids.push(id);
  if (store.hasSubsonic) ids.push('subsonic');
  const order: ProviderId[] = ['spotify', 'youtube', 'tidal', 'deezer', 'apple', 'subsonic', 'local'];
  return ids.sort((a, b) => order.indexOf(a) - order.indexOf(b));
}

async function fetchProviderFeed(id: ProviderId, tab: Tab, query: string, signal: AbortSignal): Promise<Feed> {
  const service = await provider(id);
  if (tab === 'search') return service.search(query, signal);
  if (tab === 'library') return service.library(signal);
  return service.home(signal);
}

type Continuation = { provider: ProviderId; token: string };
function encodeContinuations(items: Continuation[]) { return items.length ? JSON.stringify(items) : undefined; }
function decodeContinuations(value: string | undefined, fallback: ProviderId): Continuation[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as Continuation[];
    return Array.isArray(parsed) ? parsed.filter(item => item && typeof item.token === 'string' && typeof item.provider === 'string') : [];
  } catch { return [{ provider: fallback, token: value }]; }
}

export function BrowseScreen({ tab, onNavigate, onOpenPlayer }: { tab: Tab; onNavigate(tab: Tab): void; onOpenPlayer(): void }) {
  const store = useAppStore();
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [feed, setFeed] = useState<Feed>(blank);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [request, setRequest] = useState(0);
  const [selected, setSelected] = useState<Track | null>(null);
  const [creatingPlaylist, setCreatingPlaylist] = useState(false);
  const [playlistName, setPlaylistName] = useState('');
  const [savingPlaylist, setSavingPlaylist] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);
  const sourceKey = activeProviderIds(store, tab).join(',');
  const syncTracks = store.syncTracks;
  const visibleLoading = loading && !(tab === 'search' && !query.trim());
  const refresh = useCallback(() => { store.refresh(); setRequest(value => value + 1); }, [store]);

  useEffect(() => {
    if (!store.ready || (tab === 'library' && filter !== 'all' && filter !== 'playlists')) return;
    if (tab === 'search' && !query.trim()) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    const timer = setTimeout(() => {
      setLoading(true); setError(null); setFeed(blank);
      const sources = sourceKey.split(',').filter(Boolean) as ProviderId[];
      void Promise.allSettled(sources.map(id => fetchProviderFeed(id, tab, query.trim(), controller.signal))).then(results => {
        if (controller.signal.aborted) return;
        const successful = results.flatMap((result, index) => result.status === 'fulfilled' ? [{ id: sources[index], feed: result.value }] : []);
        const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
        if (!successful.length) throw failure?.reason || new Error('network-error');
        const feeds = successful.map(result => result.feed);
        const combined: Feed = {
          tracks: uniqueTracks(feeds.flatMap(item => item.tracks)),
          collections: uniqueCollections(feeds.flatMap(item => item.collections)),
          continuation: encodeContinuations(successful.flatMap(result => result.feed.continuation ? [{ provider: result.id, token: result.feed.continuation }] : [])),
        };
        setFeed(combined);
        void syncTracks(feeds.flatMap(item => item.tracks)).catch(() => {});
        setError(results.some(result => result.status === 'rejected') ? 'network-error' : null);
      }).catch(cause => {
        if (!controller.signal.aborted) setError(cause instanceof Error && ['login-required', 'session-expired', 'provider-unavailable', 'native-core-required', 'native-audio-unavailable', 'secure-connection-error', 'service-timeout', 'service-access-denied', 'rate-limited'].includes(cause.message) ? cause.message : 'network-error');
      }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, tab === 'search' ? 400 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [store.ready, store.revision, sourceKey, tab, filter, query, request, syncTracks]);

  const tracks = tab === 'search' && !query.trim() ? [] : tab === 'library' && filter !== 'all' ? filter === 'favorites' ? store.favorites : filter === 'downloads' ? store.library.filter(track => track.nativeDownloaded || track.downloadedUri || track.uri?.startsWith('file:')) : [] : tab === 'library' ? uniqueTracks([...store.library, ...feed.tracks]) : feed.tracks;
  const collections = tab === 'library' && filter === 'playlists' ? uniqueCollections([...store.playlists, ...feed.collections.filter(item => item.kind === 'playlist')]) : tab === 'library' ? [] : feed.collections;
  const play = (track: Track) => { void playback.play(track, tracks); };
  const more = async () => {
    if (!feed.continuation || loadingMore) return;
    const controller = controllerRef.current;
    if (!controller || controller.signal.aborted) return;
    setLoadingMore(true);
    try {
      const continuations = decodeContinuations(feed.continuation, store.source);
      const pages = await Promise.all(continuations.map(async item => ({ ...item, feed: await (await provider(item.provider)).more?.(item.token, controller.signal) })));
      if (!controller.signal.aborted) {
        const nextTracks = pages.flatMap(item => item.feed?.tracks.map(track => tab === 'library' && item.provider === 'youtube' ? { ...track, saved: true } : track) || []);
        const nextCollections = pages.flatMap(item => item.feed?.collections || []);
        void syncTracks(nextTracks).catch(() => {});
        setFeed(previous => ({ ...previous, tracks: uniqueTracks([...previous.tracks, ...nextTracks]), collections: uniqueCollections([...previous.collections, ...nextCollections]), continuation: encodeContinuations(pages.flatMap(item => item.feed?.continuation ? [{ provider: item.provider, token: item.feed.continuation }] : [])) }));
      }
    } catch { if (!controller.signal.aborted) setError('network-error'); } finally { setLoadingMore(false); }
  };
  const changeQuery = (value: string) => { setQuery(value); setFeed(blank); setError(null); setLoading(!!value.trim()); };
  const importFiles = async () => { try { await importAudio(); store.refresh(); } catch { setError('save-failed'); } };
  const createPlaylist = async () => {
    if (!playlistName.trim() || savingPlaylist) return;
    setSavingPlaylist(true);
    try { await db.createPlaylist(playlistName.trim()); setPlaylistName(''); setCreatingPlaylist(false); store.refresh(); }
    catch { setError('save-failed'); }
    finally { setSavingPlaylist(false); }
  };
  const header = <View style={ui.content}>
    <View style={[ui.between, styles.headerTop]}><View style={ui.flex}><Text style={ui.title}>{tab === 'home' ? t(greetingMessage()) : t(tab)}</Text>{tab === 'home' && <Text style={ui.muted}>{t('greeting')}</Text>}</View><IconButton label={t('settings')} glyph="⚙" onPress={() => router.push('/settings')} /></View>
    {tab === 'search' && <View style={styles.searchBox}><AppSymbol glyph="⌕" size={theme.type.icon} color={theme.color.searchText} /><TextInput autoCorrect={false} value={query} onChangeText={changeQuery} placeholder={t('search-placeholder')} placeholderTextColor={theme.color.searchPlaceholder} accessibilityLabel={t('search')} returnKeyType="search" style={styles.searchInput} />{!!query && <Pressable accessibilityRole="button" accessibilityLabel={t('clear-search')} onPress={() => changeQuery('')} style={styles.clearSearch}><AppSymbol glyph="×" size={theme.type.heading} color={theme.color.searchText} /></Pressable>}</View>}
    {tab === 'library' && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.sourceList}>{(['all', 'favorites', 'downloads', 'playlists'] as Filter[]).map(value => <FilterChip key={value} label={t(value === 'all' ? 'all-tracks' : value)} selected={filter === value} onPress={() => setFilter(value)} />)}</ScrollView>}
    {tab === 'library' && <View style={ui.row}><Button style={styles.flexButton} label={t('import')} muted onPress={() => { void importFiles(); }} /><Button style={styles.flexButton} label={t('new-playlist')} muted onPress={() => setCreatingPlaylist(true)} /></View>}
    {(error || store.error) && <View style={ui.card}><Text style={ui.error}>{t(error || store.error!)}</Text><Button label={t('retry')} muted onPress={() => { store.clearError(); refresh(); }} /></View>}
    {tab === 'home' && !!store.recent.length && <View style={styles.recentSection}><Text style={ui.heading}>{t('recent')}</Text><View style={styles.recentGrid}>{store.recent.slice(0, 6).map(track => <Pressable key={track.id} accessibilityRole="button" accessibilityLabel={`${t('play')}: ${track.title}`} style={styles.recent} onPress={() => { void playback.play(track, store.recent); }}><Artwork item={track} size={theme.size.coverSmall} /><View style={ui.flex}><Text style={ui.text} numberOfLines={2}>{track.title}</Text><Text style={ui.small} numberOfLines={1}>{track.artist}</Text></View></Pressable>)}</View></View>}
    {!!collections.length && <><Text style={ui.heading}>{t('collections')}</Text><FlatList horizontal data={collections} keyExtractor={item => item.id} renderItem={({ item }) => <CollectionCard item={item} onPress={() => openCollection(router, item)} />} showsHorizontalScrollIndicator={false} /></>}
    {!!tracks.length && <View style={ui.between}><Text style={ui.heading}>{t(tab === 'home' ? 'discover' : 'all-tracks')}</Text><IconButton label={t('shuffle')} glyph="⤨" onPress={() => { playback.toggleShuffle(); if (tracks[0]) play(tracks[Math.floor(Math.random() * tracks.length)]); }} /></View>}
    {visibleLoading && <Loading />}
  </View>;
  return <SafeAreaView style={ui.screen} edges={['top', 'bottom']}><FlatList data={tracks} keyExtractor={track => track.id} ListHeaderComponent={header} renderItem={({ item }) => <TrackRow track={item} onPress={() => play(item)} onMore={() => setSelected(item)} />} initialNumToRender={14} maxToRenderPerBatch={12} windowSize={7} keyboardShouldPersistTaps="handled" refreshing={visibleLoading} onRefresh={refresh}
    ListEmptyComponent={!visibleLoading && !error && !collections.length ? tab === 'search' && !query.trim() ? <SearchCategories onSearch={changeQuery} /> : <Empty title={t(tab === 'search' ? 'empty-search' : 'empty-library')} copy={t(tab === 'search' ? 'empty-search-copy' : 'empty-library-copy')}>{tab !== 'search' && <Button label={t('import')} onPress={() => { void importFiles(); }} />}</Empty> : null}
    ListFooterComponent={feed.continuation && (tab !== 'library' || filter === 'all') ? <View style={ui.content}><Button label={t(loadingMore ? 'loading' : 'load-more')} muted disabled={loadingMore} onPress={() => { void more(); }} /></View> : null} />
    <MiniPlayer onPress={onOpenPlayer} />
    <View style={styles.tabs}>{(['home', 'search', 'library'] as Tab[]).map((value, index) => <Pressable key={value} accessibilityRole="tab" accessibilityState={{ selected: tab === value }} onPress={() => onNavigate(value)} style={styles.tab}><AppSymbol glyph={['⌂', '⌕', '▤'][index]} size={theme.type.icon} color={tab === value ? theme.color.accent : theme.color.muted} /><Text style={[ui.small, tab === value && styles.active]}>{t(value)}</Text></Pressable>)}</View>
    <TrackMenu track={selected} onClose={() => setSelected(null)} />
    <Modal visible={creatingPlaylist} animationType="slide" onRequestClose={() => setCreatingPlaylist(false)}><View style={ui.screen}><View style={ui.modal}><View style={ui.between}><Text style={[ui.heading, ui.flex]}>{t('new-playlist')}</Text><IconButton glyph="×" label={t('close')} onPress={() => setCreatingPlaylist(false)} /></View><TextInput autoFocus value={playlistName} onChangeText={setPlaylistName} accessibilityLabel={t('playlist-name')} placeholder={t('playlist-name')} placeholderTextColor={theme.color.muted} style={ui.input} returnKeyType="done" onSubmitEditing={() => { void createPlaylist(); }} /><Button label={t('create')} disabled={savingPlaylist || !playlistName.trim()} onPress={() => { void createPlaylist(); }} /></View></View></Modal>
  </SafeAreaView>;
}

export function MiniPlayer({ onPress }: { onPress(): void }) {
  const state = usePlayback();
  const track = state.current;
  if (!track) return null;
  const progress = state.duration ? Math.max(0, Math.min(100, state.position / state.duration * 100)) : 0;
  return <View style={styles.mini}><View style={styles.miniTop}><Pressable style={[ui.row, ui.flex]} accessibilityRole="button" accessibilityLabel={t('return-player')} onPress={onPress}><Artwork item={track} /><View style={ui.flex}><Text style={ui.text} numberOfLines={1}>{track.title}</Text><Text style={ui.small} numberOfLines={1}>{state.error ? t(state.error) : state.buffering ? t('buffering') : track.artist}</Text></View></Pressable><IconButton label={t(state.playing ? 'pause' : 'play')} glyph={state.playing ? 'Ⅱ' : '▶'} onPress={() => playback.toggle()} /><IconButton label={t('next')} glyph="›|" onPress={() => playback.next()} /></View><View style={styles.progressTrack}><View style={[styles.progressValue, { width: `${progress}%` }]} /></View></View>;
}
function greetingMessage() {
  const hour = new Date().getHours();
  return hour < 12 ? 'greeting-morning' : hour < 18 ? 'greeting-afternoon' : 'greeting-evening';
}
function FilterChip({ label, selected, onPress }: { label: string; selected: boolean; onPress(): void }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress} style={[styles.chip, selected && styles.selectedChip]}><Text style={[styles.chipText, selected && styles.selectedChipText]}>{label}</Text></Pressable>;
}
function SearchCategories({ onSearch }: { onSearch(value: string): void }) {
  const categories = [
    { key: 'category-brazilian', color: theme.color.categories[0] },
    { key: 'category-pop', color: theme.color.categories[1] },
    { key: 'category-rock', color: theme.color.categories[2] },
    { key: 'category-rap', color: theme.color.categories[3] },
    { key: 'category-focus', color: theme.color.categories[4] },
    { key: 'category-electronic', color: theme.color.categories[5] },
  ];
  return <View style={styles.categorySection}><Text style={ui.heading}>{t('browse-categories')}</Text><View style={styles.categoryGrid}>{categories.map(category => {
    const label = t(category.key);
    return <Pressable key={category.key} accessibilityRole="button" accessibilityLabel={`${t('search')}: ${label}`} onPress={() => onSearch(label)} style={({ pressed }) => [styles.categoryCard, { backgroundColor: category.color }, pressed && styles.pressed]}><Text style={styles.categoryText}>{label}</Text></Pressable>;
  })}</View></View>;
}
const styles = StyleSheet.create({
  headerTop: { alignItems: 'flex-start' },
  sourceList: { gap: theme.space.sm, paddingRight: theme.space.xl },
  chip: { minHeight: theme.size.touch - theme.space.sm, paddingHorizontal: theme.space.lg, borderRadius: theme.radius.round, backgroundColor: theme.color.raised, alignItems: 'center', justifyContent: 'center' },
  selectedChip: { backgroundColor: theme.color.searchField },
  chipText: { color: theme.color.text, fontSize: theme.type.small, fontWeight: '600' },
  selectedChipText: { color: theme.color.searchText },
  searchBox: { minHeight: theme.size.touch + theme.space.xs, flexDirection: 'row', alignItems: 'center', paddingHorizontal: theme.space.md, borderRadius: theme.radius.md, backgroundColor: theme.color.searchField },
  searchInput: { flex: 1, minWidth: 0, color: theme.color.searchText, fontSize: theme.type.body, paddingVertical: theme.space.md },
  clearSearch: { width: theme.size.touch - theme.space.sm, height: theme.size.touch - theme.space.sm, alignItems: 'center', justifyContent: 'center' },
  recentSection: { gap: theme.space.md },
  recentGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.sm },
  recent: { width: '48%', minHeight: theme.size.recentTile, paddingRight: theme.space.sm, flexDirection: 'row', alignItems: 'center', gap: theme.space.sm, overflow: 'hidden', backgroundColor: theme.color.raised, borderRadius: theme.radius.sm },
  categorySection: { paddingHorizontal: theme.space.xl, paddingTop: theme.space.lg, gap: theme.space.md },
  categoryGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.sm },
  categoryCard: { width: '48%', height: theme.size.category, padding: theme.space.lg, borderRadius: theme.radius.md, justifyContent: 'flex-start' },
  categoryText: { color: theme.color.text, fontSize: theme.type.heading, fontWeight: '700' },
  pressed: { opacity: 0.82 },
  mini: { backgroundColor: theme.color.player, marginHorizontal: theme.space.sm, marginTop: theme.space.xs, marginBottom: theme.space.xs, borderRadius: theme.radius.md, overflow: 'hidden' },
  miniTop: { flexDirection: 'row', alignItems: 'center', paddingLeft: theme.space.sm },
  progressTrack: { height: theme.space.xs, backgroundColor: theme.color.border },
  progressValue: { height: theme.space.xs, backgroundColor: theme.color.text },
  tabs: { flexDirection: 'row', paddingTop: theme.space.sm, backgroundColor: theme.color.black },
  tab: { flex: 1, alignItems: 'center', minHeight: theme.size.touch + theme.space.sm, justifyContent: 'center', gap: theme.space.xs },
  active: { color: theme.color.accent }, flexButton: { flex: 1, minWidth: 0 },
});
