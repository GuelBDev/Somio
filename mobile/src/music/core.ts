import { requireOptionalNativeModule } from 'expo';
import { youtubeCookies } from './session';

type CoreModule = { coreRequest(request: string): Promise<string> };
const native = requireOptionalNativeModule<CoreModule>('SonoraSession');

/** Calls the Rust core on a native worker. Media never enters a WebView. */
export async function coreRequest<T>(operation: Record<string, unknown>): Promise<T> {
  if (!native?.coreRequest) throw new Error('native-core-required');
  const response = JSON.parse(await native.coreRequest(JSON.stringify(operation))) as { ok: boolean; value: T; error?: string };
  if (!response.ok) throw new Error(response.error || 'native-audio-unavailable');
  return response.value;
}

export async function resolveYouTube(videoId: string) {
  const response = await coreRequest<{ uri: string }>({ op: 'resolve', videoId, cookies: await youtubeCookies() });
  return response.uri;
}

/** Releases the previous progressive stream and its temporary cache. */
export async function releaseSource(uri?: string) {
  if (!uri?.startsWith('http://127.0.0.1:')) return;
  const token = new URL(uri).pathname.slice(1);
  if (/^[0-9a-f]{32}$/.test(token)) await coreRequest({ op: 'release', token });
}
