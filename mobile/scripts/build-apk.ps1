param([string]$BuildDirectory = 'C:\sonora-apk-build', [string]$HostCompilerBin = '', [string]$LibClangDirectory = '')
$ErrorActionPreference = 'Stop'
$projectDirectory = Split-Path $PSScriptRoot -Parent
if ($LibClangDirectory) { $env:LIBCLANG_PATH = $LibClangDirectory }
& (Join-Path $PSScriptRoot 'build-rust-android.ps1') -HostCompilerBin $HostCompilerBin
$resolvedBuildDirectory = [IO.Path]::GetFullPath($BuildDirectory)
if ($resolvedBuildDirectory -eq [IO.Path]::GetPathRoot($resolvedBuildDirectory) -or $resolvedBuildDirectory -eq $projectDirectory -or $resolvedBuildDirectory.StartsWith($projectDirectory + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
  throw 'Choose a dedicated short build directory.'
}
# CMake/Ninja resolves real paths; a SUBST drive alone does not fix Windows path length limits.
$excludedDirectories = @('node_modules', 'android', 'ios', '.expo', 'dist') | ForEach-Object { Join-Path $projectDirectory $_ }
& robocopy $projectDirectory $resolvedBuildDirectory /E /XD $excludedDirectories /NFL /NDL /NJH /NJS /R:2 /W:1
if ($LASTEXITCODE -gt 7) { throw 'Cannot copy the mobile source.' }
Push-Location $resolvedBuildDirectory
try {
  & npm install --ignore-scripts
  if ($LASTEXITCODE) { throw 'Cannot install locked dependencies.' }
  & npx expo prebuild --platform android --no-install
  if ($LASTEXITCODE) { throw 'Cannot generate Android project.' }
  $env:ANDROID_HOME = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
  $env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
  $env:NODE_ENV = 'production'
  Push-Location android
  try {
    & .\gradlew.bat app:assembleRelease --no-daemon --max-workers=2
    if ($LASTEXITCODE) { throw 'Android build failed.' }
  } finally { Pop-Location }
  $output = Join-Path $projectDirectory 'dist'
  New-Item -ItemType Directory -Force -Path $output | Out-Null
  $version = (Get-Content (Join-Path $projectDirectory 'app.json') -Raw | ConvertFrom-Json).expo.version
  $target = Join-Path $output "Somio-mobile-$version.apk"
  Copy-Item -LiteralPath (Join-Path $resolvedBuildDirectory 'android\app\build\outputs\apk\release\app-release.apk') -Destination $target -Force
  & (Join-Path $env:ANDROID_HOME 'build-tools\36.0.0\apksigner.bat') verify $target
  if ($LASTEXITCODE) { throw 'APK signature verification failed.' }
  Write-Output $target
} finally { Pop-Location }
