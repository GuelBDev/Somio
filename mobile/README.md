# Somio Mobile

The mobile interface is a responsive website whose source lives in `src/web/site.ts`. `npm run
build:site` exports it to `site-dist/` for Vercel. The app loads the HTTPS site when
`EXPO_PUBLIC_SOMIO_SITE_URL` is set to its production `*.vercel.app` URL, and falls back to the
HTML embedded in the APK if the hosted page cannot load. Native code remains responsible for
provider accounts, local data, and audio playback; audio never runs in the WebView.

The hosted site installs a service worker that caches its app shell on the device. It checks for
new deployments when the site opens or returns to the foreground, then reloads the updated page.
After installing an APK configured with the hosted URL, site changes can reach it without another
APK download. Existing installations that still contain only the bundled site need one app update
to switch to the hosted URL. The bundled page remains a fallback if the site is unreachable before
its first successful load.

## Music and offline use

The existing Rust music engine and provider integrations remain available through a narrow native
message bridge. Spotify catalogue access continues through librespot/spclient; the Spotify Web API
is not called. YouTube Music uses the project's pinned Rust client. Provider account and subscription
permissions still apply.

After the hosted site has loaded once, its interface shell is cached and available offline. The app
automatically keeps up to 25 favorited or most-played tracks from Spotify, Deezer, Tidal, and a
connected Subsonic/Navidrome server when that provider supports downloads. Apple protected tracks
and YouTube Music tracks are not exposed by the current mobile offline-download implementation.
Downloads remain on this device. Files imported from the phone are local already.

Playlists created in Somio stay on this device and can mix supported music sources. Paste a Spotify
playlist link or a YouTube Music playlist link in **Biblioteca → Importar playlist** to copy its
available tracks into a local playlist. Spotify links are read through the existing librespot
integration; no Spotify Web API or Spotify secret is added. The playlist must be available to the
connected account or public. Artist pages open within the website and use the existing catalogue
provider.

There is no Somio user account server, Google sign-in, shared social profile system, or cross-device
playlist sync configured in this project yet. The Google Cloud client alone is not enough: the
Somio login flow and an Auth backend must be configured before accounts can sign in. Artist pages
are provider catalogue profiles; local playlists and history belong to the device.

## Android build

Install the dependencies with `npm ci`, build the native Rust library as described in
[`native/README.md`](./native/README.md), then run:

```sh
npx expo run:android
npx expo lint
npx tsc --noEmit
npm test
npm run test:e2e
```

Set `EXPO_PUBLIC_SOMIO_SITE_URL` to the Vercel production URL when building the APK that switches
the app from its bundled page to the hosted site. The Vercel project uses this folder as its root
directory and runs `npm run build:site`.

Expo SDK 57 uses the Android WebView included by `react-native-webview`. Provider passwords and
tokens remain in the existing native secure storage and Rust provider sessions. The WebView cannot
navigate to arbitrary remote sites or access local files. Its bundled page is available offline;
catalogue requests and playback still need a connection unless the track was downloaded.

## Validation limits

The static site export, TypeScript check, and Expo lint pass. A new APK has not been packaged or
checked on a physical phone. Android provider login, offline audio, playlist imports, service-worker
updates, and WebView recovery still need installed-device validation. Apple/iOS provider and
playback parity remains deferred.

## License

GPL-3.0-or-later, matching the native music engine and pinned YouTube Music client. Expo's template
notice is retained in `licenses/EXPO-TEMPLATE-LICENSE`.
