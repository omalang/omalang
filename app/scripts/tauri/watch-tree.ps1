# Watch helper (Windows) for the proof run and the release check. It watches
# ONE process tree until its root process ends, and writes down what it saw
# AND that it was able to look. It only reads; it changes no setting, and it
# takes no picture of any window or screen.
#
#   -Out       evidence folder
#   -PidFile   a file the caller writes the app's PID into, after this helper
#              has written its "ready" line. So the watch runs before the app.
#   -WaitMs    how long to wait for the PID file
#
# Files in -Out:
#   watch.jsonl      the receipt: one "ready" line (the look-up calls work),
#                    one "attached" line, one "sample" line per look, a
#                    "sample-error" line for a look that failed, one "ended"
#                    line. `at` is the time in ms since 1970 (UTC).
#   processes.jsonl  each process of the tree, once
#   tcp.jsonl        each TCP connection of the tree to another machine, once
#
# Exit code: 0 only when it was ready, attached, every look worked and the
# "ended" line was written. A failed look is never silence: it is a
# "sample-error" line and a non-zero exit. watch-result.mjs reads all of this
# and treats anything missing as "not observed", never as "nothing happened".
param(
  [Parameter(Mandatory = $true)][string]$Out,
  [Parameter(Mandatory = $true)][string]$PidFile,
  [int]$WaitMs = 30000,
  [int]$PauseMs = 300
)
$ErrorActionPreference = 'Stop'
$receipt = Join-Path $Out 'watch.jsonl'

function Now-Ms { return [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
function Write-Line([string]$file, [hashtable]$line) {
  ($line | ConvertTo-Json -Compress) | Add-Content -Path $file -Encoding utf8
}
function Is-Local([string]$address) {
  return ($address -eq '127.0.0.1' -or $address -eq '::1' -or $address -eq '0.0.0.0' -or $address -eq '::' -or $address -eq '')
}
# Every process whose chain of parents leads to $root. Throws when the
# process list cannot be read.
function Get-Tree([int]$root) {
  $all = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name -ErrorAction Stop)
  if ($all.Count -eq 0) { throw 'the process list came back empty' }
  $ids = New-Object System.Collections.Generic.HashSet[int]
  [void]$ids.Add($root)
  $grew = $true
  while ($grew) {
    $grew = $false
    foreach ($p in $all) {
      if ($ids.Contains([int]$p.ParentProcessId) -and -not $ids.Contains([int]$p.ProcessId)) { [void]$ids.Add([int]$p.ProcessId); $grew = $true }
    }
  }
  return @($all | Where-Object { $ids.Contains([int]$_.ProcessId) })
}
# Every TCP row of the machine. Throws when the list cannot be read.
function Get-Rows {
  $rows = @(Get-NetTCPConnection -ErrorAction Stop)
  if ($rows.Count -eq 0) { throw 'the TCP connection list came back empty' }
  return $rows
}

try {
  # 1. Can this account look at all? The machine's own rows are the control:
  #    rows exist, and rows to other machines are visible with their owner.
  $rows = Get-Rows
  $machineRemote = @($rows | Where-Object { -not (Is-Local "$($_.RemoteAddress)") -and [int]$_.OwningProcess -gt 0 }).Count
  [void](Get-Tree $PID)
  Write-Line $receipt @{ kind = 'ready'; at = (Now-Ms); machineRows = $rows.Count; machineRemote = $machineRemote; watcherPid = $PID }

  # 2. Wait for the app's PID.
  $waitFrom = Now-Ms
  while (-not (Test-Path -LiteralPath $PidFile)) {
    if (((Now-Ms) - $waitFrom) -gt $WaitMs) { throw "no PID file after $WaitMs ms" }
    Start-Sleep -Milliseconds 20
  }
  $rootPid = [int]((Get-Content -LiteralPath $PidFile -Raw).Trim())
  if ($rootPid -le 0) { throw 'the PID file holds no PID' }
  $attachedAt = Now-Ms
  Write-Line $receipt @{ kind = 'attached'; at = $attachedAt; pid = $rootPid }
} catch {
  Write-Line $receipt @{ kind = 'failed'; at = (Now-Ms); stage = 'start'; message = "$($_.Exception.Message)" }
  exit 2
}

# 3. Look until the app ends.
$seenTcp = @{}
$seenProcess = @{}
$samples = 0
$failed = 0
while ($true) {
  $at = Now-Ms
  $alive = $null -ne (Get-Process -Id $rootPid -ErrorAction SilentlyContinue)
  try {
    $tree = Get-Tree $rootPid
    $ids = New-Object System.Collections.Generic.HashSet[int]
    foreach ($p in $tree) {
      [void]$ids.Add([int]$p.ProcessId)
      $key = "$($p.ProcessId)"
      if (-not $seenProcess.ContainsKey($key)) {
        $seenProcess[$key] = $true
        Write-Line (Join-Path $Out 'processes.jsonl') @{ t = [int]($at - $attachedAt); at = $at; pid = [int]$p.ProcessId; parent = [int]$p.ParentProcessId; name = "$($p.Name)" }
      }
    }
    $rows = Get-Rows
    $owned = 0
    $remoteNow = 0
    foreach ($c in $rows) {
      if (-not $ids.Contains([int]$c.OwningProcess)) { continue }
      $owned += 1
      $remote = "$($c.RemoteAddress)"
      if (Is-Local $remote) { continue }
      $remoteNow += 1
      $key = "$($c.OwningProcess)|$remote|$($c.RemotePort)"
      if (-not $seenTcp.ContainsKey($key)) {
        $seenTcp[$key] = $true
        Write-Line (Join-Path $Out 'tcp.jsonl') @{ t = [int]($at - $attachedAt); at = $at; pid = [int]$c.OwningProcess; remote = $remote; port = [int]$c.RemotePort; state = "$($c.State)" }
      }
    }
    $machineRemote = @($rows | Where-Object { -not (Is-Local "$($_.RemoteAddress)") -and [int]$_.OwningProcess -gt 0 }).Count
    $samples += 1
    Write-Line $receipt @{ kind = 'sample'; at = $at; tookMs = [int]((Now-Ms) - $at); tree = $tree.Count; rows = $rows.Count; owned = $owned; remote = $remoteNow; machineRemote = $machineRemote; alive = $alive }
  } catch {
    $failed += 1
    Write-Line $receipt @{ kind = 'sample-error'; at = $at; message = "$($_.Exception.Message)" }
  }
  if (-not $alive) { break }
  Start-Sleep -Milliseconds $PauseMs
}
Write-Line $receipt @{ kind = 'ended'; at = (Now-Ms); samples = $samples; failedSamples = $failed; processes = $seenProcess.Count; remoteTcp = $seenTcp.Count }
if ($failed -gt 0) { exit 3 }
exit 0
