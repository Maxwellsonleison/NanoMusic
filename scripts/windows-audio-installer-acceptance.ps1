#requires -Version 7.2
# Validate Tauri NSIS packages only in a new, offline Windows Sandbox.
[CmdletBinding()]
param(
    [string]$StableDir = 'src-tauri/target/audio-accept/release',
    [string]$LabDir = 'src-tauri/target/audio-lab-accept/release',
    [Parameter(Mandatory)][string]$PreviousInstaller,
    [string]$ContractTest,
    [switch]$McpOnly,
    [switch]$MatchSandboxWebView,
    [switch]$ExpectStaleWebView,
    [switch]$Interactive,
    [switch]$PrivateDesktop
)
$ErrorActionPreference = 'Stop'
Get-Command wsb.exe -ErrorAction Stop | Out-Null
if ($McpOnly -and !$PrivateDesktop) { throw 'MCP checks require a private desktop' }
if (!$McpOnly -and !$ContractTest) { throw 'Provide the audio contract test' }
if ($ExpectStaleWebView -and (!$PrivateDesktop -or $MatchSandboxWebView)) {
    throw 'Stale runtime checks require an unmodified private desktop Sandbox'
}
if ($Interactive -and $PrivateDesktop) { throw 'Choose a single sandbox desktop mode' }
if ($MatchSandboxWebView -and !$PrivateDesktop) {
    throw 'Runtime matching is only for a private sandbox with its own existing WebView2 files'
}
if ($PrivateDesktop) {
    Add-Type -Path (Join-Path $PSScriptRoot 'windows-audio-desktop.cs')
    $sandbox = Get-AppxPackage -Name MicrosoftWindows.WindowsSandbox
    $client = Join-Path $sandbox.InstallLocation 'WindowsSandboxRemoteSession.exe'
    if (!(Test-Path -LiteralPath $client)) { throw 'No local Sandbox desktop client' }
}
$version = (Get-Content -LiteralPath 'package.json' -Raw | ConvertFrom-Json).version
$id = [guid]::NewGuid().ToString()
$root = Join-Path ([IO.Path]::GetTempPath()) "nm-installer-$id"
$inputDir = New-Item -Path (Join-Path $root 'input') -ItemType Directory
$reports = New-Item -Path (Join-Path $root 'reports') -ItemType Directory
Write-Host "Installer acceptance report directory $root"

