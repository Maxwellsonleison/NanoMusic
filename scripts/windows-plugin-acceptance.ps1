[CmdletBinding()]
param(
    [ValidateRange(3,240)][int]$Cycles = 72,
    [ValidatePattern('^[a-f0-9]{40}([a-f0-9]{24})?$')][string]$Commit
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$evidence = Join-Path $root 'tests/.windows-regression/plugin-candidate'
if (Test-Path -LiteralPath $evidence) { throw 'Use a fresh Git checkout or extract a fresh source ZIP for each run.' }
$null = New-Item -ItemType Directory -Path "$evidence/packages" -Force
$utf8 = New-Object System.Text.UTF8Encoding($false)
$failures = New-Object 'System.Collections.Generic.List[string]'
$steps = New-Object 'System.Collections.Generic.List[object]'
$startedAt = [DateTimeOffset]::UtcNow
$receipt = [ordered]@{
    schemaVersion = 1
    source = $null
    sourceKind = $null
    identifier = "com.nanomusic.pluginqa.local.r$($startedAt.ToUnixTimeMilliseconds())"
    cycles = $Cycles
    startedAt = $startedAt.ToString('o')
    passed = $false
}

function Invoke-Step([string]$Name, [string]$Tool, [string[]]$Arguments) {
    Write-Host "== $Name =="
    $step = [ordered]@{ name = $Name; passed = $false; exitCode = $null }
    $elapsed = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        & $Tool @Arguments
        $step.exitCode = $LASTEXITCODE
        if ($LASTEXITCODE -ne 0) { throw "$Name failed with exit code $LASTEXITCODE." }
        $step.passed = $true
    }
    finally {
        $step.elapsedMs = $elapsed.ElapsedMilliseconds
        $steps.Add($step)
    }
}

function Invoke-Acceptance([string]$Name, [scriptblock]$Action) {
    try { & $Action }
    catch {
        $failures.Add("$Name : $($_.Exception.Message)")
        Write-Warning $failures[$failures.Count - 1]
    }
}

