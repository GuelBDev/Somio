# Somio mobile status

Updated 2026-12-16. The mobile interface source is Somio Mobile 0.5.0. It exports as a static
website for Vercel and can load inside the Android WebView, with the existing Rust engine behind a
message bridge. The 0.5.0 APK package signature was verified, but no phone install was observed.

## Somio 0.5.0 WebView conversion

- `src/web/site.ts` contains the complete HTML, CSS and JavaScript interface. `npm run build:site`
  exports it with a versioned service worker to `site-dist/` for Vercel hosting.
- With `EXPO_PUBLIC_SOMIO_SITE_URL` set to the production `*.vercel.app` URL, the app loads the
  hosted site and falls back to its bundled copy if the network load fails. The service worker
  caches the site shell and checks for new deployments on open or foreground; the initial switch
  from already-installed bundled builds still needs one APK update.
- `src/web/SomioWebView.tsx` restricts navigation and file access, leaves provider credentials and
  audio in native code, and recovers if Android terminates the WebView renderer.
- Search, artist and playlist pages, favorites, local playlists, provider sign-in, playback, and
  device library operations pass through the native bridge to the existing Rust/provider code.
- Playlist links from Spotify and YouTube Music import into device-local playlists. Spotify
  catalogue access continues through librespot/spclient; the Spotify Web API is not called.
- Play counts now feed a bounded automatic offline set for favorites and most-played tracks, up to
  25 items from Spotify, Deezer, Tidal, and Subsonic/Navidrome. YouTube Music and Apple protected
  tracks are not supported by the current mobile offline downloader.
- Artist catalogue profiles are supported; this project has no social user profiles, account
  server, or cross-device playlist synchronization.
- `npm test`, `npm run test:e2e`, `npm run build:site`, `npx expo lint`, and `npx tsc --noEmit` pass.
  Somio Mobile 0.5.0 APK packaging and signature verification completed in the original checkout,
  but it was built before a production Vercel URL existed, so it still opens the bundled website.
- Provider login, offline playback, link imports, and WebView recovery still need installed-device
  validation.

## Somio website and playlist corrections (2026-12-16)

- The Somio mark uses the page background instead of a lighter button tile.
- Local playlist cards use the first available safe HTTPS or embedded image from their tracks. Broken image URLs fall back to styled artwork.
- Favorites appear as a built-in "Músicas favoritas" playlist; opening it lists the same tracks and uses the first available cover.
- Creating a playlist validates its name, shows an artwork preview and opens the playlist after saving.
- WebView DOM storage is enabled so the hosted site can persist web state.
- Added six tests for playlist parsing, safe covers, favorite identity, and playlist titles, plus a Playwright browser flow for the library, image loading, image fallback, and playlist creation. npm test, npm run test:e2e, npx tsc --noEmit, npx expo lint, and npm run build:site passed in this checkout.
- Screenshots from the browser flow are saved under dist/test-screenshots/ and are excluded from Git.
- Google OAuth and a Somio user account backend are not configured in this repository yet. The Google Cloud client must be a Web application; a configured Supabase Auth project and its public site values are required before sign-in can work.
- Provider login, offline playback, link imports, and WebView recovery still need installed-device validation.
## Previous Sonora mobile implementation notes

The sections below record the earlier 0.4.5 native-interface port and its validation history.

## Implemented Android paths

- The APK links the original `music` crate, including Sonora's pinned librespot and rodio forks.
- Spotify browser PKCE auth, premium validation, session restoration, spclient catalogue/library,
  playlists, favorites, radio and native librespot audio are wired through the Rust bridge.
  OAuth binds its callback listener before opening the browser and validates PKCE state.
- Deezer and Tidal retain the original account, catalogue and shared CPAL/rodio playback engines.
- Apple retains the original account/catalogue and license requests behind `music::drm`.
  Android MediaDrm/MediaCodec performs protected playback; no desktop CDM binary is packaged.
- The central mobile playback controller owns one queue and hands media to Rust or Expo audio.
  A foreground service polls actual player state, handles audio focus, lock-screen controls,
  seeking, noisy-output events and sleep timers. Output changes restart the Rust device stream.
- Provider credentials live under Android's no-backup private directory. Spotify/Deezer/Tidal
  downloads use the original encrypted vault and a SecureStore key. Offline factories are used
  for downloaded tracks where the original provider supports them.
- Existing local, Subsonic and native YouTube functionality is retained. No song opens a service
  website player. Browser routes are for authentication.

## Verification boundary

TypeScript, Expo lint, Rust Android cross-compilation, Kotlin compilation and release APK
packaging checks are recorded during delivery. Exact artifact identity and checksum are in
`dist/BUILDINFO.json`. These are compile/package checks, not private-account or phone checks.
No phone or account credentials are connected to the build host. The user chose manual APK
installation and validation. Spotify Premium, Deezer/Tidal subscriptions, Apple entitlements,
regional availability, Android audio routes and Widevine licenses require actual-device checks.
Earlier 0.3.0 live YouTube stream/decode evidence is retained in the previous release history;
it does not validate the new account integrations.

## Android 0.4.5 unified catalog and artist pages (2026-11-28)

- Home, search and library merge local music with connected providers; an unavailable source leaves
  other results visible. The provider selector was removed from the main screen.
- Matching tracks collapse by normalized title/primary artist and close duration while their
  provider-specific IDs remain stored for playback. Local Sonora playlists accept mixed sources
  and reject cross-provider duplicate recordings.