function Get-PackageRecord([string]$Name, [string]$Product, [string]$Setup, [string]$Build) {
    $item = Get-Item -LiteralPath $Setup
    $productVersion = $item.VersionInfo.ProductVersion
    if ($item.VersionInfo.ProductName -ne $Product) { throw "Unexpected product $Setup" }
    $record = [ordered]@{
        file = "$Name.exe"
        version = $productVersion
        sha256 = (Get-FileHash -LiteralPath $Setup -Algorithm SHA256).Hash
        signature = (Get-AuthenticodeSignature -LiteralPath $Setup).Status.ToString()
    }
    if ($Build) {
        if ($productVersion -ne $version) { throw "Version mismatch $Setup" }
        $binary = Join-Path $Build 'nanomusic.exe'
        $record.buildSha256 = (Get-FileHash -LiteralPath $binary -Algorithm SHA256).Hash
        # tauri-utils 2.9.3 platform.rs defines a single fixed-length bundle
        # marker. Compute the expected NSIS image in memory, leaving disk intact.
        $bytes = [IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $binary).Path)
        $image = [Text.Encoding]::Latin1.GetString($bytes)
        $tag = '__TAURI_BUNDLE_TYPE_VAR_UNK'
        $offset = $image.IndexOf($tag, [StringComparison]::Ordinal)
        if ($offset -lt 0 -or $offset -ne $image.LastIndexOf($tag, [StringComparison]::Ordinal)) {
            throw 'Missing or ambiguous Tauri bundle tag'
        }
        $record.audioWorker = $image.Contains('--nanomusic-audio-wasm-v1')
        if ($record.audioWorker -ne ($Name -eq 'lab')) { throw 'Unexpected audio worker feature selection' }
        [Text.Encoding]::ASCII.GetBytes('__TAURI_BUNDLE_TYPE_VAR_NSS').CopyTo($bytes, $offset)
        $record.payload = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes))
        $record.payloadSignature = (Get-AuthenticodeSignature -LiteralPath $binary).Status.ToString()
        if ($record.signature -notin @('Valid','NotSigned') -or $record.payloadSignature -notin @('Valid','NotSigned')) {
            throw "Invalid or unverified Authenticode signature for $Product"
        }
        $nsi = Get-Content -LiteralPath (Join-Path $Build 'nsis/x64/installer.nsi')
        if ($nsi -notcontains '!define INSTALLWEBVIEW2MODE "embedBootstrapper"' -or
            !($nsi -match '^!include ".*[\\/]webview2\.nsh"$')) { throw 'Missing WebView2 preflight' }
        $bootstrapper = ($nsi -match '^!define WEBVIEW2BOOTSTRAPPERPATH "(.+)"$') -replace '^!define WEBVIEW2BOOTSTRAPPERPATH "(.+)"$', '$1'
        if (@($bootstrapper).Count -ne 1) { throw 'Expected one WebView2 bootstrapper' }
        $auth = Get-AuthenticodeSignature -LiteralPath $bootstrapper
        if ($auth.Status -ne 'Valid' -or $auth.SignerCertificate.Subject -notmatch '^CN=Microsoft Corporation,') {
            throw 'Expected a Microsoft-signed WebView2 bootstrapper'
        }
        $record.bootstrapperSha256 = (Get-FileHash -LiteralPath $bootstrapper -Algorithm SHA256).Hash
        $identity = if ($Name -eq 'stable') { 'com.nanomusic.player' } else { 'com.nanomusic.audioqa.extensions' }
        if ($nsi -notcontains ('!define BUNDLEID "' + $identity + '"') -or
            $nsi -notcontains '!define ARCH "x64"' -or $nsi -notcontains '!define INSTALLMODE "currentUser"') {
            throw "Incorrect installer identity, architecture or installation mode $Setup"
        }
    } elseif ([version]$productVersion -ge [version]$version) {
        throw 'Upgrade test requires an older installer'
    }
    Copy-Item -LiteralPath $Setup -Destination (Join-Path $inputDir $record.file)
    return $record
}

