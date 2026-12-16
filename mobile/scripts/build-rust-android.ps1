param([string]$TargetDirectory = 'C:\sonora-native-target', [string]$HostCompilerBin = '')
$ErrorActionPreference = 'Stop'
$mobileDirectory = Split-Path $PSScriptRoot -Parent
$cargoDirectory = Join-Path $env:USERPROFILE '.cargo\bin'
$env:PATH = $cargoDirectory + ';' + $HostCompilerBin + ';' + $env:PATH
$sdkDirectory = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
$ndkDirectory = Join-Path $sdkDirectory 'ndk\27.1.12297006\toolchains\llvm\prebuilt\windows-x86_64'
if (!(Test-Path -LiteralPath $ndkDirectory)) { throw 'Install Android NDK 27.1.12297006.' }
$env:CARGO_TARGET_DIR = $TargetDirectory
$env:ANDROID_NDK_HOME = Join-Path $sdkDirectory 'ndk\27.1.12297006'
$env:CMAKE_GENERATOR = 'Ninja'
$env:PATH = (Join-Path $sdkDirectory 'cmake\3.22.1\bin') + ';' + $env:PATH
$resourceDirectory = (Get-ChildItem (Join-Path $ndkDirectory 'lib\clang') -Directory | Select-Object -First 1).FullName
$env:BINDGEN_EXTRA_CLANG_ARGS = '--sysroot="' + (Join-Path $ndkDirectory 'sysroot') + '" -isystem "' + (Join-Path $resourceDirectory 'include') + '"'
# Explicit target variables leave the host C compiler available for Cargo build scripts.
$targets = @(@('aarch64-linux-android', 'arm64-v8a', 'aarch64-linux-android'), @('x86_64-linux-android', 'x86_64', 'x86_64-linux-android'))
foreach ($spec in $targets) {
  $target = $spec[0]
  $key = $target.Replace('-', '_')
  [Environment]::SetEnvironmentVariable('CC_' + $key, (Join-Path $ndkDirectory "bin\$($spec[2])26-clang.cmd"), 'Process')
  [Environment]::SetEnvironmentVariable('CXX_' + $key, (Join-Path $ndkDirectory "bin\$($spec[2])26-clang++.cmd"), 'Process')
  [Environment]::SetEnvironmentVariable('AR_' + $key, (Join-Path $ndkDirectory 'bin\llvm-ar.exe'), 'Process')
  [Environment]::SetEnvironmentVariable('CARGO_TARGET_' + $key.ToUpperInvariant() + '_LINKER', (Join-Path $ndkDirectory "bin\$($spec[2])26-clang.cmd"), 'Process')
  [Environment]::SetEnvironmentVariable('CARGO_TARGET_' + $key.ToUpperInvariant() + '_RUSTFLAGS', '-C link-arg=-Wl,-z,max-page-size=16384 -C link-arg=-Wl,-z,common-page-size=16384', 'Process')
  & cargo +1.100.0 build --locked --manifest-path (Join-Path $mobileDirectory 'native\Cargo.toml') --features engine --release --lib --target $target -j 4
  if ($LASTEXITCODE) { throw "Rust build failed: $target" }
  $destination = Join-Path $mobileDirectory "modules\sonora-session\android\src\main\jniLibs\$($spec[1])"
  New-Item -ItemType Directory -Force $destination | Out-Null
  Copy-Item -LiteralPath (Join-Path $TargetDirectory "$target\release\libsonora_mobile.so") -Destination $destination -Force
}
