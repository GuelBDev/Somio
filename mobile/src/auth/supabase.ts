import 'react-native-url-polyfill/auto';
import { AppState } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import * as WebBrowser from 'expo-web-browser';
import { createClient, type Session, type User } from '@supabase/supabase-js';

const projectUrl = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim() || '';
const publishableKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() || '';
const redirectTo = 'somio://auth/callback';
const storageOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const secureStorage = {
  getItem: (key: string) => SecureStore.getItemAsync(key, storageOptions),
  setItem: (key: string, value: string) => SecureStore.setItemAsync(key, value, storageOptions),
  removeItem: (key: string) => SecureStore.deleteItemAsync(key, storageOptions),
};

/** The mobile client stores the Supabase session in the platform's protected credential store. */
export const supabase = projectUrl && publishableKey
  ? createClient(projectUrl, publishableKey, {
      auth: {
        storage: secureStorage,
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: false,
        flowType: 'pkce',
      },
    })
  : null;

/** Starts and stops Supabase's refresh timer with the native app lifecycle. */
export function watchSupabaseAppState() {
  if (!supabase) return () => {};
  const refresh = (state: string) => {
    if (state === 'active') supabase.auth.startAutoRefresh();
    else supabase.auth.stopAutoRefresh();
  };
  refresh(AppState.currentState);
  const subscription = AppState.addEventListener('change', refresh);
  return () => subscription.remove();
}

function requireSupabase() {
  if (!supabase) throw new Error('auth-not-configured');
  return supabase;
}

/** Opens Google's hosted OAuth consent page and exchanges the PKCE code after the deep-link return. */
async function authorizeGoogle(scopes?: string) {
  const client = requireSupabase();
  const { data, error } = await client.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo,
      skipBrowserRedirect: true,
      scopes,
      queryParams: { prompt: scopes ? 'consent' : 'select_account' },
    },
  });
  if (error) throw new Error('google-auth-failed');
  if (!data.url || new URL(data.url).origin !== new URL(projectUrl).origin) throw new Error('google-auth-failed');

  const result = await WebBrowser.openAuthSessionAsync(data.url, redirectTo, { showInRecents: true });
  if (result.type !== 'success') throw new Error('sign-in-cancelled');
  return exchangeCallback(result.url);
}

/** Exchanges only a callback code from the registered Somio URL scheme. */
export async function exchangeCallback(value: string) {
  const callback = new URL(value);
  if (callback.protocol !== 'somio:' || callback.hostname !== 'auth' || callback.pathname !== '/callback') throw new Error('oauth-callback-invalid');
  const providerError = callback.searchParams.get('error_description') || callback.searchParams.get('error');
  if (providerError) throw new Error('google-auth-failed');
  const code = callback.searchParams.get('code');
  if (!code) throw new Error('oauth-callback-invalid');
  const { data, error } = await requireSupabase().auth.exchangeCodeForSession(code);
  if (error || !data.session) throw new Error('google-auth-failed');
  return data.session;
}

/** Signs in with the Google identity provider for a Somio account. */
export async function signInWithGoogle() {
  await authorizeGoogle('openid email profile');
}

/** Creates a Somio account with email/password and reports whether email confirmation is pending. */
export async function signUpWithEmail(email: string, password: string) {
  const { data, error } = await requireSupabase().auth.signUp({
    email: email.trim().toLowerCase(), password,
    options: { emailRedirectTo: redirectTo },
  });
  if (error) throw new Error('email-signup-failed');
  return { confirmationPending: !data.session };
}

/** Signs in with an existing Somio email/password account. */
export async function signInWithEmail(email: string, password: string) {
  const { error } = await requireSupabase().auth.signInWithPassword({ email: email.trim().toLowerCase(), password });
  if (error) throw new Error('email-login-failed');
}

