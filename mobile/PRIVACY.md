# Sonora Mobile privacy

The mobile application has no Sonora account service, central music proxy, analytics SDK,
advertising SDK or telemetry endpoint. Provider sign-in pages may contain their providers'
own analytics, which are controlled by that provider.

The app stores imported audio and personal-server downloads in its private document directory.
It stores track metadata, local playlists, favorites, playback settings and the last 100 played
tracks in a private SQLite database. Removing a local track removes the app's copy; it does
not delete the original file selected in the device's file picker.

Subsonic uses the protocol's salted MD5 authentication token. The app keeps the username,
server URL, salt and token in Expo SecureStore. It does not retain the password after a
successful connection. Signed stream/cover URLs are generated on demand and excluded from
the metadata database. Anyone with access to that token and salt can authenticate as that
account; treat it as a credential.

YouTube browser sessions use the operating system WebView cookie store. The private native
bridge exposes cookies only for the selected YouTube, Deezer or Apple account domain. A manually imported
YouTube cookie header is additionally stored in SecureStore. Signing out clears the local
YouTube cookies, SecureStore entry, queue for that account and cached account metadata.
Rust keeps an authenticated client in process memory while that session is in use.
YouTube audio is spooled temporarily in the app's private cache. Only the local native player
reads it through a random-token resource on `127.0.0.1`; it is never served over the network.
Changing songs releases its previous spool, sign-out clears Rust state, and startup removes
spools abandoned by process death. The mobile spool is not an encrypted offline download.

The app sends requests directly to the provider selected by the listener. It sends the current
song's title, artist, album and duration to LRCLIB only when the listener opens the lyrics view.
Subsonic scrobbles are sent to the listener's own server after the listening threshold is met.
No Last.fm or other third-party scrobble account is connected by this build.

The device's sharing sheet receives song metadata and a public provider link when the listener
selects Share. The app never puts a Subsonic signed URL or a cookie header in that share text.

The app does not request microphone permission. It uses the system document picker for audio
import rather than requesting access to the entire external storage library. Background native
playback uses the platform's audio session and, on Android, its media playback service.

This statement describes the mobile code in version 0.4.0. Store disclosures and real-device
privacy checks remain part of preparing a production release.

Spotify, Deezer, Tidal and Apple Music use their original Sonora Rust account flows. Spotify
uses browser PKCE with a local callback, Tidal a provider device code, and Deezer/Apple use the
listener's own authenticated session. Account credential files are private to the app under
Android no-backup storage. Signing out deletes the original provider's credential file and
in-memory session. Browser account cookies are cleared for Deezer/Apple on disconnect.

Spotify, Deezer and Tidal music downloads are encrypted by Sonora's original vault. Its master
key is stored separately in Expo SecureStore/Android Keystore. Clearing app data removes both
credentials and the vault key. Apple encrypted media is processed by Android's system DRM;
license challenges go directly to the account's service and response licenses go to MediaDrm.
