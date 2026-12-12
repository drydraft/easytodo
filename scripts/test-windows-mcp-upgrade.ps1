# Run after pnpm tauri build --bundles nsis. Exercise only the sidecar steps,
# without registering a product, touching shortcuts, or closing the real app.
param([string]$MakeNsis)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$tauri = Join-Path $root 'apps\desktop\src-tauri'
$template = Get-Content -LiteralPath (Join-Path $root 'target\release\nsis\x64\installer.nsi')
$sidecar = Join-Path $tauri 'binaries\easytodo-mcp-x86_64-pc-windows-msvc.exe'
$expected = (Get-FileHash -LiteralPath $sidecar).Hash
if (!$MakeNsis) {
    $MakeNsis = (Get-Item "$env:LOCALAPPDATA\tauri\NSIS-*\makensis.exe" |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1).FullName
}
$fileStep = @($template | Where-Object { $_ -match '^\s*File .*easytodo-mcp.*\.exe"' })
if ($fileStep.Count -ne 1) { throw 'Expected one bundled MCP executable' }
$hooks = $template | Where-Object { $_ -match '^!include .*mcp-upgrade\.nsh"' }
$testRoot = Join-Path $root ('target\mcp-upgrade-' + [guid]::NewGuid().ToString('N'))
$install = Join-Path $testRoot "$([char]0x5b89)$([char]0x88c5) test"
$exe = Join-Path $install 'easytodo-mcp.exe'
$runner = Join-Path $testRoot 'probe.exe'
$sessions = @()

function Invoke-UpgradeProbe([bool]$ExpectSuccess = $true) {
    $process = Start-Process -FilePath $runner -ArgumentList '/S /P /UPDATE' -WindowStyle Hidden -PassThru -Wait
    if (($process.ExitCode -eq 0) -ne $ExpectSuccess) {
        throw "Unexpected installer exit code $($process.ExitCode), expected success = $ExpectSuccess"
    }
    if ($ExpectSuccess -and (Get-FileHash -LiteralPath $exe).Hash -ne $expected) {
        throw 'New MCP binary was not installed at the registered path'
    }
}

function Assert-McpResponds($Process) {
    $Process.StandardInput.WriteLine('{"jsonrpc":"2.0","id":1,"method":"tools/list"}')
    $line = $Process.StandardOutput.ReadLineAsync()
    if (!$line.Wait(5000) -or $line.Result -notmatch 'list_todos') { throw 'MCP session lost' }
}

New-Item -ItemType Directory -Path $testRoot | Out-Null
try {
    $script = Join-Path $testRoot 'probe.nsi'
    @"
Unicode true
RequestExecutionLevel user
SilentInstall silent
OutFile "$runner"
!include LogicLib.nsh
!define TAURIDIR "$tauri"
$hooks
Var PassiveMode
Section
  StrCpy @@PassiveMode 1
  StrCpy @@INSTDIR "$install"
  SetOutPath @@INSTDIR
  !ifmacrodef NSIS_HOOK_PREINSTALL
    !insertmacro NSIS_HOOK_PREINSTALL
  !endif
  $fileStep
  IfFileExists "@@INSTDIR\lock-staged" 0 +2
    FileOpen @@9 "@@INSTDIR\easytodo-mcp.exe.pending" r
  !ifmacrodef NSIS_HOOK_POSTINSTALL
    !insertmacro NSIS_HOOK_POSTINSTALL
  !endif
SectionEnd
"@.Replace('@@', '$') | Set-Content -LiteralPath $script -Encoding UTF8
    & $MakeNsis /INPUTCHARSET UTF8 /V2 $script
    if ($LASTEXITCODE) { throw 'Could not compile isolated NSIS probe' }
    Invoke-UpgradeProbe
    Write-Host 'Fresh install passed'
    # Mark each prior image with trailing bytes to distinguish it from the new EXE.
    foreach ($generation in 1..2) {
        [IO.File]::AppendAllText($exe, "generation-$generation")
        $start = [Diagnostics.ProcessStartInfo]::new($exe)
        $start.UseShellExecute = $false
        $start.CreateNoWindow = $true
        $start.RedirectStandardInput = $true
        $start.RedirectStandardOutput = $true
        $start.EnvironmentVariables['EASYTODO_DATA_DIR'] = Join-Path $testRoot 'db'
        $sessions += [Diagnostics.Process]::Start($start)
        Assert-McpResponds $sessions[-1]
        Invoke-UpgradeProbe
        foreach ($session in $sessions) { Assert-McpResponds $session }
        Write-Host "Upgrade $generation passed, existing sessions still respond"
    }
    $lock = [IO.File]::Open($exe, 'Open', 'Read', 'None')
    try { Invoke-UpgradeProbe $false } finally { $lock.Dispose() }
    if ((Get-FileHash -LiteralPath $exe).Hash -ne $expected) { throw 'Lock failure lost the old EXE' }
    Write-Host 'Exclusive lock failed safely'
    [IO.File]::AppendAllText($exe, 'must-be-restored')
    $old = (Get-FileHash -LiteralPath $exe).Hash
    $marker = New-Item -Path (Join-Path $install 'lock-staged') -ItemType File
    Invoke-UpgradeProbe $false
    if ((Get-FileHash -LiteralPath $exe).Hash -ne $old) { throw 'Rollback lost the previous image' }
    Remove-Item -LiteralPath $marker.FullName
    Invoke-UpgradeProbe
    Write-Host 'Staged-file lock rolled back, subsequent retry passed'
} finally {
    foreach ($session in $sessions) {
        $session.StandardInput.Close()
        if (!$session.WaitForExit(5000)) { throw 'Test sidecar did not exit' }
        $session.Dispose()
    }
    $resolved = (Resolve-Path -LiteralPath $testRoot).Path
    if ((Split-Path -Parent $resolved) -eq (Join-Path $root 'target') -and
        (Split-Path -Leaf $resolved) -match '^mcp-upgrade-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
