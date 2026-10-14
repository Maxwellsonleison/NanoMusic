param(
  [ValidateSet('inspect', 'resize', 'show')][string]$Action = 'inspect',
  [int]$Width = 1280,
  [int]$Height = 820
)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class NanoWindow {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string title);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out RECT rect);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr window);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr window, int command);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
}
'@
$window = [NanoWindow]::FindWindow($null, 'NanoMusic')
if ($window -eq [IntPtr]::Zero) { throw 'NanoMusic native window was not found' }
if ($Action -eq 'resize') {
  if (-not [NanoWindow]::SetWindowPos($window, [IntPtr]::Zero, 0, 0, $Width, $Height, 6)) { throw 'Native resize failed' }
}
if ($Action -eq 'show') {
  [void][NanoWindow]::ShowWindowAsync($window, 9)
  [void][NanoWindow]::ShowWindowAsync($window, 5)
  [void][NanoWindow]::SetForegroundWindow($window)
}
Start-Sleep -Milliseconds 150
$rect = New-Object NanoWindow+RECT
if (-not [NanoWindow]::GetWindowRect($window, [ref]$rect)) { throw 'Native window bounds unavailable' }
@{ x = $rect.Left; y = $rect.Top; width = $rect.Right - $rect.Left; height = $rect.Bottom - $rect.Top; visible = [NanoWindow]::IsWindowVisible($window); maximized = [NanoWindow]::IsZoomed($window) } | ConvertTo-Json -Compress
