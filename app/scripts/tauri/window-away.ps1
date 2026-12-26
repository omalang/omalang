# Release check helper (Windows). Waits for the main window of ONE process,
# given by its PID, and moves that window outside every display, without
# giving it the focus. It takes no picture and reads nothing but the window's
# title and place. It changes no setting.
#   -RootPid   the app's PID
#   -Out       file for the result (JSON)
#   -WaitMs    how long to wait for the window
param(
  [Parameter(Mandatory = $true)][int]$RootPid,
  [Parameter(Mandatory = $true)][string]$Out,
  [int]$WaitMs = 20000
)
$ErrorActionPreference = 'SilentlyContinue'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class PolkuOwnWindow {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
}
'@
$started = Get-Date
$result = @{ pid = $RootPid; found = $false }
while (((Get-Date) - $started).TotalMilliseconds -lt $WaitMs) {
  $process = Get-Process -Id $RootPid
  if (-not $process) { $result.ended = $true; break }
  if ($process.MainWindowHandle -ne [IntPtr]::Zero) {
    $handle = $process.MainWindowHandle
    # 0x0001 keep the size, 0x0004 keep the order, 0x0010 do not activate.
    $moved = [PolkuOwnWindow]::SetWindowPos($handle, [IntPtr]::Zero, -30000, -30000, 0, 0, 0x0001 -bor 0x0004 -bor 0x0010)
    $rect = New-Object PolkuOwnWindow+RECT
    [void][PolkuOwnWindow]::GetWindowRect($handle, [ref]$rect)
    $result.found = $true
    $result.title = $process.MainWindowTitle
    $result.moved = $moved
    $result.afterMs = [int]((Get-Date) - $started).TotalMilliseconds
    $result.left = $rect.Left; $result.top = $rect.Top
    $result.width = $rect.Right - $rect.Left; $result.height = $rect.Bottom - $rect.Top
    break
  }
  Start-Sleep -Milliseconds 40
}
($result | ConvertTo-Json -Compress) | Set-Content -Path $Out -Encoding utf8
# A window that was not found or not moved is a failure, not silence.
if (-not $result.found -or -not $result.moved) { exit 4 }
exit 0
