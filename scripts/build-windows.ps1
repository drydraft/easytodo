$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

Write-Host "[1/5] Running Rust unit & protocol tests..." -ForegroundColor Cyan
cargo test -p easytodo-core -p easytodo-mcp -p easytodo-anim
if ($LASTEXITCODE) { throw "Rust tests failed" }

Write-Host "[2/5] Building easytodo-mcp.exe (release)..." -ForegroundColor Cyan
cargo build --release -p easytodo-mcp
if ($LASTEXITCODE) { throw "MCP build failed" }

$BinDir = Join-Path $Root "apps\desktop\src-tauri\binaries"
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
Copy-Item -Force `
  (Join-Path $Root "target\release\easytodo-mcp.exe") `
  (Join-Path $BinDir "easytodo-mcp-x86_64-pc-windows-msvc.exe")

Write-Host "[3/5] Installing & building desktop frontend..." -ForegroundColor Cyan
Set-Location (Join-Path $Root "apps\desktop")
if (-not (Test-Path "node_modules")) {
  pnpm install
  if ($LASTEXITCODE) { throw "Dependency installation failed" }
}
pnpm build
if ($LASTEXITCODE) { throw "Frontend build failed" }

Write-Host "[4/5] Packaging EasyTodo Windows NSIS installer..." -ForegroundColor Cyan
pnpm tauri build --bundles nsis
if ($LASTEXITCODE) { throw "NSIS packaging failed" }

Write-Host "[5/5] Testing upgrades with live MCP sessions..." -ForegroundColor Cyan
& (Join-Path $PSScriptRoot "test-windows-mcp-upgrade.ps1")

Write-Host "Build completed! Installer artifacts:" -ForegroundColor Green
Get-ChildItem (Join-Path $Root "target\release\bundle\nsis\*.exe") | Select-Object FullName, @{N="SizeMB";E={[math]::Round($_.Length/1MB,2)}}
