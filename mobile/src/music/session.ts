import { requireOptionalNativeModule } from 'expo';
import * as SecureStore from 'expo-secure-store';
import type { SubsonicCredentials } from './types';

type SessionModule = { youtubeCookies(): Promise<string>; setYouTubeCookies(value: string): Promise<void>; clearYouTubeCookies(): Promise<void>; coreRequest?(request: string): Promise<string> };
const native = requireOptionalNativeModule<SessionModule>('SonoraSession');
const options: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
let subsonicCache: Promise<SubsonicCredentials | null> | undefined;

export async function youtubeCookies() {
  const browser = await native?.youtubeCookies().catch(() => '');
  if (browser && /(?:^|;\s*)(SAPISID|__Secure-3PAPISID)=/.test(browser)) return browser;
  return await SecureStore.getItemAsync('sonora.youtube', options) || '';
}
export async function setYouTubeCookies(value: string) {
  const normalized = value.trim().replace(/^cookie:\s*/i, '');
  if (!/(?:^|;\s*)(SAPISID|__Secure-3PAPISID)=[^;\s]+/.test(normalized) || /[\r\n]/.test(normalized)) throw new Error('cookie-invalid');
  await native?.setYouTubeCookies(normalized);
  // Without the native module (Expo Go), SecureStore still supports authenticated requests.
  await SecureStore.setItemAsync('sonora.youtube', normalized, options);
}
export async function clearYouTube() {
  await native?.coreRequest?.(JSON.stringify({ op: 'clear' }));
  await native?.clearYouTubeCookies();
  await SecureStore.deleteItemAsync('sonora.youtube', options);
}
export async function getSubsonic(): Promise<SubsonicCredentials | null> {
  subsonicCache ??= SecureStore.getItemAsync('sonora.subsonic', options).then(value => value ? JSON.parse(value) as SubsonicCredentials : null).catch(error => { subsonicCache = undefined; throw error; });
  return subsonicCache;
}
export async function saveSubsonic(value: SubsonicCredentials | null) {
  if (value) await SecureStore.setItemAsync('sonora.subsonic', JSON.stringify(value), options);
  else await SecureStore.deleteItemAsync('sonora.subsonic', options);
  subsonicCache = Promise.resolve(value);
}