$plan = [ordered]@{
    run = $id
    interactive = $Interactive -or $PrivateDesktop
    privateDesktop = [bool]$PrivateDesktop
    expectStale = [bool]$ExpectStaleWebView
    mcpOnly = [bool]$McpOnly
    stable = Get-PackageRecord 'stable' 'NanoMusic' (Join-Path $StableDir "bundle/nsis/NanoMusic_$($version)_x64-setup.exe") $StableDir
    previous = Get-PackageRecord 'previous' 'NanoMusic' $PreviousInstaller ''
}
if ($McpOnly) {
    $parseErrors = $null
    $guestHelper = Join-Path $PSScriptRoot 'windows-mcp-installed.ps1'
    $null = [Management.Automation.Language.Parser]::ParseFile($guestHelper, [ref]$null, [ref]$parseErrors)
    if ($parseErrors) { throw $parseErrors }
    Get-Content -LiteralPath (Join-Path $PSScriptRoot 'windows-mcp-installed.ps1') -Raw |
        Set-Content -LiteralPath (Join-Path $inputDir 'mcp.ps1') -Encoding utf8BOM
} else {
    $plan.contractHash = (Get-FileHash -LiteralPath $ContractTest -Algorithm SHA256).Hash
    $plan.lab = Get-PackageRecord 'lab' 'NanoMusic Audio QA' (Join-Path $LabDir "bundle/nsis/NanoMusic Audio QA_$($version)_x64-setup.exe") $LabDir
}
if (!$McpOnly -and $plan.stable.payload -eq $plan.lab.payload) { throw 'Lab and shipping binaries must be distinct' }
if ($MatchSandboxWebView) {
    # Host is read-only. The VM receives only version and file hashes.
    $runtimeKey = 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    $installed = Get-ItemProperty -LiteralPath $runtimeKey
    if ($installed.pv -notmatch '^\d+\.\d+\.\d+\.\d+$') { throw 'Invalid host WebView2 version' }
    $versionDir = Join-Path $installed.location $installed.pv
    $state = Get-ItemProperty -LiteralPath $runtimeKey.Replace('\Clients\', '\ClientState\')
    if ($state.pv -ne $installed.pv -or $state.EBWebView -ne $versionDir) {
        throw 'Host WebView2 registration is not a usable reference'
    }
    $plan.runtimeReference = [ordered]@{ version = $installed.pv; files = @{} }
    foreach ($name in @('msedgewebview2.exe','EBWebView\x64\EmbeddedBrowserWebView.dll')) {
        $path = Join-Path $versionDir $name
        $signature = Get-AuthenticodeSignature -LiteralPath $path
        if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '^CN=Microsoft Corporation,') {
            throw "Unverified host WebView2 image $name"
        }
        $plan.runtimeReference.files[$name] = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
    }
}
$plan | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $inputDir 'plan.json') -Encoding utf8BOM
Set-Content -LiteralPath (Join-Path $inputDir 'run.id') -Value $id
Get-Content -LiteralPath (Join-Path $PSScriptRoot 'windows-audio-installer-guest.ps1') -Raw |
    Set-Content -LiteralPath (Join-Path $inputDir 'test.ps1') -Encoding utf8BOM
if (!$McpOnly) { Copy-Item -LiteralPath $ContractTest -Destination (Join-Path $inputDir 'contract.exe') }
$escapedIn = [Security.SecurityElement]::Escape($inputDir.FullName)
$escapedOut = [Security.SecurityElement]::Escape($reports.FullName)
$config = @"
<Configuration>
  <Networking>Disable</Networking><VGpu>Disable</VGpu>
  <ClipboardRedirection>Disable</ClipboardRedirection><AudioInput>Disable</AudioInput>
  <MappedFolders>
    <MappedFolder><HostFolder>$escapedIn</HostFolder><SandboxFolder>C:\Input</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>
    <MappedFolder><HostFolder>$escapedOut</HostFolder><SandboxFolder>C:\Reports</SandboxFolder><ReadOnly>false</ReadOnly></MappedFolder>
  </MappedFolders>
