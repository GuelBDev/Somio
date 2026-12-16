# Native audio transport

The UI remains React Native; YouTube media resolution, HTTP requests, cookie authentication,
signature deciphering and stream URL renewal use the original Rust `sonorahq/ytmusic-rs`
dependency at Sonora's exact pinned revision. Android builds also enable `engine`, linking the original `music` crate, librespot, CPAL/rodio,
provider sessions and encrypted vault. GPUI state is replaced by the mobile queue/controller.
Apple protected media uses the Android system CDM through the `music::drm` facade.

`SonoraSession.coreRequest` runs on a native worker and calls Rust through JNI (Android) or
the C ABI (Apple). One Tokio runtime, with two workers, owns networking. Each active stream
has a private progressive disk spool and a random 128-bit loopback resource. Native ExoPlayer
or AVPlayer requests byte ranges from it, including suffix/seek probes. There is no remote
Sonora proxy and no video element. Actual OS audio status drives the player UI.

The loopback server binds only to `127.0.0.1` on a random port. It exposes no account endpoints
or remote URLs. Remote HTTP remains blocked by the Android network policy. At most three
spools, each no larger than 64 MiB, are retained; playback releases its prior spool. Process
startup removes abandoned spool files. Sign-out clears Rust session state and active spools.
These files are temporary audio and are not the desktop's protected offline vault.

## Android on Windows

Requirements: Rust 1.98.1, host C compiler, **libclang.dll**, Android SDK 36, NDK 27.1.12297006, CMake/Ninja.
GNU Rust needs MinGW GCC; MSVC Rust needs Visual C++ build tools. `libclang.dll` is separate
from the NDK compiler on Windows. It can be provided by LLVM or the PyPI `libclang` package.
Bindgen generates QuickJS's missing Android bindings from the NDK's actual headers.

```powershell
$env:LIBCLANG_PATH = 'C:\path\to\libclang'
rustup target add --toolchain 1.98.1 aarch64-linux-android x86_64-linux-android
./scripts/build-rust-android.ps1 -HostCompilerBin 'C:\path\to\mingw64\bin'
```

Run scripts from the mobile directory. Target output defaults to `C:\sonora-native-target`
and binaries are copied to the local module's `jniLibs` folders. Both ABIs are required by
the module's Gradle build. Shared libraries are linked with 16 KiB page alignment. They depend
on platform libraries, including Android AAudio (minimum API 26).

macOS/Linux: `bash scripts/build-rust-android.sh` with `ANDROID_HOME` and libclang configured.

## Apple

On macOS with Xcode selected:

```sh
rustup toolchain install 1.98.1 --profile minimal
bash scripts/build-rust-ios.sh
npx expo run:ios
```

The script produces `modules/sonora-session/ios/SonoraCore.xcframework` with ARM64 device and
ARM64 simulator slices. The podspec links it into the Expo module. Swift uses a background
task for the blocking C call. No Apple binary was compiled or signed on the Windows host.

## Manual diagnostics

`cargo run --bin sonora-core` reads JSON operations from standard input. Example:

```json
{"op":"resolve","videoId":"dm4tkSNKfFI"}
```

The result contains a temporary loopback URI and release token, not the upstream signed URL.
Keep the process running to consume the URI. `release` accepts that token. Desktop diagnostic
logging is opt-in via `SONORA_CORE_DIAGNOSTICS`; it is absent from Android/iOS builds.

## Provider bridge

The Android build enables `--features engine`. Configure/unlock the vault before account or
player operations. `accounts`, `sign-in`, `auth`, `sign-out` and `provider` retain original
provider contracts; `engine` is the central queue, and `download` uses the encrypted vault.
The Android foreground service must acquire audio focus before `engine.load`. JNI initializes
NDK application context and the platform TLS verifier before network/audio work. Gradle resolves
the verifier's JVM helper version from the native Cargo.lock; keep its JNI classes when shrinking.

Credentials use the app no-backup directory. The 64-character vault key belongs in SecureStore,
not JSON files, diagnostics or source control. Account tokens must never be logged. Native Apple
license responses are passed to MediaDrm without exposing content keys.

The Android provider engine is not enabled by the existing iOS script. iOS parity is deferred.
