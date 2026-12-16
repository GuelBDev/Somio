import { useEffect, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Slider from '@react-native-community/slider';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppSymbol, Artwork, Button, Empty, IconButton, Loading, TrackRow, formatTime, ui } from '../components/primitives';
import { TrackMenu } from '../components/TrackMenu';
import { t } from '../i18n';
import { theme } from '../theme';
import { useAppStore } from '../store';
import { lyrics } from '../music/lyrics';
import { playback, usePlayback } from '../music/playback';
import type { LyricsLine } from '../music/types';

export default function PlayerRoute() {
  const state = usePlayback();
  const store = useAppStore();
  const router = useRouter();
  const { width, height } = useWindowDimensions();
  const [queue, setQueue] = useState(false);
  const [showLyrics, setShowLyrics] = useState(false);
  const [menu, setMenu] = useState(false);
  const [loadedLyric, setLyric] = useState<{ id: string; plain: string; lines: LyricsLine[] } | null>(null);
  const track = state.current;
  useEffect(() => {
    if (!showLyrics || !track) return;
    const controller = new AbortController();
    void lyrics(track, controller.signal).then(value => { if (!controller.signal.aborted) setLyric({ id: track.id, ...value }); }).catch(() => { if (!controller.signal.aborted) setLyric({ id: track.id, plain: '', lines: [] }); });
    return () => controller.abort();
  }, [showLyrics, track]);
  if (!track) return <SafeAreaView style={ui.screen}><Empty title={t('no-track')}><Button label={t('back')} onPress={() => router.back()} /></Empty></SafeAreaView>;
  const lyric = loadedLyric?.id === track.id ? loadedLyric : null;
  const loadingLyrics = showLyrics && !lyric;
  const sleep = () => Alert.alert(t('sleep'), '', [...[15, 30, 60].map(count => ({ text: t('minutes', { count }), onPress: () => playback.setSleep(count) })), { text: t('sleep-off'), onPress: () => playback.setSleep(null) }, { text: t('cancel'), style: 'cancel' }]);
  const activeLyric = lyric?.lines.findLastIndex(line => line.time <= state.position) ?? -1;
  const artworkSize = Math.max(theme.size.card, Math.min(width - theme.space.xxl * 2, height * 0.4));
  return <SafeAreaView style={ui.screen} edges={['top', 'bottom']}><ScrollView contentContainerStyle={[ui.content, styles.playerContent]}>
    <View style={styles.playerTop}><IconButton glyph="⌄" label={t('close')} onPress={() => router.back()} /><View style={styles.playerSource}><Text style={styles.playerSourceTitle}>{t('now-playing')}</Text><Text style={ui.small}>{t(track.provider)}</Text></View><IconButton glyph="⋯" label={t('track-menu')} onPress={() => setMenu(true)} /></View>
    <View style={styles.artworkStage}><Artwork item={track} size={artworkSize} /></View>
    <View style={styles.trackHeader}><View style={ui.flex}><Text style={ui.heading} numberOfLines={2}>{track.title}</Text><Text style={ui.muted} numberOfLines={1}>{track.artist}</Text></View><IconButton label={t(store.liked.includes(track.id) ? 'remove-favorite' : 'add-favorite')} glyph={store.liked.includes(track.id) ? '♥' : '♡'} active={store.liked.includes(track.id)} onPress={() => { void store.toggleLike(track).catch(() => Alert.alert(t('error'), t('save-failed'))); }} /></View>
    {state.error && <View style={ui.card}><Text style={ui.error}>{t(state.error)}</Text><Button label={t('retry')} onPress={() => { void playback.play(track); }} /></View>}
    <View><Slider accessibilityLabel={t('seek')} minimumValue={0} maximumValue={Math.max(state.duration, 1)} value={Math.min(state.position, state.duration)} onSlidingComplete={position => playback.seek(position)} minimumTrackTintColor={theme.color.accent} maximumTrackTintColor={theme.color.border} thumbTintColor={theme.color.text} disabled={!state.duration} /><View style={ui.between}><Text style={ui.small}>{formatTime(state.position)}</Text><Text style={ui.small}>{formatTime(state.duration)}</Text></View></View>
    <View style={styles.transport}><IconButton label={t('shuffle')} glyph="⤨" active={state.shuffle} onPress={() => playback.toggleShuffle()} /><IconButton label={t('previous')} glyph="|‹" onPress={() => playback.previous()} /><Pressable accessibilityRole="button" accessibilityLabel={t(state.playing ? 'pause' : 'play')} onPress={() => playback.toggle()} style={({ pressed }) => [styles.playControl, pressed && styles.pressed]}><AppSymbol glyph={state.playing ? 'Ⅱ' : '▶'} size={theme.type.heading} color={theme.color.black} /></Pressable><IconButton label={t('next')} glyph="›|" onPress={() => playback.next()} /><IconButton label={t(state.repeat === 'none' ? 'repeat-none' : state.repeat === 'one' ? 'repeat-one' : 'repeat-all')} glyph={state.repeat === 'one' ? '↻¹' : '↻'} active={state.repeat !== 'none'} onPress={() => playback.cycleRepeat()} /></View>
    {state.buffering && <Loading />}
    <View style={ui.row}><Text style={ui.small}>{t('volume')}</Text><Slider accessibilityLabel={t('volume')} style={ui.flex} minimumValue={0} maximumValue={1} value={state.volume} onSlidingComplete={value => playback.setVolume(value)} minimumTrackTintColor={theme.color.accent} maximumTrackTintColor={theme.color.border} thumbTintColor={theme.color.text} /></View>
    <View style={ui.between}><Button label={t('queue')} muted onPress={() => setQueue(true)} /><IconButton glyph="◷" label={t('sleep')} active={!!state.sleepAt} onPress={sleep} /><Button label={t('lyrics')} muted={!showLyrics} onPress={() => setShowLyrics(value => !value)} /></View>
    {showLyrics && <View style={ui.card}>{loadingLyrics ? <Loading /> : lyric?.lines.length ? lyric.lines.map((line, index) => <Text key={`${line.time}:${index}`} onPress={() => playback.seek(line.time)} accessibilityRole="button" style={[ui.heading, { color: activeLyric === index ? theme.color.accent : theme.color.muted, paddingVertical: theme.space.sm }]}>{line.text || '♪'}</Text>) : <Text style={ui.muted}>{lyric?.plain || t('lyrics-empty')}</Text>}</View>}
  </ScrollView><TrackMenu track={menu ? track : null} onClose={() => setMenu(false)} />
    <Modal visible={queue} animationType="slide" onRequestClose={() => setQueue(false)}><SafeAreaView style={ui.screen}><View style={ui.content}><View style={ui.between}><Text style={ui.heading}>{t('queue')}</Text><IconButton glyph="×" label={t('close')} onPress={() => setQueue(false)} /></View></View><FlatList data={state.queue} keyExtractor={(item, index) => `${item.id}:${index}`} ListEmptyComponent={<Empty title={t('queue-empty')} />} renderItem={({ item, index }) => <TrackRow track={item} active={index === state.index} onPress={() => { void playback.play(item, state.queue, index); }} onMore={index !== state.index ? () => playback.removeFromQueue(index) : undefined} />} /></SafeAreaView></Modal>
  </SafeAreaView>;
}
const styles = StyleSheet.create({
  playerContent: { flexGrow: 1, justifyContent: 'space-between' },
  playerTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  playerSource: { alignItems: 'center', gap: theme.space.xs },
  playerSourceTitle: { color: theme.color.text, fontSize: theme.type.small, fontWeight: '700' },
  artworkStage: { alignItems: 'center', paddingVertical: theme.space.md },
  trackHeader: { flexDirection: 'row', alignItems: 'center', gap: theme.space.md, marginTop: theme.space.sm },
  transport: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.xs },
  playControl: { width: theme.size.player, height: theme.size.player, borderRadius: theme.radius.round, backgroundColor: theme.color.accent, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.78 },
});