</Configuration>
"@
$command = "powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File C:\Input\test.ps1 -RunId $id"
$file = Join-Path $reports 'result.json'
if ($PrivateDesktop) {
    # Do not use shell activation. Keep the Sandbox viewer on a separate desktop.
    $cfg = Join-Path $root 'acceptance.wsb'
    $logon = "<LogonCommand><Command>$command</Command></LogonCommand>"
    $config.Replace('</Configuration>', "$logon</Configuration>") | Set-Content -LiteralPath $cfg -Encoding utf8
    $viewer = [AudioTestDesktop]::new("NanoMusicQA-$id", $client, ('"' + $client + '" "' + $cfg + '"'), $root)
    try {
        $timer = [Diagnostics.Stopwatch]::StartNew()
        while (!(Test-Path -LiteralPath (Join-Path $reports 'finished'))) {
            if ($viewer.Client.HasExited) { throw "Sandbox client exited early. See $root" }
            if ($timer.Elapsed.TotalSeconds -gt 450) { throw "Sandbox login or test timed out. See $root" }
            Start-Sleep -Milliseconds 500
        }
        if (!$viewer.HasPrivateWindowThread()) { throw 'Unable to verify Sandbox desktop' }
        Write-Host "Confirmed private desktop $($viewer.Name)"
    } finally { $viewer.Dispose() }
} else {
    $started = wsb.exe start --id $id --config $config --raw | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $started.Id -ne $id) { throw 'Unable to create a dedicated Windows Sandbox' }
    try {
        $context = 'System'
        if ($Interactive) {
            # Explicit opt-in only. The connection displays the disposable VM desktop.
            Start-Process -FilePath wsb.exe -ArgumentList "connect --id $id" -WindowStyle Hidden
            $context = 'ExistingLogin'
            for ($attempt = 0; $attempt -lt 45; $attempt++) {
                Start-Sleep -Seconds 1
                $check = wsb.exe exec --id $id --run-as $context --command 'whoami.exe' --raw 2>$null
                if ($LASTEXITCODE -eq 0 -and ($check | ConvertFrom-Json).ExitCode -eq 0) { break }
            }
            if ($attempt -eq 45) { throw 'Sandbox interactive login timed out' }
        }
        $result = wsb.exe exec --id $id --run-as $context --command $command --raw | ConvertFrom-Json
        $exitCode = $LASTEXITCODE
    } finally {
        wsb.exe stop --id $id --raw
        if ($LASTEXITCODE -ne 0) { Write-Warning "Could not close QA sandbox $id" }
    }
}
if (!(Test-Path -LiteralPath $file)) { throw "Sandbox returned no report. See $root" }
$report = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
$report | ConvertTo-Json -Depth 6
if ($report.run -ne $id -or !$report.installationPassed -or (!$McpOnly -and !$report.workerPassed) -or ($McpOnly -and !$report.mcpPassed)) {
    throw "Sandbox package acceptance failed. See $file"
}
foreach ($package in @($plan.stable,$plan.lab)) {
    if ($McpOnly -and !$package) { continue }
    $verified = @($report.steps | Where-Object { $_.step -eq 'verify' -and $_.sha256 -eq $package.payload })
    $expected = if ($package.file -eq 'stable.exe') { 2 } else { 1 }
    if ($verified.Count -ne $expected) { throw "Missing payload check for $($package.file)" }
}
Write-Host "Stable Authenticode $($plan.stable.signature)"
if (!$McpOnly) { Write-Host "Lab Authenticode $($plan.lab.signature)" }
if (!$report.desktopPassed) {
    if ($plan.interactive) { throw 'WebView2 startup in the sandbox desktop failed' }
    Write-Warning 'Session 0 only. Use -PrivateDesktop for desktop startup checks.'
} elseif ($plan.interactive) {
    foreach ($scenario in @('clean','previous','upgrade','lab')) {
        if ($McpOnly -and $scenario -eq 'lab') { continue }
        if ($scenario -eq 'previous' -and $ExpectStaleWebView) {
            $baseline = @($report.steps | Where-Object {
                $_.step -eq 'process-start' -and $_.scenario -eq 'previous' -and !$_.webView -and
                $_.message -match 'Could not find the WebView2 Runtime'
            })
            if ($baseline.Count -ne 1) { throw 'Expected the original runtime failure on the previous package' }
            continue
        }
        $checks = @($report.steps | Where-Object {
            $_.step -eq 'process-start' -and $_.scenario -eq $scenario -and $_.webView -and
            $_.renderers -ge 1 -and $_.navigation -and $_.settings -and $_.workers -eq 0 -and !$_.exited
        })
        if ($checks.Count -ne 1) { throw "Missing startup evidence for $scenario" }
        if ($scenario -ne 'previous') {
            $expectedProbe = if ($ExpectStaleWebView) { 10 } else { 0 }
            $probe = @($report.steps | Where-Object { $_.step -eq "probe-$scenario" -and $_.exitCode -eq $expectedProbe })
            if ($probe.Count -ne 1) { throw "Unexpected runtime discovery for $scenario" }
        }
    }
    if ($PrivateDesktop -and !$report.invalidPathBlocked) { throw 'Invalid runtime path fixture failed' }
}
if ((!$PrivateDesktop -and ($exitCode -ne 0 -or $result.ExitCode -ne 0)) -or ($plan.interactive -and !$report.passed)) {
    throw "Unexpected sandbox exit. See $file"
}
