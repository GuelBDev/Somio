#!/usr/bin/env bash
set -euo pipefail
mobile="$(cd "$(dirname "$0")/.." && pwd)"
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:?Set ANDROID_HOME}}"
host=linux-x86_64
[[ "$(uname)" == Darwin ]] && host=darwin-x86_64
ndk="$sdk/ndk/27.1.12297006/toolchains/llvm/prebuilt/$host"
resource="$(echo "$ndk"/lib/clang/*/include)"
export BINDGEN_EXTRA_CLANG_ARGS="--sysroot=$ndk/sysroot -isystem $resource"
export ANDROID_NDK_HOME="$sdk/ndk/27.1.12297006"
export CMAKE_GENERATOR=Ninja
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$mobile/native/target}"
for spec in aarch64-linux-android:arm64-v8a x86_64-linux-android:x86_64; do
  target="${spec%:*}"; abi="${spec#*:}"; key="${target//-/_}"; upper="$(echo "$key" | tr '[:lower:]' '[:upper:]')"
  rustup target add --toolchain 1.98.1 "$target"
  env "CC_$key=$ndk/bin/${target}26-clang" "CXX_$key=$ndk/bin/${target}26-clang++" "AR_$key=$ndk/bin/llvm-ar" \
    "CARGO_TARGET_${upper}_LINKER=$ndk/bin/${target}26-clang" \
    "CARGO_TARGET_${upper}_RUSTFLAGS=-C link-arg=-Wl,-z,max-page-size=16384 -C link-arg=-Wl,-z,common-page-size=16384" \
    cargo +1.98.1 build --locked --manifest-path "$mobile/native/Cargo.toml" --features engine --release --lib --target "$target"
  mkdir -p "$mobile/modules/sonora-session/android/src/main/jniLibs/$abi"
  cp "$CARGO_TARGET_DIR/$target/release/libsonora_mobile.so" "$mobile/modules/sonora-session/android/src/main/jniLibs/$abi/"
done
