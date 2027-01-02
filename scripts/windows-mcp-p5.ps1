#requires -Version 7.2
# Run from the repository root with an isolated Release EXE. See docs/MCP_Windows_P5_Acceptance.md.
param(
    [Parameter(Mandatory)][string]$QaExe,
    [Parameter(Mandatory)][string]$Dependencies,
    [ValidateSet('Functional','Recovery','Soak','Sample','Boundary')][string]$Mode = 'Functional',
    [string]$DesktopId
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'P5 requires Windows' }
$identity = 'com.nanomusic.mcp.p5runner'
$qaHome = Join-Path $env:APPDATA $identity
$exe = (Resolve-Path -LiteralPath $QaExe).Path
$modules = (Resolve-Path -LiteralPath $Dependencies).Path
$marker = Join-Path $qaHome '.nm-qa'
Set-Location (Split-Path $PSScriptRoot)
Add-Type -Path scripts/windows-audio-desktop.cs

if (!$DesktopId) {
    # Refuse normal installers, production profiles and reusing an earlier test profile.
    if (![Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($exe)).Contains($identity)) {
        throw "Expected a dedicated $identity build"
    }
    if (Test-Path -LiteralPath $qaHome) { throw 'The QA profile already exists' }
    foreach ($lib in 'playwright-core','@modelcontextprotocol/sdk') {
        if (!(Test-Path -LiteralPath "$modules/node_modules/$lib/package.json")) { throw "Missing $lib" }
    }
    $id = [guid]::NewGuid().ToString('N')
    $work = Join-Path $env:TEMP "NanoMusicQA-$id"
    New-Item -ItemType Directory $work | Out-Null
    $copy = Join-Path $work 'nanomusic.exe'
    Copy-Item -LiteralPath $exe -Destination $copy
    Write-Host "P5 $Mode evidence in $work"
    node scripts/mcp-smoke.mjs $copy
    if ($LASTEXITCODE) { throw 'Unexpected offline behavior' }
    New-Item -ItemType Directory $qaHome | Out-Null
    Set-Content -LiteralPath $marker $id
    $pwsh = Join-Path $PSHOME 'pwsh.exe'
    $cmd = '"{0}" -NoProfile -NonInteractive -WindowStyle Hidden -File "{1}" -DesktopId {2} -Mode {3} -QaExe "{4}" -Dependencies "{5}"' -f $pwsh,$PSCommandPath,$id,$Mode,$copy,$modules
    $desktop = $null
    try {
        $desktop = [AudioTestDesktop]::new("NanoMusicQA-$id",$pwsh,$cmd,$PWD.Path)
        $limit = if ($Mode -eq 'Soak') { 2200000 } elseif ($Mode -eq 'Sample') { 410000 } else { 240000 }
        if (!$desktop.Client.WaitForExit($limit)) {
            $desktop.Client.Kill($true)
            throw 'Timed out on private desktop'
        }
        Get-Content -LiteralPath "$work/run.log" -Tail 16
        if ($desktop.Client.ExitCode -ne 0) { throw "Failed $Mode" }
    } finally {
        if ($desktop) { $desktop.Dispose() }
        if ((Get-Content -LiteralPath $marker) -eq $id -and
            (Resolve-Path -LiteralPath $qaHome).Path -eq $qaHome -and
            !(Get-Process nanomusic -ErrorAction SilentlyContinue | Where-Object Path -eq $copy)) {
            Move-Item -LiteralPath $qaHome -Destination "$work/profile"
        }
    }
    exit 0
}

$work = Join-Path $env:TEMP "NanoMusicQA-$DesktopId"
if ($DesktopId -notmatch '^[0-9a-f]{32}$' -or [AudioTestDesktop]::Current() -ne "NanoMusicQA-$DesktopId" -or
    $exe -ne (Join-Path $work 'nanomusic.exe') -or (Get-Content -LiteralPath $marker) -ne $DesktopId) {
    throw 'Not running in the prepared test desktop'
}
$env:NM_P5_SESSION = "webview-$DesktopId"
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $work $env:NM_P5_SESSION
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=0 --mute-audio'
$log = Join-Path $work 'run.log'
$player = Start-Process -FilePath $exe -WorkingDirectory $work -WindowStyle Hidden -PassThru
try {
    $file = Join-Path $env:WEBVIEW2_USER_DATA_FOLDER 'EBWebView/DevToolsActivePort'
    for ($i=0; $i -lt 120 -and !(Test-Path $file); $i++) { Start-Sleep -Milliseconds 200 }
    $port = [int](Get-Content -LiteralPath $file -First 1)
    Start-Sleep -Milliseconds 1800
    if ($Mode -in @('Soak','Sample')) {
        $monitor = Start-Job -ArgumentList $player.Id,$env:NM_P5_SESSION,"$work/metrics.csv" -ScriptBlock {
            param($playerId,$profileName,$outFile)
            $ErrorActionPreference = "Stop"
            $prev = @{}
            $last = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            while (Get-Process -Id $playerId -ErrorAction SilentlyContinue) {
                Start-Sleep -Seconds 5
                $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                $children = (Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" |
                    Where-Object { $_.CommandLine -like "*$profileName*" }).ProcessId
                foreach ($item in Get-Process -Id (@($playerId) + @($children | Where-Object { $_ })) -ErrorAction SilentlyContinue) {
                    $cpu = if ($prev.ContainsKey($item.Id)) { ($item.CPU - $prev[$item.Id])*100000/($now-$last) }
                    $prev[$item.Id] = $item.CPU
                    [pscustomobject]@{
                        ms=$now; pid=$item.Id; process=$item.ProcessName; cpu=$cpu
                        privateBytes=$item.PrivateMemorySize64; handles=$item.HandleCount
                    } | Export-Csv -Path $outFile -Append -NoTypeInformation
                }
                $last = $now
            }
        }
    }
    node scripts/mcp-windows-p5.mjs $port $exe $env:WEBVIEW2_USER_DATA_FOLDER $player.Id $Mode $modules *> $log
    $exitCode = $LASTEXITCODE
    if ($monitor -and ($monitor.State -ne 'Running' -or !(Test-Path "$work/metrics.csv"))) {
        throw 'Missing resource data'
    }
} catch {
    $_ | Out-String | Add-Content $log
    $exitCode = 1
} finally {
    if (!$player.HasExited) { $player.Kill($true); $null = $player.WaitForExit(5000) }
    if ($monitor) { Remove-Job $monitor -Force }
}
exit $exitCode
