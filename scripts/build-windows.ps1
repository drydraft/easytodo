$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

Write-Host "[1/4] Running Rust unit & protocol tests..." -ForegroundColor Cyan
cargo test -p easytodo-core -p easytodo-mcp

Write-Host "[2/4] Building easytodo-mcp.exe (release)..." -ForegroundColor Cyan
cargo build --release -p easytodo-mcp

$BinDir = Join-Path $Root "apps\desktop\src-tauri\binaries"
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
Copy-Item -Force `
  (Join-Path $Root "target\release\easytodo-mcp.exe") `
  (Join-Path $BinDir "easytodo-mcp-x86_64-pc-windows-msvc.exe")

Write-Host "[3/4] Installing & building desktop frontend..." -ForegroundColor Cyan
Set-Location (Join-Path $Root "apps\desktop")
if (-not (Test-Path "node_modules")) {
  pnpm install
}
pnpm build

Write-Host "[4/4] Packaging EasyTodo Windows NSIS installer..." -ForegroundColor Cyan
pnpm tauri build --bundles nsis

Write-Host "Build completed! Installer artifacts:" -ForegroundColor Green
Get-ChildItem (Join-Path $Root "target\release\bundle\nsis\*.exe") | Select-Object FullName, @{N="SizeMB";E={[math]::Round($_.Length/1MB,2)}}
