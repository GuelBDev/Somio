import { createAudioPlayer, setAudioModeAsync, type AudioPlayer, type AudioStatus } from 'expo-audio';
import { useSyncExternalStore } from 'react';
import * as db from './database';
import { hydrateTrack, provider } from './providers';
import { SubsonicProvider } from './providers/subsonic';
import type { Track } from './types';
import { releaseSource } from './core';
import { isNativeProvider } from './types';
import { activateEngine, engineCommand, listenToEngine, stopEngine, type NativeSnapshot } from './native-engine';

export type PlaybackState = {
  current: Track | null; queue: Track[]; index: number; playing: boolean;
  buffering: boolean; position: number; duration: number; error: string | null;
  shuffle: boolean; repeat: 'none' | 'all' | 'one'; volume: number; sleepAt: number | null; loadId: number;
};

/** Owns all playback. Screens observe snapshots; no screen drives an audio element directly. */
class Playback {
  private state: PlaybackState = { current: null, queue: [], index: 0, playing: false, buffering: false, position: 0, duration: 0, error: null, shuffle: false, repeat: 'none', volume: 1, sleepAt: null, loadId: 0 };
  private listeners = new Set<() => void>();
  private audio?: AudioPlayer;
  private generation = 0;
  private loadTimer?: ReturnType<typeof setTimeout>;
  private sleepTimer?: ReturnType<typeof setTimeout>;
  private resolvedSource?: string;
  private recorded?: string;
  private scrobbled?: string;
  private ready?: Promise<void>;
  private persistTimer?: ReturnType<typeof setTimeout>;
  private visited = new Set<number>();
  private listened = 0;
  private lastProgress = 0;
  private intentToPlay = false;
  private nativeMode = false;
  private nativeLoading = false;
  private nativeGeneration = 0;
  private nativeSubscription?: { remove(): void };
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.state;

  private update(patch: Partial<PlaybackState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(listener => listener());
  }

