# Executed by windows-audio-installer-acceptance.ps1 only in its offline disposable VM.
param([Parameter(Mandatory)][guid] $RunId)
$ErrorActionPreference = 'Stop'
if ($PSScriptRoot -ne 'C:\Input' -or
    (Get-CimInstance Win32_ComputerSystem).Model -ne 'Virtual Machine' -or
    (Get-Content -LiteralPath 'C:\Input\run.id' -Raw).Trim() -ne $RunId.ToString()) {
    throw 'Expected isolated Windows Sandbox session'
}

$spec = Get-Content -LiteralPath 'C:\Input\plan.json' -Raw | ConvertFrom-Json
if ($spec.run -ne $RunId.ToString()) { throw 'Sandbox input from a different run' }
$session = (Get-Process -Id $PID).SessionId
if ($spec.interactive) {
    if (!$session -or $env:USERNAME -ne 'WDAGUtilityAccount') { throw 'Expected Sandbox desktop' }
} elseif ($session -ne 0 -or [Security.Principal.WindowsIdentity]::GetCurrent().User.Value -ne 'S-1-5-18') {
    throw 'Expected Sandbox system session'
}
if ($spec.mcpOnly) { . 'C:\Input\mcp.ps1' }
$events = [Collections.Generic.List[object]]::new()
$report = [ordered]@{
    run = $RunId.ToString()
    guestVersion = [Environment]::OSVersion.VersionString
    session = $session
    privateDesktop = $spec.privateDesktop
    installationPassed = $false
    workerPassed = $false
    desktopPassed = $false
    passed = $false
    steps = $events
}
$installDir = 'C:\NanoMusic Installer QA'
$binary = Join-Path $installDir 'nanomusic.exe'
$uninstall = Join-Path $installDir 'uninstall.exe'

function Invoke-Setup([string]$Name, [string]$Path, [string]$Arguments, [int]$Expected = 0) {
    $process = Start-Process -FilePath $Path -ArgumentList $Arguments -WindowStyle Hidden -PassThru
    if (!$process.WaitForExit(150000)) { throw "$Name timed out" }
    $events.Add(@{ step=$Name; exitCode=$process.ExitCode })
    if ($process.ExitCode -ne $Expected) { throw "$Name failed with exit $($process.ExitCode), expected $Expected" }
}

function Confirm-BlockedInstall([bool]$Upgrade) {
    # A bad explicit path must never be silently replaced, even on healthy systems.
    if (!$spec.privateDesktop -or !$session -or $env:USERNAME -ne 'WDAGUtilityAccount' -or
        (Test-Path Env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER)) { throw 'Expected a private guest with no override' }
    if ($Upgrade) { $oldHash = (Get-FileHash -LiteralPath $binary).Hash }
    $env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER = "C:\absent-$RunId"
    try {
        if ($Upgrade) {
            Invoke-Setup 'blocked-upgrade' 'C:\Input\stable.exe' '/S /NS /UPDATE' 4
            Confirm-Installation 'NanoMusic' $spec.previous.version $oldHash
            foreach ($marker in $markers) {
                if ((Get-Content -LiteralPath $marker -Raw).Trim() -ne $RunId.ToString()) { throw 'Lost data on blocked upgrade' }
            }
        } else {
            Invoke-Setup 'blocked-clean' 'C:\Input\stable.exe' $argsFresh 4
            if ((Test-Path -LiteralPath $binary) -or (Test-Path -LiteralPath $uninstall) -or
                (Test-Path -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\NanoMusic')) {
                throw 'Blocked installation wrote application files or registration'
            }
        }
    } finally {
        Remove-Item Env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER
    }
}

function Confirm-Installation([string]$Product, [string]$Version, [string]$Digest) {
    $entry = Get-ItemProperty -LiteralPath "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$Product"
    if ($entry.DisplayName -ne $Product -or $entry.DisplayVersion -ne $Version -or
        $entry.InstallLocation.Trim('"') -ne $installDir -or
        $entry.UninstallString.Trim('"') -ne $uninstall -or !(Test-Path -LiteralPath $uninstall)) {
        throw "Unexpected $Product installation record"
    }
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $binary).Hash
    if ($Digest -and $Digest -ne $hash) { throw "Installed $Product executable differs from build" }
    $events.Add(@{ step='verify'; product=$Product; version=$Version; sha256=$hash })
}

