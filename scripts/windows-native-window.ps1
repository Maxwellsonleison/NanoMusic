param(
  [ValidateSet('inspect', 'resize', 'show', 'choose-folder', 'drag')][string]$Action = 'inspect',
  [int]$Width = 1280,
  [int]$Height = 820,
  [string]$Directory,
  [string]$DialogTitle = 'Choose Music Folder',
  [string]$WindowTitle = 'NanoMusic',
  [int]$ExpectedPid = 0
)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class NanoWindow {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string title);
  // PowerShell coerces $null to an empty string for string parameters.
  public static IntPtr NamedWindow(string title) { return FindWindow(null, title); }
  public static IntPtr TrayWindow() { return FindWindow("tray_icon_app", null); }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out RECT rect);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
  public static uint WindowProcessId(IntPtr window) {
    uint processId;
    GetWindowThreadProcessId(window, out processId);
    return processId;
  }
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr window);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr window, int command);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr window, int id);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
}
'@
if ($Action -eq 'choose-folder') {
  $dialog = [IntPtr]::Zero
  for ($attempt = 0; $attempt -lt 40; $attempt++) {
    $dialog = [NanoWindow]::NamedWindow($DialogTitle)
    if ($dialog -ne [IntPtr]::Zero -and ($ExpectedPid -eq 0 -or [NanoWindow]::WindowProcessId($dialog) -eq $ExpectedPid)) { break }
    $dialog = [IntPtr]::Zero
    Start-Sleep -Milliseconds 250
  }
  if ($dialog -eq [IntPtr]::Zero) { throw 'Native music folder dialog was not found' }
  [void][NanoWindow]::SetForegroundWindow($dialog)
  Add-Type -AssemblyName System.Windows.Forms
  [System.Windows.Forms.Clipboard]::SetText($Directory)
  $shell = New-Object -ComObject WScript.Shell
  $shell.SendKeys('^l')
  Start-Sleep -Milliseconds 150
  $shell.SendKeys('^v')
  $shell.SendKeys('{ENTER}')
  Start-Sleep -Milliseconds 500
  $confirm = [NanoWindow]::GetDlgItem($dialog, 1)
  if ($confirm -eq [IntPtr]::Zero) { throw 'Native Select Folder button was not found' }
  [void][NanoWindow]::SendMessage($confirm, 245, [IntPtr]::Zero, [IntPtr]::Zero)
}
$window = [NanoWindow]::NamedWindow($WindowTitle)
if ($window -eq [IntPtr]::Zero) { throw 'NanoMusic native window was not found' }
if ($ExpectedPid -ne 0 -and [NanoWindow]::WindowProcessId($window) -ne $ExpectedPid) { throw 'Native window belongs to a different process' }
if ($Action -eq 'drag') {
  $start = New-Object NanoWindow+RECT
  [void][NanoWindow]::GetWindowRect($window, [ref]$start)
  [void][NanoWindow]::SetForegroundWindow($window)
  [void][NanoWindow]::SetCursorPos($start.Left + 450, $start.Top + 15)
  [NanoWindow]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
  try {
    Start-Sleep -Milliseconds 300
    for ($step = 1; $step -le 20; $step++) {
      [void][NanoWindow]::SetCursorPos($start.Left + 450 + $step * 2, $start.Top + 15 + $step * 2)
      Start-Sleep -Milliseconds 20
    }
  } finally { [NanoWindow]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero) }
}
if ($Action -eq 'resize') {
  # SWP_ASYNCWINDOWPOS keeps a cross-process resize out of synchronous input queues.
  if (-not [NanoWindow]::SetWindowPos($window, [IntPtr]::Zero, 0, 0, $Width, $Height, 16390)) { throw 'Native resize failed' }
}
if ($Action -eq 'show') {
  # tray-icon 0.24.1: the native WM_USER_TRAYICON / WM_LBUTTONUP callback.
  # Use the application's restore path so Tao's VISIBLE flag is updated too.
  $tray = [NanoWindow]::TrayWindow()
  if ($tray -eq [IntPtr]::Zero) { throw 'Native NanoMusic tray callback window was not found' }
  if (-not [NanoWindow]::PostMessage($tray, 6002, [IntPtr]::Zero, [IntPtr]::new(514))) { throw 'Native tray restore notification failed' }
}
Start-Sleep -Milliseconds 150
$rect = New-Object NanoWindow+RECT
if (-not [NanoWindow]::GetWindowRect($window, [ref]$rect)) { throw 'Native window bounds unavailable' }
@{ x = $rect.Left; y = $rect.Top; width = $rect.Right - $rect.Left; height = $rect.Bottom - $rect.Top; visible = [NanoWindow]::IsWindowVisible($window); maximized = [NanoWindow]::IsZoomed($window) } | ConvertTo-Json -Compress
