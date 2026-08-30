param(
  [Parameter(Mandatory = $true)]
  [string]$WindowTitle,

  [Parameter(Mandatory = $true)]
  [string]$Output,

  [ValidateRange(0.25, 300)]
  [double]$DurationSeconds = 10,

  [ValidateRange(1, 120)]
  [int]$FramesPerSecond = 8,

  [ValidateRange(0.01, 1)]
  [double]$MaximumTimingDriftRatio = 0.08,

  [ValidateRange(1, 16384)]
  [int]$Width = 1280,

  [ValidateRange(1, 16384)]
  [int]$Height = 720,

  [ValidateSet("abgr", "argb", "bgra", "rgba")]
  [string]$PixelFormat = "bgra",

  [string]$SnapshotPng,

  [string]$Ffmpeg = "ffmpeg"
)

$ErrorActionPreference = "Stop"
$resolvedOutput = [System.IO.Path]::GetFullPath($Output)
$resolvedSnapshotPng = if ([string]::IsNullOrWhiteSpace($SnapshotPng)) { $null } else { [System.IO.Path]::GetFullPath($SnapshotPng) }
$parent = [System.IO.Path]::GetDirectoryName($resolvedOutput)
if (-not [System.IO.Directory]::Exists($parent)) {
  [void][System.IO.Directory]::CreateDirectory($parent)
}

Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class NanoMusicNativeWindowCapture
{
    private const uint PW_RENDERFULLCONTENT = 0x00000002;

    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    private struct Point { public int X, Y; }

    private delegate bool EnumWindowsProc(IntPtr window, IntPtr state);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr state);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr window, StringBuilder text, int maximum);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr window);

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr window, out Rect rect);

    [DllImport("user32.dll")]
    private static extern bool GetClientRect(IntPtr window, out Rect rect);

    [DllImport("user32.dll")]
    private static extern bool ClientToScreen(IntPtr window, ref Point point);

    [DllImport("user32.dll")]
    private static extern bool PrintWindow(IntPtr window, IntPtr destination, uint flags);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    private static IntPtr FindVisibleWindow(string exactTitle)
    {
        IntPtr match = IntPtr.Zero;
        EnumWindows((window, state) => {
            if (!IsWindowVisible(window)) return true;
            var text = new StringBuilder(512);
            GetWindowText(window, text, text.Capacity);
            if (String.Equals(text.ToString(), exactTitle, StringComparison.Ordinal)) {
                match = window;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return match;
    }

    public static string Capture(
        string windowTitle,
        string output,
        double durationSeconds,
        int framesPerSecond,
        double maximumTimingDriftRatio,
        int requestedWidth,
        int requestedHeight,
        string pixelFormat,
        string snapshotPng,
        string ffmpeg)
    {
        SetProcessDPIAware();
        var window = FindVisibleWindow(windowTitle);
        if (window == IntPtr.Zero) throw new InvalidOperationException("Window not found: " + windowTitle);
        Rect windowRect;
        Rect clientRect;
        if (!GetWindowRect(window, out windowRect)) throw new InvalidOperationException("GetWindowRect failed.");
        if (!GetClientRect(window, out clientRect)) throw new InvalidOperationException("GetClientRect failed.");
        var clientOrigin = new Point();
        if (!ClientToScreen(window, ref clientOrigin)) throw new InvalidOperationException("ClientToScreen failed.");

        var clientWidth = clientRect.Right - clientRect.Left;
        var clientHeight = clientRect.Bottom - clientRect.Top;
        if (clientWidth < requestedWidth || clientHeight < requestedHeight) {
            throw new InvalidOperationException(String.Format(
                "Window client area is {0}x{1}, smaller than requested {2}x{3}.",
                clientWidth, clientHeight, requestedWidth, requestedHeight));
        }
        var captureX = clientOrigin.X - windowRect.Left + Math.Max(0, (clientWidth - requestedWidth) / 2);
        var captureY = clientOrigin.Y - windowRect.Top + Math.Max(0, (clientHeight - requestedHeight) / 2);
        var windowWidth = windowRect.Right - windowRect.Left;
        var windowHeight = windowRect.Bottom - windowRect.Top;

        var startInfo = new ProcessStartInfo {
            FileName = ffmpeg,
            Arguments = String.Format(
                "-hide_banner -loglevel warning -y -f rawvideo -pixel_format {0} -video_size {1}x{2} -framerate {3} -skip_initial_bytes 3 -i pipe:0 -an -c:v libx264 -preset ultrafast -crf 15 -pix_fmt yuv420p \"{4}\"",
                pixelFormat, requestedWidth, requestedHeight, framesPerSecond, output.Replace("\"", "\\\"")),
            UseShellExecute = false,
            RedirectStandardInput = true,
            RedirectStandardError = true,
            CreateNoWindow = true,
        };
        using (var encoder = Process.Start(startInfo))
        using (var bitmap = new Bitmap(windowWidth, windowHeight, PixelFormat.Format32bppArgb))
        using (var graphics = Graphics.FromImage(bitmap))
        {
            var targetFrames = Math.Max(1, (int)Math.Round(durationSeconds * framesPerSecond));
            var frameIntervalTicks = Stopwatch.Frequency / (double)framesPerSecond;
            var rowBytes = requestedWidth * 4;
            var frameBytes = new byte[rowBytes * requestedHeight];
            var stopwatch = Stopwatch.StartNew();
            var captured = 0;
            Color firstPixel = Color.Empty;
            byte[] firstRawPixel = null;
            try {
                for (var frame = 0; frame < targetFrames; frame++) {
                    var deadline = frame * frameIntervalTicks;
                    while (stopwatch.ElapsedTicks < deadline) {
                        var remainingMs = (deadline - stopwatch.ElapsedTicks) * 1000.0 / Stopwatch.Frequency;
                        if (remainingMs > 2) Thread.Sleep(Math.Max(1, (int)remainingMs - 1));
                        else Thread.SpinWait(128);
                    }

                    var dc = graphics.GetHdc();
                    bool rendered;
                    try { rendered = PrintWindow(window, dc, PW_RENDERFULLCONTENT); }
                    finally { graphics.ReleaseHdc(dc); }
                    if (!rendered) throw new InvalidOperationException("PrintWindow returned false at frame " + frame + ".");

                    var data = bitmap.LockBits(
                        new Rectangle(captureX, captureY, requestedWidth, requestedHeight),
                        ImageLockMode.ReadOnly,
                        PixelFormat.Format32bppArgb);
                    try {
                        for (var y = 0; y < requestedHeight; y++) {
                            Marshal.Copy(IntPtr.Add(data.Scan0, y * data.Stride), frameBytes, y * rowBytes, rowBytes);
                        }
                    }
                    finally { bitmap.UnlockBits(data); }
                    if (frame == 0) {
                        firstPixel = bitmap.GetPixel(captureX, captureY);
                        firstRawPixel = new byte[] { frameBytes[0], frameBytes[1], frameBytes[2], frameBytes[3] };
                        if (!String.IsNullOrWhiteSpace(snapshotPng)) {
                            using (var snapshot = bitmap.Clone(
                                new Rectangle(captureX, captureY, requestedWidth, requestedHeight),
                                PixelFormat.Format32bppArgb)) {
                                snapshot.Save(snapshotPng, ImageFormat.Png);
                            }
                        }
                    }
                    encoder.StandardInput.BaseStream.Write(frameBytes, 0, frameBytes.Length);
                    captured++;
                }
            }
            finally {
                encoder.StandardInput.Close();
            }
            var stderr = encoder.StandardError.ReadToEnd();
            encoder.WaitForExit();
            if (encoder.ExitCode != 0) throw new InvalidOperationException("ffmpeg failed: " + stderr);
            var elapsedSeconds = stopwatch.Elapsed.TotalSeconds;
            var timingDriftRatio = Math.Abs(elapsedSeconds - durationSeconds) / durationSeconds;
            if (timingDriftRatio > maximumTimingDriftRatio) {
                throw new InvalidOperationException(String.Format(
                    "Capture timing drift {0:P1} exceeds limit {1:P1} (requested {2:F3}s, elapsed {3:F3}s). Reduce FramesPerSecond.",
                    timingDriftRatio, maximumTimingDriftRatio, durationSeconds, elapsedSeconds));
            }
            return String.Format(
                "frames={0}; requestedFps={1}; effectiveFps={2:F3}; elapsedSeconds={3:F3}; timingDrift={4:P2}; sourceClient={5}x{6}; crop={7},{8},{9},{10}; firstPixel={11},{12},{13},{14}; firstRaw={15},{16},{17},{18}",
                captured, framesPerSecond, captured / elapsedSeconds, elapsedSeconds, timingDriftRatio,
                clientWidth, clientHeight,
                captureX, captureY, requestedWidth, requestedHeight,
                firstPixel.A, firstPixel.R, firstPixel.G, firstPixel.B,
                firstRawPixel[0], firstRawPixel[1], firstRawPixel[2], firstRawPixel[3]);
        }
    }
}
'@

try {
  $result = [NanoMusicNativeWindowCapture]::Capture(
    $WindowTitle,
    $resolvedOutput,
    $DurationSeconds,
    $FramesPerSecond,
    $MaximumTimingDriftRatio,
    $Width,
    $Height,
    $PixelFormat,
    $resolvedSnapshotPng,
    $Ffmpeg
  )
  Write-Output $result
}
catch {
  if ([System.IO.File]::Exists($resolvedOutput)) {
    [System.IO.File]::Delete($resolvedOutput)
  }
  throw
}