function Confirm-Uninstall([string]$Product) {
    Invoke-Setup 'uninstall' $uninstall '/S'
    $key = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$Product"
    for ($retry = 0; $retry -lt 80; $retry++) {
        if (!(Test-Path -LiteralPath $key) -and !(Test-Path -LiteralPath $binary) -and
            !(Test-Path -LiteralPath $uninstall)) { return }
        Start-Sleep -Milliseconds 250
    }
    throw "Leftover files or registration for $Product"
}

# Query only the installed application window. InvokePattern is scoped to a
# specific WebView control and does not need mouse, keyboard or a debug port.
function Confirm-MainView([Diagnostics.Process]$Process, $Event) {
    $buttons = New-Object Windows.Automation.PropertyCondition(
        [Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Button)
    $scope = [Windows.Automation.TreeScope]::Descendants
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $readySince = $null
    while ($timer.Elapsed.TotalSeconds -lt 25) {
        $Process.Refresh()
        if ($Process.HasExited) { throw 'Application exited before the main view loaded' }
        if ($Process.MainWindowHandle -ne [IntPtr]::Zero) {
            $root = [Windows.Automation.AutomationElement]::FromHandle($Process.MainWindowHandle)
            $controls = @($root.FindAll($scope, $buttons))
            $names = @($controls | ForEach-Object { $_.Current.Name })
            $settings = $controls | Where-Object { $_.Current.Name -in @('Settings','设置') } | Select-Object -First 1
            if ($Process.MainWindowTitle -eq $Event.product -and $settings -and $settings.Current.IsEnabled -and
                !$settings.Current.IsOffscreen -and ($names -match '^(Home|主页)$') -and ($names -match '^(歌曲列表|Songs)$')) {
                # Wait for navigation to remain available through initial layout before the single click.
                if ($null -eq $readySince) { $readySince = $timer.ElapsedMilliseconds }
                if ($timer.ElapsedMilliseconds - $readySince -ge 1000) { break }
            } else { $readySince = $null }
        }
        Start-Sleep -Milliseconds 500
    }
    $Event.title = $Process.MainWindowTitle
    $Event.buttons = $names.Count
    if ($null -eq $readySince -or $timer.ElapsedMilliseconds - $readySince -lt 1000 -or !$settings -or
        !$settings.Current.IsEnabled -or $settings.Current.IsOffscreen -or !($names -match '^(Home|主页)$') -or !($names -match '^(歌曲列表|Songs)$')) {
        $Event.visibleNames = @($names | Select-Object -First 16)
        throw 'Navigation controls unavailable'
    }
    $Event.navigation = $true
    $settings.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
    $click = [Diagnostics.Stopwatch]::StartNew()
    while ($click.Elapsed.TotalSeconds -lt 15) {
        Start-Sleep -Milliseconds 300
        $views = $root.FindAll($scope, [Windows.Automation.Condition]::TrueCondition)
        $labels = @($views | ForEach-Object { $_.Current.Name })
        if ($labels -match '^(通用与播放|General & Playback)$') {
            $Event.settings = $true
            $Event.settingsWaitMs = $click.ElapsedMilliseconds
            if ($spec.mcpOnly -and $Event.scenario -in @('clean','upgrade')) { Confirm-InstalledMcp $root $Event }
            return
        }
    }
    $Event.visibleNames = @($labels | Select-Object -First 24)
    throw 'Settings did not open'
}

function Confirm-Startup([string]$Product, [string]$Case) {
    if ($Case -ne 'previous') {
        $expected = if ($spec.expectStale -or (!$spec.interactive -and ($report.webviewRegistry -match '\.deleting$'))) { 10 } else { 0 }
        Invoke-Setup "probe-$Case" $binary '--nanomusic-webview2-check' $expected
    }
    if ($spec.interactive) {
        Add-Type -AssemblyName UIAutomationClient
        Add-Type -AssemblyName UIAutomationTypes
    }
    $stderr = Join-Path $env:TEMP "startup-$([guid]::NewGuid()).txt"
    $process = Start-Process -FilePath $binary -WorkingDirectory $installDir -WindowStyle Hidden -PassThru -RedirectStandardError $stderr
    try {
        $null = $process.Handle
        $startupTimer = [Diagnostics.Stopwatch]::StartNew()
        $renderers = @()
        # Cold profiles may start the browser several seconds before its renderer.
        # Require both, then verify the UI independently.
        while ($startupTimer.Elapsed.TotalSeconds -lt 30) {
            if ($process.HasExited) { break }
            $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($process.Id)")
            $webview = @($children | Where-Object { $_.Name -eq 'msedgewebview2.exe' })
            foreach ($browser in $webview) {
                $renderers += @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($browser.ProcessId) AND Name='msedgewebview2.exe'" |
                    Where-Object { $_.CommandLine -like '*--type=renderer*' })
            }
            if ($renderers.Count) { break }
            $process.Refresh()
            if ($process.MainWindowTitle -eq 'Error') { break }
            Start-Sleep -Milliseconds 500
        }
        $ready = [bool]($webview -and !$process.HasExited -and $renderers.Count)
        $workers = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($process.Id) AND Name='nanomusic.exe'" |
            Where-Object { $_.CommandLine -like '*--nanomusic-audio-wasm-v1*' })
        if ($workers.Count) { throw 'Unexpected guest activation at startup' }
        $event = @{ step='process-start'; scenario=$Case; product=$Product; webView=$ready;
            rendererWaitMs=$startupTimer.ElapsedMilliseconds; renderers=$renderers.Count; workers=0; exited=$process.HasExited }
        if ($ready -and $spec.interactive) {
            try {
                $event.runtime = (Get-Item -LiteralPath @($webview)[0].ExecutablePath).VersionInfo.ProductVersion
                Confirm-MainView $process $event
                if ($event.title -ne $Product -or $process.HasExited) { throw 'Unexpected main window or early exit' }
                if ($spec.runtimeReference -and $event.runtime -ne $spec.runtimeReference.version) {
                    throw 'Wrong runtime in the application process'
                }
                if (Get-CimInstance Win32_Process -Filter "ParentProcessId=$($process.Id) AND Name='nanomusic.exe'" |
                    Where-Object { $_.CommandLine -like '*--nanomusic-audio-wasm-v1*' }) { throw 'Worker appeared while navigating' }
            } catch {
                $event.uiError = $_.Exception.Message
                $event.line = $_.InvocationInfo.ScriptLineNumber
                $report.defaultWebView = $false
            }
        }
        if (!$ready) {
            $event.children = @($children | ForEach-Object { $_.Name })
            if ($process.HasExited) { $event.exitCode = $process.ExitCode }
            else {
                $event.title = $process.MainWindowTitle
                if ($spec.interactive -and $process.MainWindowHandle -ne [IntPtr]::Zero -and $event.title -eq 'Error') {
                    $root = [Windows.Automation.AutomationElement]::FromHandle($process.MainWindowHandle)
                    $event.message = @($root.FindAll([Windows.Automation.TreeScope]::Descendants,
                        [Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name })
                }
                $event.modules = @($process.Modules | Where-Object { $_.ModuleName -match 'WebView|edge' } | ForEach-Object { $_.ModuleName })
            }
            $event.error = @(Get-Content -LiteralPath $stderr -Tail 6)
            if ($Case -eq 'previous' -and $spec.expectStale -and $event.message -match 'Could not find the WebView2 Runtime') {
                $event.expectedBaselineFailure = $true
            } else {
                $report.defaultWebView = $false
            }
        }
        $events.Add($event)
    } finally {
        # Only the new process in this disposable session. No host application is targeted.
        if (!$process.HasExited) { $process.Kill() }
        if (!$process.WaitForExit(5000)) { throw 'Unable to finish app startup check' }
    }
}