/** Requests read-only YouTube access and links Google to an existing email account when needed. */
export async function connectYouTubeWithGoogle() {
  const client = requireSupabase();
  const { data: { user } } = await client.auth.getUser();
  const hasGoogleIdentity = user?.identities?.some(identity => identity.provider === 'google') ?? false;
  if (user && !hasGoogleIdentity) {
    const { data, error } = await client.auth.linkIdentity({
      provider: 'google',
      options: {
        redirectTo,
        skipBrowserRedirect: true,
        scopes: 'openid email profile https://www.googleapis.com/auth/youtube.readonly',
        queryParams: { prompt: 'consent' },
      },
    });
    if (error) throw new Error('google-auth-failed');
    if (!data.url || new URL(data.url).origin !== new URL(projectUrl).origin) throw new Error('google-auth-failed');
    const result = await WebBrowser.openAuthSessionAsync(data.url, redirectTo, { showInRecents: true });
    if (result.type !== 'success') throw new Error('sign-in-cancelled');
    await exchangeCallback(result.url);
  } else {
    await authorizeGoogle('openid email profile https://www.googleapis.com/auth/youtube.readonly');
  }

  const { data: { session }, error } = await client.auth.getSession();
  if (error) throw new Error('google-auth-failed');
  if (!session?.provider_token) throw new Error('youtube-scope-missing');
  await SecureStore.setItemAsync('somio.youtube.enabled', 'true', storageOptions);
  await SecureStore.setItemAsync('somio.youtube.access', session.provider_token, storageOptions);
}

/** Returns the Google access token only after the listener explicitly connects YouTube Music. */
export async function youtubeAccessToken() {
  const enabled = await SecureStore.getItemAsync('somio.youtube.enabled', storageOptions);
  if (enabled !== 'true') return '';
  return await SecureStore.getItemAsync('somio.youtube.access', storageOptions) || '';
}

/** Disconnects YouTube API access without signing the listener out of their Somio account. */
export async function disconnectYouTubeAccount() {
  await Promise.all([
    SecureStore.deleteItemAsync('somio.youtube.enabled', storageOptions),
    SecureStore.deleteItemAsync('somio.youtube.access', storageOptions),
  ]);
}

/** Returns a non-sensitive account view for the settings screen and website bridge. */
export async function somioAccountSnapshot(): Promise<{ id?: string; email?: string; name?: string; youtubeConnected: boolean }> {
  if (!supabase) return { youtubeConnected: false };
  const [{ data }, youtubeToken] = await Promise.all([supabase.auth.getUser(), youtubeAccessToken()]);
  const user: User | null = data.user;
  return {
    id: user?.id,
    email: user?.email || undefined,
    name: typeof user?.user_metadata?.full_name === 'string' ? user.user_metadata.full_name : typeof user?.user_metadata?.name === 'string' ? user.user_metadata.name : undefined,
    youtubeConnected: !!youtubeToken,
  };
}

/** Signs out from the Somio account and removes its YouTube access token. */
export async function signOutOfSomio() {
  if (supabase) {
    const { error } = await supabase.auth.signOut();
    if (error) throw new Error('sign-out-failed');
  }
  await disconnectYouTubeAccount();
}

/** Saves quiz preferences to user metadata so a signed-in listener can restore them on another device. */
export async function saveTasteProfile(profile: Record<string, unknown>) {
  if (!supabase) return;
  const { error } = await supabase.auth.updateUser({ data: { somio_taste_profile: profile } });
  if (error) throw new Error('taste-sync-failed');
}

/** Reads taste preferences stored on the signed-in Supabase user. */
export async function remoteTasteProfile() {
  if (!supabase) return null;
  const { data, error } = await supabase.auth.getUser();
  if (error) return null;
  const profile: unknown = data.user?.user_metadata?.somio_taste_profile;
  return profile && typeof profile === 'object' ? profile as Record<string, unknown> : null;
}

/** Returns the current Supabase session for secure provider and account decisions. */
export async function currentSomioSession(): Promise<Session | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.auth.getSession();
  if (error) throw new Error('network-error');
  return data.session;
}
