param(
    [string]$Destination = (Join-Path (Split-Path -Parent $PSScriptRoot) "backend\dist\media-tools"),
    [string]$Cache = (Join-Path $env:LOCALAPPDATA "FileProcessingBuildCache")
)

$ErrorActionPreference = "Stop"
$build = 'ffmpeg-n8.1.4-3-gdda796fddf-win64-lgpl-shared-8.1'
$sha256 = 'c23b5bc8b4da3f48779d358ea01f670d42ab00e13905cc439209c57b62017618'
$url = "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-12-05-12-43/$build.zip"
$mirror = 'https://github.com/v3hgod/file-processing/releases/download/v0.2.2/ffmpeg-windows-x64-toolchain.zip'
$zip = Join-Path $Cache "$build.zip"
New-Item -Path $Cache, $Destination -ItemType Directory -Force | Out-Null
if (!(Test-Path -LiteralPath $zip) -or (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $sha256) {
    try {
        Invoke-WebRequest -Uri $url -OutFile $zip
    } catch {
        Invoke-WebRequest -Uri $mirror -OutFile $zip
    }
}
if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $sha256) {
    throw 'FFmpeg archive checksum did not match the pinned Windows build.'
}

$extracted = Join-Path $Cache 'extracted'
Expand-Archive -LiteralPath $zip -DestinationPath $extracted -Force
$root = Join-Path $extracted $build
$bin = Join-Path $root 'bin'
Get-ChildItem -LiteralPath $bin -File | Where-Object {
    $_.Extension -eq '.dll' -or $_.Name -in 'ffmpeg.exe', 'ffprobe.exe'
} | ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $Destination -Force }
Copy-Item -LiteralPath (Join-Path $root 'LICENSE.txt') -Destination (Join-Path $Destination 'FFmpeg-LICENSE.txt') -Force
$license = Join-Path $Cache 'COPYING.GPLv3'
$licenseHash = '8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903'
if (!(Test-Path -LiteralPath $license) -or (Get-FileHash -LiteralPath $license -Algorithm SHA256).Hash -ne $licenseHash) {
    Invoke-WebRequest -Uri 'https://raw.githubusercontent.com/FFmpeg/FFmpeg/dda796fddf41aaf3131fd154c56f367fed1d9cff/COPYING.GPLv3' -OutFile $license
}
if ((Get-FileHash -LiteralPath $license -Algorithm SHA256).Hash -ne $licenseHash) {
    throw 'FFmpeg license checksum did not match the pinned source.'
}
Copy-Item -LiteralPath $license -Destination (Join-Path $Destination 'FFmpeg-COPYING.GPLv3.txt') -Force
@"
FFmpeg and FFprobe, distributed as independent command-line tools.
Upstream build: $url
SHA-256: $sha256
FFmpeg source: https://github.com/FFmpeg/FFmpeg/tree/dda796fddf41aaf3131fd154c56f367fed1d9cff
Build recipes: https://github.com/FFmpeg-Builds/FFmpeg-Builds/tree/451e14d68f79cb7aa7916ff7f50961fc306ffb1f
Source archives and installer: https://github.com/v3hgod/file-processing/releases/tag/v0.2.2
"@ | Set-Content -LiteralPath (Join-Path $Destination 'FFmpeg-SOURCES.txt') -Encoding utf8