function Invoke-Contract([string]$Runner,[string]$Name,[string]$Arguments,[int]$Minimum) {
    $info = New-Object Diagnostics.ProcessStartInfo($Runner, $Arguments)
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $tests = [Diagnostics.Process]::Start($info)
    $stdout = $tests.StandardOutput.ReadToEndAsync()
    $stderr = $tests.StandardError.ReadToEndAsync()
    if (!$tests.WaitForExit(90000)) { $tests.Kill(); throw "$Name timed out" }
    $stdout.Result | Set-Content -LiteralPath "C:\Reports\$Name.log" -Encoding UTF8
    $stderr.Result | Set-Content -LiteralPath "C:\Reports\$Name.err" -Encoding UTF8
    if ($tests.ExitCode -ne 0 -or $stdout.Result -notmatch 'test result: ok\. (\d+) passed; 0 failed' -or [int]$Matches[1] -lt $Minimum) {
        throw "Installed executable failed $Name"
    }
    $events.Add(@{ step=$Name; passed=[int]$Matches[1] })
}

function Confirm-InstalledWorkers {
    $runner = 'C:\Input\contract.exe'
    if ((Get-FileHash -LiteralPath $runner -Algorithm SHA256).Hash -ne $spec.contractHash) {
        throw 'Contract test copy mismatch'
    }
    $env:NM_AUDIO_TEST_WORKER = $binary
    $owner = $null
    $log = 'C:\Reports\workers.log'
    try {
        Invoke-Contract $runner 'contract' '--test-threads=1' 7
        $owner = Start-Process -FilePath $runner -ArgumentList '--exact installed::worker_owner --ignored --nocapture' -PassThru -WindowStyle Hidden -RedirectStandardOutput $log -RedirectStandardError 'C:\Reports\workers.err'
        for ($retry = 0; $retry -lt 100; $retry++) {
            if ($owner.HasExited) { throw 'Worker fixture exited' }
            if (Select-String -LiteralPath $log -Pattern 'three-workers-ready' -Quiet) { break }
            Start-Sleep -Milliseconds 150
        }
        if ($retry -eq 100) { throw 'Fixture did not become ready' }
        $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($owner.Id) AND Name='nanomusic.exe'" |
            Where-Object { $_.ExecutablePath -eq $binary -and $_.CommandLine -like '*--nanomusic-audio-wasm-v1*' })
        if ($children.Count -ne 3) { throw 'Expected exactly three installed workers' }
        $workers = foreach ($child in $children) {
            $worker = Get-Process -Id $child.ProcessId
            $null = $worker.Handle
            if ($worker.HasExited) { throw 'Worker exited early' }
            $worker
        }
        # No normal shutdown. Wait on original handles, never on reused PIDs.
        $env:NM_AUDIO_TEST_WORKER_IDS = $workers.Id -join ','
        Invoke-Contract $runner 'policies' '--exact installed::worker_policies --ignored' 1
        if ($owner.HasExited -or ($workers | Where-Object { $_.HasExited })) { throw 'Premature exit' }
        $owner.Kill()
        if (!$owner.WaitForExit(3000)) { throw 'Unable to terminate test fixture' }
        foreach ($worker in $workers) {
            if (!$worker.WaitForExit(3000)) { throw 'Orphaned audio worker' }
        }
        $events.Add(@{ step='owner-exit'; workers=$workers.Count; remaining=0 })
        $report.workerPassed = $true
    } finally {
        if ($owner -and !$owner.HasExited) { $owner.Kill() }
        Remove-Item Env:NM_AUDIO_TEST_WORKER,Env:NM_AUDIO_TEST_WORKER_IDS -ErrorAction SilentlyContinue
    }
}

