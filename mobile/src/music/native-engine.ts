import { requireOptionalNativeModule } from 'expo';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { Platform } from 'react-native';
import { coreRequest } from './core';
import { t } from '../i18n';
import type { NativeProviderId, Track } from './types';

export type NativeSnapshot = {
  current: Track | null; queueIndex: number; playing: boolean; buffering: boolean;
  position: number; duration: number; error: string | null; generation: number; handoff: number | null;
};
type NativeModule = {
  engineStart(title: string, artist: string, labels: string): Promise<void>;
  engineStop(): Promise<void>;
  accountCookies(provider: string): Promise<string>;
  clearAccountCookies(provider: string): Promise<void>;
};
const native = requireOptionalNativeModule<NativeModule>('SonoraSession');
let initialized: Promise<void> | undefined;

/** The vault key is kept by Android Keystore/SecureStore, separately from encrypted music. */
export function initializeEngine() {
  initialized ??= (async () => {
    if (Platform.OS !== 'android' || !native?.engineStart) throw new Error('native-core-required');
    const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
    let key = await SecureStore.getItemAsync('sonora.vault.master', options);
    if (!key) {
      key = Array.from(await Crypto.getRandomBytesAsync(32), byte => byte.toString(16).padStart(2, '0')).join('');
      await SecureStore.setItemAsync('sonora.vault.master', key, options);
    }
    await coreRequest({ op: 'configure', vaultKey: key });
  })().catch(error => { initialized = undefined; throw error; });
  return initialized;
}

export async function engineCommand(action: string, values: Record<string, unknown> = {}) {
  await initializeEngine();
  return coreRequest<NativeSnapshot>({ op: 'engine', action, ...values });
}
export async function activateEngine(track: Track) {
  await initializeEngine();
  await native!.engineStart(track.title, track.artist, JSON.stringify({ channel: t('now-playing'), play: t('play'), pause: t('pause'), previous: t('previous'), next: t('next') }));
}
export async function stopEngine() {
  await engineCommand('stop');
  await native?.engineStop();
}
export function listenToEngine(listener: (state: NativeSnapshot) => void) {
  if (Platform.OS !== 'android' || !native) return undefined;
  let stopped = false;
  let inFlight = false;
  let lastState = '';
  const poll = async () => {
    if (stopped || inFlight) return;
    inFlight = true;
    try {
      const state = await engineCommand('snapshot');
      const serialized = JSON.stringify(state);
      if (!stopped && serialized !== lastState) {
        lastState = serialized;
        listener(state);
      }
    } catch { /* A stopped native core will be observed again on the next poll. */ }
    finally { inFlight = false; }
  };
  void poll();
  const timer = setInterval(() => { void poll(); }, 900);
  return { remove() { stopped = true; clearInterval(timer); } };
}
export type NativeAccount = { id: NativeProviderId; stored: boolean; connected: boolean; name?: string };
export async function nativeAccounts() {
  if (Platform.OS !== 'android') return [];
  await initializeEngine();
  return coreRequest<NativeAccount[]>({ op: 'accounts' });
}
export async function signOutNative(provider: NativeProviderId) {
  await initializeEngine();
  await coreRequest({ op: 'sign-out', provider });
  if (provider === 'deezer' || provider === 'apple') await native?.clearAccountCookies(provider);
}
export async function browserAccountCookies(provider: NativeProviderId) { return await native?.accountCookies(provider) || ''; }

export async function clearAccountBrowser(provider: NativeProviderId) { if (provider === 'deezer' || provider === 'apple') await native?.clearAccountCookies(provider); }
