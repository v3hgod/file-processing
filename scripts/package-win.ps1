$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
& (Join-Path $PSScriptRoot "setup-media-tools.ps1")

Write-Host "=== 1/3 构建后端 PyInstaller Sidecar ===" -ForegroundColor Cyan
Set-Location (Join-Path $Root "backend")
uv run pyinstaller --noconfirm --clean sidecar.spec
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "=== 2/3 构建前端与 Electron 桌面端 ===" -ForegroundColor Cyan
Set-Location (Join-Path $Root "apps\desktop")
$env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"
npm run dist:win
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "=== 3/3 打包完成，产物位于 $Root\release ===" -ForegroundColor Green
Get-ChildItem (Join-Path $Root "release") | Select-Object Name, Length, LastWriteTime