- Native provider search now includes artist cards. Artist pages show provider metadata where
  available, popular tracks, and albums; YouTube artist pagination is bounded to the first page.
- The app uses Expo native symbols at fixed sizes and allows text rows to shrink inside mobile
  layouts. Playlist creation is in Library; local playlists can be shuffled, renamed and deleted.
- YouTube Music now opens Google in the phone's browser. The current Rust player still requires a
  YouTube SAPISID cookie; Chrome credentials cannot be transferred into its cookie store. Spotify
  and Tidal keep their supported system-browser/device-code logins; Deezer, Apple and Subsonic
  remain on their provider-specific session/credential contracts.
- See `dist/BUILDINFO-0.4.5.json` for checks, artifact identity and device-validation limits.

## Remaining work

1. Validate each provider login, account restore, real audio, foreground/background transitions,
   interruptions, Bluetooth routes and downloads on physical Android devices. Apple Widevine
   compatibility is especially device/service dependent and remains unverified.
2. Desktop settings and features still differ: equalizer UI, all quality choices, provider lyrics,
   all third-party scrobblers, Connect remote-control UI, full playlist editing and radio paging.
   This build wires catalogue operations to the original provider implementations, whose response
   sizes and availability still apply; it has no new scalable backend or mass-user validation.
3. Bridge YouTube proof-of-origin token minting/account selection and persist rotated cookies.
   Existing upstream stream renewal is retained, but tracks requiring additional attestation can fail.
4. iOS provider/audio service parity and native compilation are deferred at the user's request.
5. Production signing, store release preparation, dependency review, accessibility and broad device
   coverage remain. A development APK is not ready for distribution to millions of users.

## References

- Original source: `crates/music/src/`, especially Spotify auth/playback, shared engine and vault.
- [Sonora upstream](https://github.com/sonorahq/sonora).
- [Expo SDK 57 audio](https://docs.expo.dev/versions/v57.0.0/sdk/audio/).
- [Android Media3 DRM](https://developer.android.com/media/media3/exoplayer/drm).
- [Platform TLS verifier integration](https://github.com/rustls/rustls-platform-verifier).

## Android 0.4.1 hotfix

- Installs the same explicit process TLS crypto provider as the desktop composition root.
- Spotify authentication stays in an auth-only browser inside the app, intercepting its registered
  loopback callback. The original listener still validates OAuth state and exchanges the PKCE code.
- YouTube search retains successful results when another shelf fails, with an unfiltered fallback.
- TypeScript, Expo lint, both Rust ABIs, Android release build, signature and 16 KiB APK alignment pass.
- Installed through ADB on a Moto G15 running Android 15, preserving app data. Guest search and
  account login observations are recorded in dist/BUILDINFO-0.4.1.json as validation progresses.

The USB connection was lost while awaiting the user's Spotify authentication. The 0.4.1
visitor-search UI and completed Spotify sign-in must still be observed on the device.

## Android 0.4.2 catalogue correction (2026-10-27)

The React Native 0.86 dependency supplies `abort-controller`, whose signal does not implement
`throwIfAborted`. The mobile catalogue providers called that method before sending requests,
causing a TypeError that the UI misreported as a network failure. Both provider bridges now
use a shared cancellation check based on `signal.aborted`. Audio initialization can also retry
a previously rejected startup promise; stage/error-class logs omit account and URL data.

The actual TypeScript YouTube provider, run with React Native's abort-controller and a live
native Rust client on Windows, returned 20 tracks and 37 collections for Teto after the fix.
An aborted request reports AbortError. A resolved guest track returned HTTP 206/audio-mp4 and
20 seconds decoded through FFmpeg without errors. These are host diagnostics, not Android
playback evidence. The 0.4.2 APK built and passed TypeScript, lint, signature and alignment
checks; both native engine libraries are byte-identical to 0.4.1. No Android device was
available through ADB during this session, so installation and in-app validation remain pending.

## Android 0.4.3 interface update (2026-11-28)

- Updated the home, browse, search, library, mini-player and full player with a Spotify-inspired
  dark layout and green accent. Spotify and YouTube Music remain selectable native sources.
- Added searchable category shortcuts and account notes: Spotify playback requires Premium;
  official YouTube Music ad-free playback requires YouTube Music Premium. Sonora does not remove ads.
- `npx tsc --noEmit`, `npm run lint`, both Rust release ABIs, Android `assembleRelease` and
  `lintVitalRelease` passed. The APK v2 signature and 16 KiB zip alignment passed. Both packaged
  Rust libraries have 16 KiB LOAD alignment and match their Rust build's runtime segments.
- Artifact identity and SHA-256 are recorded in `dist/BUILDINFO-0.4.3.json`.
- No Android phone or emulator system image was available for this build. Spotify and YouTube
  account login, on-device screen appearance, playback and background audio still need device validation.
- The build's dependency audit reported 18 advisories (12 moderate, 6 high); no automatic dependency
  changes were applied.

## Android 0.4.4 login correction (2026-11-28)

- Spotify authorization now opens in the Android system browser, which can use the phone's signed-in
  Google account, while the original PKCE/state checks and loopback callback remain in Rust.
- The connect screen polls immediately when Sonora returns to the foreground, then refreshes its
  connected account state without requiring the user to retry.
- YouTube Music's cookie-based login remains separate: Android does not expose Chrome's private
  cookies to Sonora, so an external Google session cannot be imported automatically.
- The 0.4.4 APK's checks, signer, SHA-256 and device-validation status are recorded in
  `dist/BUILDINFO-0.4.4.json`.