try {
    if (Test-Path -LiteralPath (Join-Path $root '.git')) {
        $receipt.sourceKind = 'git'
        $head = & git rev-parse --verify HEAD
        if ($LASTEXITCODE -ne 0 -or $head -notmatch '^[a-f0-9]{40}([a-f0-9]{24})?$') {
            throw 'Cannot identify the checked-out Git commit.'
        }
        $receipt.source = $head
        if ($Commit -and $head -ne $Commit) { throw "Checked-out commit $head differs from expected commit $Commit." }
        $changes = & git status --porcelain=v1 --untracked-files=all
        if ($LASTEXITCODE -ne 0 -or $changes) { throw 'Run acceptance from a clean Git checkout.' }
    } else {
        if ($Commit) { throw 'A Git checkout is required when specifying -Commit.' }
        $receipt.sourceKind = 'archive'
        $receipt.source = (Get-Content -LiteralPath 'source-id.txt' -Raw -Encoding UTF8).Trim()
        if ($receipt.source -notmatch '^[a-f0-9]{64}$') { throw 'Invalid source snapshot identifier.' }
    }
    $env:GITHUB_SHA = $receipt.source
    if ($env:OS -ne 'Windows_NT' -or -not [Environment]::Is64BitOperatingSystem) {
        throw 'This acceptance must run on Windows x64.'
    }
    foreach ($tool in 'node.exe', 'bun.exe', 'cargo.exe', 'tar.exe') {
        if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "Missing prerequisite: $tool" }
    }
    $nodeVersion = & node.exe --version
    if ($LASTEXITCODE -ne 0 -or $nodeVersion -notmatch '^v(\d+)\.' -or [int]$Matches[1] -lt 24) {
        throw 'Node.js 24 or newer is required.'
    }
    foreach ($port in 4444, 9222) {
        if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) {
            throw "Local port $port is in use. Free it before starting this isolated run."
        }
    }

    $env:CARGO_TARGET_DIR = Join-Path $PWD 'src-tauri/target'
    Remove-Item Env:VITE_NANOMUSIC_SCENE_DIAGNOSTICS -ErrorAction SilentlyContinue
    $flags = @('--locked', '--no-default-features', '--features', 'plugin-release-candidate')
    $cargoFlags = @('--manifest-path', 'src-tauri/Cargo.toml', '--release') + $flags
    Invoke-Step 'Install pinned frontend dependencies' 'bun.exe' @('install', '--frozen-lockfile')
    Invoke-Step 'Check plugin contracts' 'node.exe' @('scripts/extensions/generate-contracts.mjs', '--check')
    Invoke-Step 'Check the Scene release gate' 'node.exe' @('--experimental-strip-types', '--test', 'tests/extensions/sceneBuildPolicy.test.ts')
    Invoke-Step 'Test process attribution fixtures' 'node.exe' @('--test', 'scripts/extensions/webview2-process-observation.test.mjs')
    Invoke-Step 'Build the archive and SDK tools' 'cargo.exe' @(
        'build', '--manifest-path', 'src-tauri/Cargo.toml', '--release', '--locked',
        '--no-default-features', '--features', 'theme-tools,plugin-release-candidate', '--bin', 'theme_tool', '--bin', 'plugin_sdk'
    )

    $config = Join-Path $evidence 'tauri.qa.conf.json'
    $windows = (Get-Content src-tauri/tauri.conf.json -Raw | ConvertFrom-Json).app.windows
    $windows[0].title = 'NanoMusic Plugin QA'
    $configData = @{ identifier = $receipt.identifier; app = @{ windows = @($windows) } }
    [IO.File]::WriteAllText($config, ($configData | ConvertTo-Json -Depth 32), $utf8)
    Invoke-Step 'Build the isolated production frontend and native host' 'node.exe' (
        @('node_modules/@tauri-apps/cli/tauri.js', 'build', '--no-bundle', '--config', $config, '--') + $flags
    )

    $hostDir = New-Item -ItemType Directory -Path (Join-Path $evidence 'host')
    $env:NANOMUSIC_WINDOWS_QA_EXE = Join-Path $hostDir.FullName 'nanomusic.exe'
    Copy-Item -LiteralPath 'src-tauri/target/release/nanomusic.exe' -Destination $env:NANOMUSIC_WINDOWS_QA_EXE
    $env:NANOMUSIC_WORKER_TEST_EXE = $env:NANOMUSIC_WINDOWS_QA_EXE
    $receipt.productionHostSha256 = (Get-FileHash -LiteralPath $env:NANOMUSIC_WINDOWS_QA_EXE -Algorithm SHA256).Hash.ToLowerInvariant()
    $sdk = (Resolve-Path 'src-tauri/target/release/plugin_sdk.exe').Path
    $packer = (Resolve-Path 'src-tauri/target/release/theme_tool.exe').Path

    Invoke-Acceptance 'Worker and native repository' {
        Invoke-Step 'Run the isolated worker integration suite' 'cargo.exe' (
            @('test') + $cargoFlags + @('--test', 'plugin_worker', '--', '--include-ignored')
        )
        $ordinary = @(Invoke-Step 'Build the ordinary recovery test host' 'cargo.exe' @(
            'test', '--manifest-path', 'src-tauri/Cargo.toml', '--release', '--locked', '--no-default-features',
            '--lib', '--no-run', '--message-format=json'
        ) | ForEach-Object {
            $message = ConvertFrom-Json -InputObject $_
            if ($message.executable -and $message.target.name -eq 'nanomusic_lib' -and $message.profile.test) { $message.executable }
        })
        if ($ordinary.Count -ne 1) { throw 'Could not locate the ordinary build recovery test executable.' }
        $env:NANOMUSIC_ORDINARY_UPDATE_TEST_EXE = $ordinary[0]
        Invoke-Step 'Run native plugin repository integration' 'cargo.exe' (
            @('test') + $cargoFlags + @('--lib', 'extensions::', '--', '--include-ignored')
        )
    }
    Invoke-Acceptance 'SDK archive and UI packages' {
        $sdkArchive = Join-Path $evidence 'NanoMusic-Plugin-SDK-Windows.zip'
        Invoke-Step 'Export the Windows SDK' 'node.exe' @('scripts/extensions/export-plugin-sdk.mjs', $sdkArchive)
        $sdkDigest = (Get-FileHash -Algorithm SHA256 -LiteralPath $sdkArchive).Hash.ToLowerInvariant()
        "$sdkDigest  NanoMusic-Plugin-SDK-Windows.zip" | Set-Content -Encoding Ascii "$sdkArchive.sha256"
        foreach ($name in 'harbor', 'lrclib', 'bilibili-audio') {
            $archive = Join-Path "$evidence/packages" "$name.nmplugin"
            Invoke-Step "Pack $name" $packer @('plugin-pack', "examples/plugins/$name", $archive)
            Invoke-Step "Check $name" $packer @('plugin-check', $archive, '--ready')
        }
        $candidate = Join-Path $evidence 'bilibili-next-source'
        Copy-Item -Recurse -LiteralPath 'examples/plugins/bilibili-audio' -Destination $candidate
        $manifestPath = Join-Path $candidate 'manifest.json'
        $manifest = Get-Content -Encoding UTF8 -LiteralPath $manifestPath -Raw | ConvertFrom-Json
        $version = [version]$manifest.version
        $manifest.version = "$($version.Major).$($version.Minor).$($version.Build + 1)"
        [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 32), $utf8)
        $next = Join-Path "$evidence/packages" 'bilibili-next.nmplugin'
        Invoke-Step 'Pack candidate update' $packer @('plugin-pack', $candidate, $next)
        Invoke-Step 'Check candidate update' $packer @('plugin-check', $next, '--ready')
    }

    Invoke-Acceptance 'Native WebView2 plugin window' {
        $version = $null
        foreach ($base in 'HKLM:\SOFTWARE', 'HKCU:\SOFTWARE', 'HKLM:\SOFTWARE\WOW6432Node', 'HKCU:\SOFTWARE\WOW6432Node') {
            $key = Join-Path $base 'Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
            if (Test-Path $key) {
                $version = (Get-ItemProperty -LiteralPath $key -Name pv -ErrorAction SilentlyContinue).pv
                if ($version) { break }
            }
        }
        if ($version -notmatch '^\d+\.\d+\.\d+\.\d+$') { throw 'Microsoft Edge WebView2 Runtime is unavailable.' }
        $driverZip = Join-Path $evidence 'edgedriver.zip'
        Invoke-WebRequest -UseBasicParsing "https://msedgedriver.microsoft.com/$version/edgedriver_win64.zip" -OutFile $driverZip
        Expand-Archive -LiteralPath $driverZip -DestinationPath $root -Force
        Invoke-Step 'Run the WebView2 plugin management and download flow' 'node.exe' @('scripts/windows-native-regression.mjs', '--plugins')
        $report = Get-Content -LiteralPath (Join-Path $evidence 'report.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($report.passed -ne $true -or $report.buildRef -ne $receipt.source -or
            $report.binarySha256 -ne $receipt.productionHostSha256) {
            throw 'The native window result does not prove success for this source snapshot.'
        }
    }
    Invoke-Acceptance 'Native renderer resource cycles' {
        $renderer = Join-Path $evidence 'renderer'
        Invoke-Step 'Run the WebView2 renderer continuity and working-set checks' 'node.exe' @(
            'scripts/extensions/plugin-native-renderer.mjs', '--output', $renderer, '--sdk', $sdk, '--cycles', "$Cycles"
        )
        $launcher = Get-Content -LiteralPath (Join-Path $renderer 'launcher.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($launcher.status -ne 'passed' -or $launcher.cycles -ne $Cycles) {
            throw 'The renderer result does not prove success for the requested cycles.'
        }
    }
}
catch {
    $failures.Add("Setup : $($_.Exception.Message)")
    Write-Warning $failures[$failures.Count - 1]
}
finally {
    $receipt.finishedAt = [DateTimeOffset]::UtcNow.ToString('o')
    $receipt.passed = $failures.Count -eq 0
    $receipt.steps = $steps.ToArray()
    $receipt.failures = $failures.ToArray()
    [IO.File]::WriteAllText((Join-Path $evidence 'local-run.json'), ($receipt | ConvertTo-Json -Depth 8), $utf8)
    Write-Host "Evidence: $evidence"
}
if (-not $receipt.passed) { throw 'Acceptance failed. See local-run.json and the console output.' }
