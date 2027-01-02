# Dot-sourced by the guarded, offline installer guest. No global UI input or external MCP config.
function Confirm-InstalledMcp($Root, $Event) {
    function Invoke-Control([string]$Label, [switch]$Toggle, [switch]$Remove) {
        $type = if ($Toggle) { [Windows.Automation.ControlType]::CheckBox } else { [Windows.Automation.ControlType]::Button }
        $condition = New-Object Windows.Automation.PropertyCondition(
            [Windows.Automation.AutomationElement]::ControlTypeProperty, $type)
        $limit = [Diagnostics.Stopwatch]::StartNew()
        while ($limit.Elapsed.TotalSeconds -lt 10) {
            $items = $Root.FindAll([Windows.Automation.TreeScope]::Descendants,$condition)
            $control = $items | Where-Object { $_.Current.IsEnabled -and $_.Current.Name -match $Label } | Select-Object -First 1
            if ($control) {
                if ($Toggle) {
                    $pattern = $control.GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern)
                    $expected = if ($Remove) { [Windows.Automation.ToggleState]::On } else { [Windows.Automation.ToggleState]::Off }
                    if ($pattern.Current.ToggleState -ne $expected) { throw 'Unexpected permission state' }
                    $pattern.Toggle()
                } else {
                    $control.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
                }
                Start-Sleep -Milliseconds 200
                return
            }
            Start-Sleep -Milliseconds 250
        }
        throw "MCP control unavailable $Label"
    }
    function Invoke-Rpc([int]$RequestId,[string]$Method,$Body) {
        $msg = @{jsonrpc='2.0';method=$Method;params=$Body}
        if ($RequestId) { $msg.id = $RequestId }
        $frame = [Text.Encoding]::UTF8.GetBytes(($msg | ConvertTo-Json -Depth 8 -Compress) + [char]10)
        $adapter.StandardInput.BaseStream.Write($frame,0,$frame.Length)
        $adapter.StandardInput.BaseStream.Flush()
        if (!$RequestId) { return }
        for ($i=0; $i -lt 6; $i++) {
            $read = $adapter.StandardOutput.ReadLineAsync()
            if (!$read.Wait(6000) -or !$read.Result) { throw "MCP no reply $Method" }
            $reply = $read.Result | ConvertFrom-Json
            if ($reply.method -eq 'notifications/tools/list_changed') { continue }
            if ($reply.id -ne $RequestId -or $reply.error) { throw "Unexpected MCP reply $Method id $($reply.id) error $($reply.error.code)" }
            return $reply.result
        }
        throw 'Too many notifications'
    }
    $psi = New-Object Diagnostics.ProcessStartInfo
    $psi.FileName = $binary
    $psi.Arguments = '--nanomusic-mcp'
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
    # Windows PowerShell creates the input StreamWriter with Console.InputEncoding.
    # Flush-on-start can otherwise prefix the first JSON frame with a BOM.
    $originalEncoding = [Console]::InputEncoding
    try {
        [Console]::InputEncoding = New-Object Text.UTF8Encoding($false)
        $adapter = [Diagnostics.Process]::Start($psi)
    } finally {
        [Console]::InputEncoding = $originalEncoding
    }
    $Event.adapterPreambleSize = $adapter.StandardInput.Encoding.GetPreamble().Length
    try {
        $hello = Invoke-Rpc 1 initialize @{protocolVersion='2025-11-25';clientInfo=@{name='P5';version='1'};capabilities=@{}}
        if ($hello.protocolVersion -ne '2025-11-25') { throw 'MCP version mismatch' }
        Invoke-Rpc 0 'notifications/initialized' @{}
        $status = @{ name='get_connection_status';arguments=@{} }
        $offline = (Invoke-Rpc 2 'tools/call' $status).structuredContent
        if ($offline.data.connected -ne $false -or $offline.data.limits.maxConnections -ne 4) { throw 'Expected MCP off' }
        Invoke-Control '^(开启 MCP|Enable MCP)$'
        Invoke-Control '^(允许配对|Allow pairing)'
        $pending = (Invoke-Rpc 3 'tools/call' $status).structuredContent
        if (!$pending.data.connected -or $pending.data.authorized) { throw 'Expected unapproved client' }
        Invoke-Control '^(播放状态|playback\.read)$' -Toggle
        Invoke-Control '^(控制播放|playback\.control)$' -Toggle
        Invoke-Control '^(授权连接|Authorize)$'
        $catalog = (Invoke-Rpc 4 'tools/list' @{}).tools
        if ($catalog.Count -ne 11 -or $catalog.name -contains 'list_plugins') { throw 'Scope mismatch' }
        $muted = Invoke-Rpc 5 'tools/call' @{ name='set_muted';arguments=@{ muted=$true;operationKey=[guid]::NewGuid().ToString("N") } }
        $playback = Invoke-Rpc 6 'tools/call' @{name='get_playback_state';arguments=@{}}
        if ($muted.isError -or !$playback.structuredContent.data.muted) { throw 'Player did not accept mute' }
        Invoke-Control '^(控制播放|playback\.control)$' -Toggle -Remove
        Invoke-Control '^(缩小权限|Reduce access)$'
        $reduced = (Invoke-Rpc 7 'tools/list' @{}).tools
        if ($reduced.Count -ne 3 -or $reduced.name -contains 'set_muted') { throw 'Reduction failed' }
        $denied = Invoke-Rpc 8 'tools/call' @{ name='set_muted';arguments=@{ muted=$false;operationKey=[guid]::NewGuid().ToString("N") } }
        if ($denied.structuredContent.error.code -ne 'PERMISSION_DENIED') { throw 'Cached write accepted' }
        $check = Invoke-Rpc 9 'tools/call' @{name='get_playback_state';arguments=@{}}
        if (!$check.structuredContent.data.muted) { throw 'Read scope lost or playback changed' }
        $Event.reduced = $true
        Invoke-Control '^(关闭并断开全部|Turn off and disconnect)$'
        $tools = (Invoke-Rpc 10 'tools/list' @{}).tools
        if ($tools.Count -ne 1 -or $tools[0].name -ne 'get_connection_status') { throw 'Revocation failed' }
        $adapter.StandardInput.Close()
        if (!$adapter.WaitForExit(5000) -or $adapter.ExitCode -ne 0) { throw 'Adapter did not exit on EOF' }
        $Event.mcp = $true
    } finally {
        if (!$adapter.HasExited) { $adapter.Kill() }
        $adapter.Dispose()
    }
}