try {
    $report.webviewVersions = @(Get-ChildItem -LiteralPath 'C:\Program Files (x86)\Microsoft\EdgeWebView\Application' -Directory -ErrorAction SilentlyContinue | ForEach-Object {
        if (Test-Path -LiteralPath (Join-Path $_.FullName 'msedgewebview2.exe')) { $_.Name }
    })
    $report.webviewRegistry = @(Get-ItemProperty 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\*' -ErrorAction SilentlyContinue |
        Where-Object { $_.name -match 'WebView' } | ForEach-Object { $_.pv })
    if ($spec.expectStale -and (!($report.webviewRegistry -match '\.deleting$') -or $spec.runtimeReference)) {
        throw 'Expected an unmodified stale WebView2 registration'
    }
    if ($spec.runtimeReference) {
        # A disposable Sandbox image can retain a stale ".deleting" registration
        # for a different build. Never write the host or install an override.
        $ref = $spec.runtimeReference
        if (!$spec.privateDesktop -or !$spec.interactive -or !$session -or $env:USERNAME -ne 'WDAGUtilityAccount' -or
            $ref.version -notmatch '^\d+\.\d+\.\d+\.\d+$' -or $report.webviewVersions -notcontains $ref.version) {
            throw 'Expected a matching runtime inside the private desktop VM'
        }
        $key = 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
        $stateKey = $key.Replace('\Clients\', '\ClientState\')
        $oldRegistration = Get-ItemProperty -LiteralPath $key
        $oldState = Get-ItemProperty -LiteralPath $stateKey
        $old = $oldRegistration.pv
        $location = 'C:\Program Files (x86)\Microsoft\EdgeWebView\Application'
        $versionDir = Join-Path $location $ref.version
        foreach ($name in @('msedgewebview2.exe','EBWebView\x64\EmbeddedBrowserWebView.dll')) {
            $path = Join-Path $versionDir $name
            if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $ref.files.$name) {
                throw "Unexpected sandbox runtime image $name"
            }
        }
        if ($old -match '^\d+\.\d+\.\d+\.\d+\.deleting$' -and $oldState.pv -eq $old -and
            $oldRegistration.location -eq $location -and $oldState.EBWebView -eq (Join-Path $location $old) -and
            !(Test-Path -LiteralPath $oldState.EBWebView)) {
            Set-ItemProperty -LiteralPath $key -Name 'pv' -Value $ref.version -Type String
            Set-ItemProperty -LiteralPath $stateKey -Name 'pv' -Value $ref.version -Type String
            Set-ItemProperty -LiteralPath $stateKey -Name 'EBWebView' -Value $versionDir -Type String
        }
        $new = (Get-ItemProperty -LiteralPath $key).pv
        $state = Get-ItemProperty -LiteralPath $stateKey
        if ($new -ne $ref.version -or $state.pv -ne $new -or $state.EBWebView -ne $versionDir) {
            throw 'Unexpected sandbox WebView2 registration'
        }
        $events.Add(@{ step='sandbox-webview'; before=$old; after=$new; verifiedFiles=2;
            priorLocation=$oldState.EBWebView; location=$state.EBWebView })
    }
    $report.usesDefaultDiscovery = !($env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER -or
        $env:WEBVIEW2_USER_DATA_FOLDER -or $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS)
    if ($spec.interactive -and !$report.usesDefaultDiscovery) { throw 'Expected default WebView2 discovery and profile' }
    $report.defaultWebView=$true
    if (Test-Path -LiteralPath $installDir) { throw 'Sandbox was not clean' }
    $profiles = foreach ($base in @($env:APPDATA,$env:LOCALAPPDATA)) {
        foreach ($id in @('com.nanomusic.player','com.nanomusic.audioqa.extensions')) {
            $path = Join-Path $base $id
            if (Test-Path -LiteralPath $path) { throw 'Pre-existing application profile in disposable VM' }
            $path
        }
    }
    foreach ($package in @($spec.stable,$spec.previous,$spec.lab)) {
        if ($spec.mcpOnly -and !$package) { continue }
        $file = Join-Path 'C:\Input' $package.file
        if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $package.sha256) {
            throw 'Installer copy mismatch'
        }
    }
    $argsFresh = "/S /NS /D=$installDir"
    if ($spec.privateDesktop) { Confirm-BlockedInstall $false }
    Invoke-Setup 'clean-install' 'C:\Input\stable.exe' $argsFresh
    foreach ($path in $profiles) {
        if (Test-Path -LiteralPath $path) { throw 'Installer initialized the application profile' }
    }
    Confirm-Installation 'NanoMusic' $spec.stable.version $spec.stable.payload
    Confirm-Startup 'NanoMusic' 'clean'
    Confirm-Uninstall 'NanoMusic'
    if ($spec.interactive) {
        # Keep the new-install data separate from the old-version profile.
        foreach ($path in $profiles) {
            if (Test-Path -LiteralPath $path) {
                $dir = Get-Item -LiteralPath $path
                if (!$dir.FullName.StartsWith("$env:USERPROFILE\", [StringComparison]::OrdinalIgnoreCase) -or
                    $dir.Name -ne 'com.nanomusic.player' -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                    throw 'Unexpected profile in test VM'
                }
                Rename-Item -LiteralPath $dir.FullName -NewName "clean-$RunId"
            }
        }
    }
    Invoke-Setup 'previous-install' 'C:\Input\previous.exe' $argsFresh
    Confirm-Installation 'NanoMusic' $spec.previous.version ''
    if ($spec.interactive) { Confirm-Startup 'NanoMusic' 'previous' }
    # Preserve independent markers under both application data roots.
    $markers = foreach ($base in @($env:APPDATA, $env:LOCALAPPDATA)) {
        $data = Join-Path $base 'com.nanomusic.player'
        New-Item -ItemType Directory -Path $data -Force | Out-Null
        $marker = Join-Path $data 'acceptance.txt'
        Set-Content -LiteralPath $marker -Value $RunId.ToString()
        $marker
    }
    if ($spec.privateDesktop) {
        Confirm-BlockedInstall $true
        $report.invalidPathBlocked = $true
    }
    Invoke-Setup 'upgrade' 'C:\Input\stable.exe' '/S /NS /UPDATE'
    Confirm-Installation 'NanoMusic' $spec.stable.version $spec.stable.payload
    foreach ($marker in $markers) {
        if ((Get-Content -LiteralPath $marker -Raw).Trim() -ne $RunId.ToString()) { throw 'Lost application data' }
    }
    $events.Add(@{ step='data-preserved'; roots=$markers.Count })
    Confirm-Startup 'NanoMusic' 'upgrade'
    foreach ($marker in $markers) {
        if ((Get-Content -LiteralPath $marker -Raw).Trim() -ne $RunId.ToString()) { throw 'Lost data on first launch' }
    }
    $events.Add(@{ step='data-after-start'; roots=$markers.Count })
    Confirm-Uninstall 'NanoMusic'
    if ($spec.mcpOnly) {
        if (@($events | Where-Object { $_.step -eq 'process-start' -and $_.mcp }).Count -ne 2) {
            throw 'MCP missing during clean startup or upgrade'
        }
        Invoke-Setup 'rollback-install' 'C:\Input\previous.exe' $argsFresh
        Confirm-Installation 'NanoMusic' $spec.previous.version ''
        foreach ($marker in $markers) {
            if ((Get-Content -LiteralPath $marker -Raw).Trim() -ne $RunId.ToString()) { throw 'Lost data on rollback' }
        }
        if (!$spec.expectStale) {
            Confirm-Startup 'NanoMusic' 'previous'
            $events[$events.Count-1].scenario = 'rollback'
        }
        Confirm-Uninstall 'NanoMusic'
        $report.mcpPassed = $true
    } else {
        Invoke-Setup 'lab-install' 'C:\Input\lab.exe' $argsFresh
        Confirm-Installation 'NanoMusic Audio QA' $spec.lab.version $spec.lab.payload
        Confirm-Startup 'NanoMusic Audio QA' 'lab'
        try { Confirm-InstalledWorkers } finally { Confirm-Uninstall 'NanoMusic Audio QA' }
    }
    if ($spec.expectStale) {
        $report.registryAfter = (Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}').pv
        if ($report.webviewRegistry -notcontains $report.registryAfter) { throw 'Runtime registration changed' }
    }
    $report.installationPassed = $true
    $report.desktopPassed = $spec.interactive -and $report.defaultWebView
    $report.passed = $report.desktopPassed -and $report.installationPassed -and ($report.workerPassed -or $report.mcpPassed)
} catch {
    $report.error = $_.Exception.Message
    $report.line = $_.InvocationInfo.ScriptLineNumber
} finally {
    $report | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath 'C:\Reports\result.json' -Encoding UTF8
    Set-Content -LiteralPath 'C:\Reports\finished' -Value $RunId.ToString()
}
if (!$report.installationPassed -or !($report.workerPassed -or $report.mcpPassed) -or ($spec.interactive -and !$report.desktopPassed)) { exit 1 }
