#!/usr/bin/env bash
set -euo pipefail
mobile="$(cd "$(dirname "$0")/.." && pwd)"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$mobile/native/target}"
for target in aarch64-apple-ios aarch64-apple-ios-sim; do
  rustup target add --toolchain 1.98.1 "$target"
  sdk=iphoneos
  [[ "$target" == *-sim ]] && sdk=iphonesimulator
  export BINDGEN_EXTRA_CLANG_ARGS="-isysroot $(xcrun --sdk "$sdk" --show-sdk-path)"
  cargo +1.98.1 build --locked --manifest-path "$mobile/native/Cargo.toml" --release --lib --target "$target"
done
output="$mobile/modules/sonora-session/ios/SonoraCore.xcframework"
# xcodebuild refuses to overwrite its own generated framework.
if [[ -e "$output" ]]; then mv "$output" "$output.previous.$(date +%s)"; fi
xcodebuild -create-xcframework \
  -library "$CARGO_TARGET_DIR/aarch64-apple-ios/release/libsonora_mobile.a" \
  -library "$CARGO_TARGET_DIR/aarch64-apple-ios-sim/release/libsonora_mobile.a" \
  -output "$output"
