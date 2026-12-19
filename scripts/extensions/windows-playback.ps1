#requires -Version 7.3
# Run from the checkout root. Each stage keeps its own evidence, even on failure.
param(
    [Parameter(Mandatory)][string]$Root,
    [Parameter(Mandatory)][ValidateSet('prepare','soak','matrix','candidate','downloads','lyrics','blocked','recovery','energy','pairs','idle','report')][string]$Stage,
    [string]$Driver, [string]$FFmpeg
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if (!$IsWindows -or ![IO.Path]::IsPathFullyQualified($Root)) { throw 'Use a new absolute Windows evidence path.' }
$commit = git rev-parse HEAD
$stock = Join-Path $Root 'stock'
$schemeSaver = 'a1841308-3541-4fab-bc81-f71556f20b4a'
function Get-NanoPowerScheme {
    $line = powercfg.exe /getactivescheme
    if ($line -notmatch '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}') { throw 'No active power scheme' }
    return $Matches[0].ToLowerInvariant()
}
function Write-NanoReceipt($file, $data) {
    $data | ConvertTo-Json -Depth 24 | Set-Content -LiteralPath $file -Encoding utf8NoBOM
}
if ($Stage -eq 'prepare') {
    New-Item -ItemType Directory -Path $Root | Out-Null
    New-Item -ItemType Directory -Path $stock | Out-Null
    Write-NanoReceipt "$Root/baseline.json" @{
        commit=$commit; started=[DateTimeOffset]::Now.ToUnixTimeMilliseconds()
        scheme=(Get-NanoPowerScheme); hasBattery=(@(Get-CimInstance Win32_Battery).Count -gt 0)
    }
    $windows = (Get-Content src-tauri/tauri.conf.json -Raw | ConvertFrom-Json).app.windows
    $windows[0].title = 'NanoMusic Plugin QA'
    $id = "com.nanomusic.pluginqa.closeout$([DateTimeOffset]::Now.ToUnixTimeMilliseconds())"
    Write-NanoReceipt "$stock/candidate.conf.json" @{identifier=$id; app=@{windows=@($windows)}}
    Remove-Item Env:VITE_NANOMUSIC_SCENE_DIAGNOSTICS -ErrorAction SilentlyContinue
    node node_modules/@tauri-apps/cli/tauri.js build --no-bundle --config "$stock/candidate.conf.json" -- --locked --no-default-features --features plugin-release-candidate
    Copy-Item -LiteralPath 'src-tauri/target/release/nanomusic.exe' -Destination $stock
    Write-NanoReceipt "$stock/build.json" @{
        identifier=$id; commit=$commit; features=@('plugin-release-candidate')
        binarySha256=(Get-FileHash "$stock/nanomusic.exe").Hash.ToLowerInvariant()
    }
    cargo build --manifest-path src-tauri/Cargo.toml --release --locked --no-default-features --features plugin-sdk,plugin-release-candidate --bin plugin_sdk
    Copy-Item -LiteralPath 'src-tauri/target/release/plugin_sdk.exe' -Destination $stock
    return
}
if ($Stage -eq 'report') {
    node scripts/extensions/windows-playback-report.mjs $Root
    return
}
$baseline = Get-Content "$Root/baseline.json" -Raw | ConvertFrom-Json
if ($baseline.commit -ne $commit) { throw 'Use a single source revision for the entire run.' }
if ($Stage -eq 'soak') {
    node scripts/extensions/theme-native-windows.mjs --soak --output "$Root/soak"
    return
}
if ($Stage -eq 'matrix') {
    $extra = @()
    if ($FFmpeg) { $extra = @('--ffmpeg', $FFmpeg) }
    node scripts/extensions/theme-coexistence-windows.mjs --output "$Root/matrix" @extra
    return
}
if ($Stage -eq 'idle') {
    $idle = Join-Path $Root 'idle'
    New-Item -ItemType Directory -Path $idle | Out-Null
    foreach ($arm in 'cycles','control') {
        $extra = @()
        if ($arm -eq 'control') { $extra = @('--control') }
        node scripts/extensions/plugin-native-renderer.mjs --sdk "$stock/plugin_sdk.exe" --cycles 60 --idle @extra --build-only --output "$idle/$arm"
    }
    foreach ($arm in 'cycles','control') {
        node scripts/extensions/plugin-native-renderer.mjs --run-only --output "$idle/$arm"
    }
    node scripts/extensions/windows-playback-report.mjs $idle --idle
    return
}
if ($Stage -eq 'pairs') {
    # Counterbalance order. Prebuilding all six is optional. Never recycle a profile.
    foreach ($round in 1..3) {
        $arms = @('cycles','control')
        if ($round -eq 2) { [array]::Reverse($arms) }
        foreach ($arm in $arms) {
            $suffix = if ($round -eq 1) { '' } else { "-$round" }
            $out = "$Root/build-$arm$suffix"
            if (!(Test-Path -LiteralPath $out)) {
                $extra = @()
                if ($arm -eq 'control') { $extra = @('--control') }
                node scripts/extensions/plugin-native-renderer.mjs --sdk "$stock/plugin_sdk.exe" --cycles 60 @extra --build-only --output $out
            }
            $build = Get-Content "$out/build.json" -Raw | ConvertFrom-Json
            if ($build.cycles -ne 60 -or $build.control -ne ($arm -eq 'control') -or
                $build.identifier -notmatch '^com\.nanomusic\.pluginrenderer\.r[0-9]+$' -or
                (Test-Path -LiteralPath (Join-Path $env:APPDATA $build.identifier))) { throw "Expected a fresh $arm candidate" }
            $before = Get-NanoPowerScheme
            node scripts/extensions/plugin-native-renderer.mjs --run-only --output $out
            Write-NanoReceipt "$out/trial.json" @{commit=$commit; round=$round; arm=$arm; before=$before; after=(Get-NanoPowerScheme)}
        }
    }
    return
}

$build = Get-Content "$stock/build.json" -Raw | ConvertFrom-Json
$id = $build.identifier
$env:NANOMUSIC_WINDOWS_QA_EXE = "$stock/nanomusic.exe"
if ($id -notmatch '^com\.nanomusic\.pluginqa\.closeout[0-9]+$' -or $build.commit -ne $commit -or
    (Get-FileHash $env:NANOMUSIC_WINDOWS_QA_EXE).Hash -ne $build.binarySha256) { throw 'Unexpected candidate build' }
if ($Driver) { $env:NANOMUSIC_EDGE_DRIVER = (Resolve-Path -LiteralPath $Driver).Path }
foreach ($port in 4444, 9222) {
    if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) {
        throw "Local port $port is already in use."
    }
}
$env:GITHUB_SHA = $commit
$env:NANOMUSIC_WINDOWS_QA_OUTPUT = "$Root/$Stage"
$data = Join-Path $env:APPDATA $id
if (Test-Path -LiteralPath $data) { throw "Candidate profile must start empty: $data" }
if (Test-Path -LiteralPath "$Root/$Stage") { throw 'Use a fresh output directory for each stage.' }
function Invoke-NanoCandidate {
    $flags = @('--plugins')
    if ($Stage -in 'downloads','lyrics','blocked') { $env:NANOMUSIC_VERIFY_SOURCE = $Stage }
    else { $flags += '--playback' }
    node scripts/windows-native-regression.mjs @flags
    if ($Stage -eq 'blocked') {
        $env:NANOMUSIC_VERIFY_SOURCE = 'blocked-restart'
        $env:NANOMUSIC_WINDOWS_QA_OUTPUT = "$Root/blocked/restart"
        node scripts/windows-native-regression.mjs @flags
    }
}
try {
    if ($Stage -eq 'recovery') {
        node scripts/extensions/theme-native-recovery.mjs --candidate $stock --output "$Root/recovery"
        return
    }
    $packages = New-Item -ItemType Directory -Path "$Root/$Stage/packages"
    $next = "$Root/$Stage/bilibili-next"
    Copy-Item -LiteralPath examples/plugins/bilibili-audio -Destination $next -Recurse
    $manifest = Get-Content "$next/manifest.json" -Raw | ConvertFrom-Json
    $v = [version]$manifest.version
    $manifest.version = "$($v.Major).$($v.Minor).$($v.Build + 1)"
    Write-NanoReceipt "$next/manifest.json" $manifest
    foreach ($name in 'harbor','lrclib','bilibili-next') {
        $src = if ($name -eq 'bilibili-next') { $next } else { "examples/plugins/$name" }
        $dest = Join-Path $packages.FullName "$name.nmplugin"
        & "$stock/plugin_sdk.exe" plugin-pack $src $dest
        & "$stock/plugin_sdk.exe" plugin-check $dest --ready | Out-Null
    }
    if ($Stage -ne 'energy') { Invoke-NanoCandidate; return }
    $power = @{original=(Get-NanoPowerScheme); hasBattery=(@(Get-CimInstance Win32_Battery).Count -gt 0)}
    Write-NanoReceipt "$Root/energy/power.json" $power
    try {
        powercfg.exe /setactive $schemeSaver
        $power.before = Get-NanoPowerScheme
        if ($power.before -ne $schemeSaver) { throw 'Power saver was not activated.' }
        $env:NANOMUSIC_VERIFY_POWER = "1"
        Invoke-NanoCandidate
        $power.after = Get-NanoPowerScheme
        if ($power.after -ne $schemeSaver) { throw 'Power scheme changed during playback.' }
    } finally {
        powercfg.exe /setactive $power.original
        $power.restored = Get-NanoPowerScheme
        Write-NanoReceipt "$Root/energy/power.json" $power
        if ($power.restored -ne $power.original) { throw 'Could not restore original power plan.' }
    }
} finally {
    # Keep evidence. Only rename the new QA profile directly under this user's app data.
    if (Test-Path -LiteralPath $data) {
        $folder = Get-Item -LiteralPath $data
        if ($folder.LinkType -or $folder.Name -ne $id -or $folder.Parent.FullName -ne (Resolve-Path $env:APPDATA).Path) {
            throw 'Unexpected QA profile path'
        }
        Rename-Item -LiteralPath $folder.FullName -NewName "$id-$Stage-$([guid]::NewGuid().ToString('N'))"
    }
}
