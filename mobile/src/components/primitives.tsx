import { memo, type PropsWithChildren } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import { t } from '../i18n';
import { theme } from '../theme';
import type { Collection, Track } from '../music/types';

export const ui = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.color.background },
  content: { padding: theme.space.xl, gap: theme.space.lg, paddingBottom: theme.space.xxl },
  row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.md },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.md },
  flex: { flex: 1, minWidth: 0 },
  title: { fontSize: theme.type.title, fontWeight: '700', color: theme.color.text },
  heading: { fontSize: theme.type.heading, fontWeight: '600', color: theme.color.text },
  text: { fontSize: theme.type.body, color: theme.color.text },
  muted: { fontSize: theme.type.body, color: theme.color.muted, lineHeight: theme.space.xl },
  small: { fontSize: theme.type.small, color: theme.color.muted },
  input: { minHeight: theme.size.touch, borderRadius: theme.radius.md, backgroundColor: theme.color.surface, padding: theme.space.lg, color: theme.color.text, fontSize: theme.type.body },
  card: { backgroundColor: theme.color.surface, borderRadius: theme.radius.md, padding: theme.space.lg, gap: theme.space.md },
  section: { marginTop: theme.space.lg, marginBottom: theme.space.sm },
  error: { color: theme.color.danger, fontSize: theme.type.body },
  modal: { flex: 1, backgroundColor: theme.color.background, padding: theme.space.xl, gap: theme.space.lg },
  divider: { height: 1, backgroundColor: theme.color.border },
});
export function Button({ label, onPress, muted = false, disabled = false, style }: { label: string; onPress(): void; muted?: boolean; disabled?: boolean; style?: StyleProp<ViewStyle> }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.button, muted && styles.mutedButton, { opacity: pressed || disabled ? 0.55 : 1 }, style]}><Text style={[styles.buttonText, muted && { color: theme.color.text }]}>{label}</Text></Pressable>;
}
export function IconButton({ label, glyph, onPress, active = false, disabled = false }: { label: string; glyph: string; onPress(): void; active?: boolean; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: active, disabled }} disabled={disabled} onPress={onPress} style={styles.iconButton}><AppSymbol glyph={glyph} size={theme.type.icon} color={active ? theme.color.accent : theme.color.text} opacity={disabled ? 0.35 : 1} /></Pressable>;
}
const symbols: Record<string, SymbolViewProps['name']> = {
  '⚙': { ios: 'gearshape', android: 'settings', web: 'settings' }, '⤨': { ios: 'shuffle', android: 'shuffle', web: 'shuffle' },
  '⌂': { ios: 'house', android: 'home', web: 'home' }, '⌕': { ios: 'magnifyingglass', android: 'search', web: 'search' },
  '▤': { ios: 'music.note.list', android: 'library_music', web: 'library_music' }, 'Ⅱ': { ios: 'pause.fill', android: 'pause', web: 'pause' },
  '▶': { ios: 'play.fill', android: 'play_arrow', web: 'play_arrow' }, '›|': { ios: 'forward.end.fill', android: 'skip_next', web: 'skip_next' },
  '|‹': { ios: 'backward.end.fill', android: 'skip_previous', web: 'skip_previous' }, '⋯': { ios: 'ellipsis', android: 'more_horiz', web: 'more_horiz' },
  '×': { ios: 'xmark', android: 'close', web: 'close' }, '‹': { ios: 'chevron.left', android: 'arrow_back', web: 'arrow_back' }, '⌄': { ios: 'chevron.down', android: 'keyboard_arrow_down', web: 'keyboard_arrow_down' },
  '↗': { ios: 'arrow.up.right', android: 'open_in_new', web: 'open_in_new' }, '♥': { ios: 'heart.fill', android: 'favorite', web: 'favorite' },
  '♡': { ios: 'heart', android: 'favorite_border', web: 'favorite_border' }, '↻': { ios: 'repeat', android: 'repeat', web: 'repeat' },
  '↻¹': { ios: 'repeat.1', android: 'repeat_one', web: 'repeat_one' }, '◷': { ios: 'clock', android: 'schedule', web: 'schedule' },
  '✎': { ios: 'pencil', android: 'edit', web: 'edit' }, '⌫': { ios: 'trash', android: 'delete', web: 'delete' },
};
export function AppSymbol({ glyph, size = theme.type.icon, color = theme.color.text, opacity = 1 }: { glyph: string; size?: number; color?: string; opacity?: number }) {
  return <SymbolView name={symbols[glyph] || symbols['▶']} size={size} tintColor={color} style={{ width: size, height: size, opacity }} />;
}
export const Artwork = memo(function Artwork({ item, size = theme.size.cover }: { item: { cover?: string; title: string }; size?: number }) {
  return item.cover ? <Image accessibilityIgnoresInvertColors source={{ uri: item.cover }} style={{ width: size, height: size, borderRadius: theme.radius.sm, backgroundColor: theme.color.raised }} /> : <View style={[styles.artwork, { width: size, height: size }]}><Text style={styles.artworkGlyph}>{item.title.slice(0, 1).toUpperCase() || '♪'}</Text></View>;
});
export const TrackRow = memo(function TrackRow({ track, onPress, onMore, active = false, detail }: { track: Track; onPress(): void; onMore?(): void; active?: boolean; detail?: string }) {
  return <View style={styles.trackRow}><Pressable accessibilityRole="button" accessibilityLabel={`${t('play')}: ${track.title}, ${track.artist}`} disabled={track.playable === false} accessibilityState={{ disabled: track.playable === false }} onPress={onPress} style={[ui.row, ui.flex, track.playable === false && { opacity: 0.5 }]}><Artwork item={track} /><View style={ui.flex}><Text numberOfLines={1} style={[ui.text, active && { color: theme.color.accent }]}>{track.title}</Text><Text numberOfLines={1} style={ui.small}>{detail || `${track.artist} · ${t(track.provider)}`}</Text></View><Text style={ui.small}>{formatTime(track.duration)}</Text></Pressable>{onMore && <IconButton label={t('track-menu')} glyph="⋯" onPress={onMore} />}</View>;
});
export function CollectionCard({ item, onPress }: { item: Collection; onPress(): void }) {
  return <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={item.title} style={styles.collection}><Artwork item={item} size={theme.size.card} /><Text style={ui.text} numberOfLines={1}>{item.title}</Text><Text style={ui.small} numberOfLines={1}>{item.subtitle || t(item.kind === 'artist' ? 'artists' : item.kind === 'playlist' ? 'playlists' : 'collections')}</Text></Pressable>;
}
export function Empty({ title, copy, children }: PropsWithChildren<{ title: string; copy?: string }>) {
  return <View style={styles.empty}><Text style={ui.heading}>{title}</Text>{copy && <Text style={[ui.muted, { textAlign: 'center' }]}>{copy}</Text>}{children}</View>;
}
export function Loading() { return <ActivityIndicator style={{ padding: theme.space.xl }} color={theme.color.accent} accessibilityLabel={t('loading')} />; }
export function formatTime(value: number) { return Number.isFinite(value) && value > 0 ? `${Math.floor(value / 60)}:${Math.floor(value % 60).toString().padStart(2, '0')}` : '—'; }
const styles = StyleSheet.create({
  button: { minHeight: theme.size.touch, borderRadius: theme.radius.round, backgroundColor: theme.color.accent, paddingHorizontal: theme.space.xl, paddingVertical: theme.space.md, alignItems: 'center', justifyContent: 'center' },
  mutedButton: { backgroundColor: theme.color.raised }, buttonText: { color: theme.color.black, fontWeight: '700', fontSize: theme.type.body },
  iconButton: { width: theme.size.touch, height: theme.size.touch, alignItems: 'center', justifyContent: 'center' },
  artwork: { backgroundColor: theme.color.raised, borderRadius: theme.radius.sm, alignItems: 'center', justifyContent: 'center' }, artworkGlyph: { color: theme.color.accent, fontSize: theme.type.heading, fontWeight: '700' },
  trackRow: { flexDirection: 'row', alignItems: 'center', minHeight: theme.size.touch + theme.space.xl, paddingHorizontal: theme.space.xl, gap: theme.space.sm },
  collection: { width: theme.size.card, gap: theme.space.sm, marginRight: theme.space.lg }, empty: { padding: theme.space.xxl, alignItems: 'center', gap: theme.space.lg },
});
