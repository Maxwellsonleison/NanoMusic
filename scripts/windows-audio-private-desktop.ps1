#requires -Version 7.2
# Run the QA harness and its folder picker on a dedicated, never-activated Win32 desktop.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$App,
    [Parameter(Mandatory)][string]$Sdk,
    [Parameter(Mandatory)][string]$Playwright,
    [Parameter(Mandatory)][string]$Plan,
    [Parameter(Mandatory)][string]$Log,
    [ValidateRange(0,86400)][int]$Seconds = 3660,
    [switch]$Child
)

$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $PSScriptRoot 'windows-audio-desktop.cs')

if (!$Child) {
    if (Test-Path -LiteralPath $Log) { throw 'Use a new log path for each run' }
    $name = "NanoMusicQA-$([guid]::NewGuid())"
    $exe = Join-Path $PSHOME 'pwsh.exe'
    $params = @($exe,'-NoProfile','-NonInteractive','-WindowStyle','Hidden','-File',$PSCommandPath,
        '-App',(Resolve-Path -LiteralPath $App).Path,'-Sdk',(Resolve-Path -LiteralPath $Sdk).Path,
        '-Playwright',(Resolve-Path -LiteralPath $Playwright).Path,'-Plan',(Resolve-Path -LiteralPath $Plan).Path,
        '-Log',[IO.Path]::GetFullPath($Log,$PWD.Path),'-Seconds',"$Seconds",'-Child')
    $command = ($params | ForEach-Object {
        if ($_ -match '"') { throw 'Unexpected quote in path' }
        '"' + $_ + '"'
    }) -join ' '
    $previous = $env:NM_AUDIO_DESKTOP
    $env:NM_AUDIO_DESKTOP = $name
    try {
        $desktop = [AudioTestDesktop]::new($name, $exe, $command, $PWD.Path)
        try {
            $desktop.Client.WaitForExit()
            if ($desktop.Client.ExitCode) { throw "Private desktop test failed. See $Log" }
        } finally { $desktop.Dispose() }
    } finally { $env:NM_AUDIO_DESKTOP = $previous }
    return
}

$desktop = [AudioTestDesktop]::Current()
if ($desktop -notmatch '^NanoMusicQA-[0-9a-f-]{36}$' -or $desktop -ne $env:NM_AUDIO_DESKTOP) {
    throw 'Refusing to run on the active user desktop'
}
try {
    $expected = (Get-Content -LiteralPath $Plan -Raw | ConvertFrom-Json).lab
    $hash = (Get-FileHash -LiteralPath $App -Algorithm SHA256).Hash
    if (!$expected.audioWorker -or $hash -ne $expected.payload) { throw 'Wrong installed QA executable' }
    $env:NM_AUDIO_SOAK_SECONDS = "$Seconds"
    "Verified desktop $desktop" | Set-Content -LiteralPath $Log
    node scripts/audio-extensions-regression.mjs $App $Sdk $Playwright *>> $Log
    exit $LASTEXITCODE
} catch {
    $_ | Out-String | Add-Content -LiteralPath $Log
    exit 1
}