  initialize() {
    this.ready ??= (async () => {
      await setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: 'doNotMix', shouldRouteThroughEarpiece: false });
      this.nativeSubscription ??= listenToEngine(state => this.engineStatus(state));
      const saved = await db.preference<Partial<PlaybackState>>('player', {});
      // Restoring the queue never starts playback without a user gesture.
      const queue = saved.queue || [];
      const index = Math.max(0, Math.min(saved.index || 0, queue.length - 1));
      this.update({ queue, index, current: queue[index] || null, shuffle: !!saved.shuffle, repeat: saved.repeat || 'none', volume: saved.volume ?? 1 });
    })().catch(error => {
      // A transient native initialization failure must not disable every later play attempt.
      this.ready = undefined;
      throw error;
    });
    return this.ready;
  }

  private persist() {
    clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => {
      const { queue, index, repeat, shuffle, volume } = this.state;
      void db.setPreference('player', { queue: queue.map(db.sanitizeTrack), index, repeat, shuffle, volume }).catch(() => this.update({ error: 'save-failed' }));
    }, 350);
  }

  async play(track: Track, queue?: Track[], queueIndex?: number) {
    let generation: number | undefined;
    let stage = 'initialize';
    try {
      await this.initialize();
      generation = ++this.generation;
      this.intentToPlay = true;
      if (this.nativeMode && !isNativeProvider(track.provider)) { this.nativeMode = false; await stopEngine(); }
      this.audio?.pause();
      this.audio?.setActiveForLockScreen(false);
      this.audio?.remove();
      this.audio = undefined;
      const previousSource = this.resolvedSource;
      this.resolvedSource = undefined;
      await releaseSource(previousSource);
      if (generation !== this.generation) return;
      clearTimeout(this.loadTimer);
      const nextQueue = queue?.length ? queue : this.state.queue.some(item => item.id === track.id) ? this.state.queue : [track];
      const index = queueIndex ?? Math.max(0, nextQueue.findIndex(item => item.id === track.id));
      if (queue || nextQueue !== this.state.queue) this.visited.clear();
      this.visited.add(index);
      this.recorded = undefined;
      this.scrobbled = undefined;
      this.listened = 0;
      this.lastProgress = Date.now();
      this.update({ current: track, queue: nextQueue, index, playing: false, buffering: true, position: 0, duration: track.duration, error: null, loadId: generation });
      this.persist();
      this.loadTimer = setTimeout(() => {
        if (generation === this.generation && this.state.buffering) { this.pause(); this.update({ error: 'playback-error' }); }
      }, 90000);
      if (isNativeProvider(track.provider)) {
        this.nativeMode = true; this.nativeLoading = true;
        await activateEngine(track);
        if (generation !== this.generation || !this.intentToPlay) return;
        const status = await engineCommand('load', { queue: nextQueue, index, shuffle: this.state.shuffle, repeat: this.state.repeat, volume: this.state.volume, sleepAt: this.state.sleepAt });
        if (generation === this.generation) this.engineStatus(status);
        return;
      }
      const enriched = await hydrateTrack(track);
      stage = 'resolve-source';
      const source = track.downloadedUri || await (await provider(track.provider)).source(track);
      if (generation !== this.generation || !this.intentToPlay) { await releaseSource(source); return; }
      this.resolvedSource = source;
      this.update({ current: enriched });
      stage = 'create-player';
      this.audio = createAudioPlayer({ uri: source, name: track.title }, { updateInterval: 500, preferredForwardBufferDuration: 20 });
      this.audio.addListener('playbackStatusUpdate', status => { if (generation === this.generation) this.nativeStatus(status); });
      stage = 'media-session';
      this.audio!.setActiveForLockScreen(true, { title: track.title, artist: track.artist, albumTitle: track.album, artworkUrl: enriched.cover });
      this.audio!.volume = this.state.volume;
      stage = 'play';
      this.audio!.play();
    } catch (cause) {
      if (generation === undefined || generation === this.generation) {
        // Keep URLs, cookies and provider exception messages out of diagnostics.
        console.warn('[SonoraPlayback]', stage, cause instanceof Error ? cause.name : 'UnknownError');
        this.intentToPlay = false;
        clearTimeout(this.loadTimer);
        const error = cause instanceof Error && ['native-core-required', 'native-audio-unavailable', 'login-required', 'session-expired', 'premium-required', 'provider-unavailable'].includes(cause.message) ? cause.message : 'playback-error';
        this.update({ playing: false, buffering: false, error });
      }
    }
  }

  private engineStatus(status: NativeSnapshot) {
    if (!this.nativeMode || !status.current) return;
    if (this.nativeLoading && status.current.id !== this.state.current?.id) return;
    if (!this.nativeLoading && status.generation < this.nativeGeneration) return;
    this.nativeLoading = false; this.nativeGeneration = status.generation;
    if (status.handoff !== null && this.state.queue[status.handoff]) {
      const queue = this.state.queue; const index = status.handoff;
      this.nativeMode = false;
      void stopEngine().then(() => this.play(queue[index], queue, index)).catch(() => this.update({ error: 'playback-error' }));
      return;
    }
    const current = this.state.queue[status.queueIndex];
    if (current?.id !== status.current.id) return;
    if (this.state.current?.id !== current.id) { this.recorded = undefined; this.scrobbled = undefined; this.listened = 0; this.lastProgress = Date.now(); this.persist(); }
    this.update({ current, index: status.queueIndex, playing: status.playing, buffering: status.buffering, position: status.position, duration: status.duration, error: status.error });
    if (!status.buffering) clearTimeout(this.loadTimer);
    this.onProgress();
  }

  private command(action: string, values: Record<string, unknown> = {}) {
    void engineCommand(action, values).catch(() => this.update({ error: 'playback-error' }));
  }

  private nativeStatus(status: AudioStatus) {
    this.update({ playing: status.playing, buffering: status.isBuffering || (!status.isLoaded && this.state.buffering), position: status.currentTime, duration: status.duration || this.state.duration, error: status.error ? 'playback-error' : this.state.error });
    if (status.isLoaded) clearTimeout(this.loadTimer);
    this.onProgress();
    if (status.didJustFinish) this.next(true);
  }

  private onProgress() {
    const track = this.state.current;
    if (!track) return;
    const now = Date.now();
    if (this.state.playing && !this.state.buffering) this.listened += Math.min(Math.max(0, (now - this.lastProgress) / 1000), 2);
    this.lastProgress = now;
    if (this.state.playing && this.recorded !== track.id) {
      this.recorded = track.id;
      void db.recordPlay(track).catch(() => this.update({ error: 'save-failed' }));
    }
    if (track.provider === 'subsonic' && this.scrobbled !== track.id && this.listened >= Math.min(this.state.duration / 2, 240) && this.state.duration > 30) {
      this.scrobbled = track.id;
      void provider('subsonic').then(value => (value as SubsonicProvider).played(track)).catch(() => {});
    }
    if (this.state.sleepAt && Date.now() >= this.state.sleepAt) { this.pause(); this.setSleep(null); }
  }

  pause() {
    this.intentToPlay = false;
    clearTimeout(this.loadTimer);
    this.audio?.pause();
    if (this.nativeMode) this.command('pause');
    this.update({ playing: false, buffering: false });
  }
  toggle() {
    if (this.state.playing || this.state.buffering) { this.pause(); return; }
    if (!this.state.current) return;
    this.intentToPlay = true;
    if (this.nativeMode) { void activateEngine(this.state.current).then(() => engineCommand('play')).catch(() => this.update({ error: 'playback-error' })); return; }
    if (this.audio?.isLoaded) this.audio.play();
    else void this.play(this.state.current);
  }
  seek(value: number) {
    const position = Math.max(0, Math.min(value, this.state.duration));
    if (this.nativeMode) { this.command('seek', { position }); return; }
    void this.audio?.seekTo(position).catch(() => this.update({ error: 'playback-error' }));
  }
  next(finished = false) {
    if (this.nativeMode) { this.command('next'); return; }
    if (!this.state.queue.length) return;
    if (finished && this.state.repeat === 'one' && this.state.current) { void this.play(this.state.current); return; }
    let index = this.state.index + 1;
    if (this.state.shuffle && this.state.queue.length > 1) {
      let remaining = this.state.queue.map((_, i) => i).filter(i => !this.visited.has(i));
      if (!remaining.length && this.state.repeat === 'all') { this.visited = new Set([this.state.index]); remaining = this.state.queue.map((_, i) => i).filter(i => i !== this.state.index); }
      if (!remaining.length) { this.pause(); return; }
      index = remaining[Math.floor(Math.random() * remaining.length)];
    }
    if (index >= this.state.queue.length) {
      if (this.state.repeat !== 'all') { this.pause(); return; }
      index = 0;
    }
    void this.play(this.state.queue[index], undefined, index);
  }
  previous() {
    if (this.nativeMode) { this.command('previous'); return; }
    if (this.state.position > 3) { this.seek(0); return; }
    const track = this.state.queue[Math.max(0, this.state.index - 1)];
    if (track) void this.play(track, undefined, Math.max(0, this.state.index - 1));
  }
  enqueue(track: Track) { this.update({ queue: [...this.state.queue, track] }); this.persist(); this.syncNativeQueue(); }
  private syncNativeQueue() { if (this.nativeMode) this.command('queue', { queue: this.state.queue, index: this.state.index }); }
  removeFromQueue(index: number) {
    if (index === this.state.index) return;
    this.update({ queue: this.state.queue.filter((_, item) => item !== index), index: index < this.state.index ? this.state.index - 1 : this.state.index });
    this.persist();
    this.syncNativeQueue();
  }
  toggleShuffle() { this.visited = new Set([this.state.index]); this.update({ shuffle: !this.state.shuffle }); this.persist(); if (this.nativeMode) this.command('options', { shuffle: this.state.shuffle }); }
  cycleRepeat() { this.update({ repeat: this.state.repeat === 'none' ? 'all' : this.state.repeat === 'all' ? 'one' : 'none' }); this.persist(); if (this.nativeMode) this.command('options', { repeat: this.state.repeat }); }
  setVolume(volume: number) {
    const value = Math.max(0, Math.min(volume, 1));
    if (this.audio) this.audio.volume = value;
    if (this.nativeMode) this.command('options', { volume: value });
    this.update({ volume: value });
    this.persist();
  }
  setSleep(minutes: number | null) {
    clearTimeout(this.sleepTimer);
    if (minutes === null) { this.update({ sleepAt: null }); if (this.nativeMode) this.command('options', { sleepAt: null }); return; }
    this.update({ sleepAt: Date.now() + minutes * 60000 });
    if (this.nativeMode) this.command('options', { sleepAt: this.state.sleepAt });
    this.sleepTimer = setTimeout(() => { this.pause(); this.update({ sleepAt: null }); }, minutes * 60000);
  }
  clearError() { this.update({ error: null }); }
  stop() {
    if (this.nativeMode) { this.nativeMode = false; void stopEngine().catch(() => {}); }
    ++this.generation;
    this.pause();
    this.audio?.setActiveForLockScreen(false);
    this.audio?.remove();
    this.audio = undefined;
    void releaseSource(this.resolvedSource).catch(() => {});
    this.resolvedSource = undefined;
    this.update({ current: null, queue: [], position: 0, duration: 0 });
    this.persist();
  }
}

export const playback = new Playback();
export const usePlayback = () => useSyncExternalStore(playback.subscribe, playback.snapshot, playback.snapshot);
