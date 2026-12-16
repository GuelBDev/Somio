export async function requestJson<T = unknown>(url: string, init: RequestInit = {}, timeout = 20000): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (init.signal?.aborted) controller.abort();
  init.signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, timeout);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json() as T;
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener('abort', abort);
  }
}

export type Json = { [key: string]: unknown };
/** React Native's AbortSignal has `aborted`, but does not implement throwIfAborted. */
export function ensureRequestActive(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error('request-cancelled');
  error.name = 'AbortError';
  throw error;
}
export const object = (value: unknown): Json => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};
export const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const string = (value: unknown) => typeof value === 'string' ? value : '';
export function nodes(value: unknown, key: string): Json[] {
  const found: Json[] = [];
  const visit = (item: unknown, depth: number) => {
    if (depth > 40 || !item || typeof item !== 'object') return;
    if (Array.isArray(item)) { item.forEach(child => visit(child, depth + 1)); return; }
    for (const [name, child] of Object.entries(item)) {
      if (name === key) found.push(object(child));
      else visit(child, depth + 1);
    }
  };
  visit(value, 0);
  return found;
}
