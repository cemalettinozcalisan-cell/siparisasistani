$ErrorActionPreference = 'Continue'

$root = 'C:\SiparisAsistani'
$logDir = Join-Path $root 'apps\livekit-agent-pipeline'
$watchdogLog = Join-Path $logDir 'pipeline.watchdog.log'

$createdNew = $false
$mutex = [System.Threading.Mutex]::new($true, 'Local\SiparisAsistaniLiveKitPipelineWatchdog', [ref]$createdNew)
if (-not $createdNew) {
  exit 0
}

function Write-Watchdog([string]$message) {
  $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $message
  Add-Content -LiteralPath $watchdogLog -Value $line -Encoding UTF8
}

function Get-LatestLogTime([string]$path, [string]$pattern) {
  if (-not (Test-Path -LiteralPath $path)) { return $null }
  try {
    $hits = Select-String -LiteralPath $path -Pattern $pattern -ErrorAction SilentlyContinue
    if (-not $hits) { return $null }
    $line = $hits[-1].Line
    $m = [regex]::Match($line, '"time":(\d+)')
    if ($m.Success) {
      return [DateTimeOffset]::FromUnixTimeMilliseconds([int64]$m.Groups[1].Value)
    }
  } catch { }
  return $null
}

function Stop-ProcessTree([int]$processId) {
  try {
    & taskkill.exe /PID $processId /T /F 2>$null | Out-Null
  } catch { }
}

Write-Watchdog 'watchdog started (health-aware)'

while ($true) {
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $outLog = Join-Path $logDir "pipeline.watchdog.$stamp.log"
  $errLog = Join-Path $logDir "pipeline.watchdog.$stamp.err.log"
  $proc = $null

  try {
    $proc = Start-Process -FilePath 'cmd.exe' `
      -ArgumentList '/c', 'pnpm --filter @siparis/livekit-agent-pipeline start' `
      -WorkingDirectory $root `
      -RedirectStandardOutput $outLog `
      -RedirectStandardError $errLog `
      -WindowStyle Hidden `
      -PassThru
    $startedAt = Get-Date
    $unhealthySince = $null
    $lastDisconnect = $null
    Write-Watchdog "pipeline started pid=$($proc.Id) log=$outLog"

    while (-not $proc.HasExited) {
      Start-Sleep -Seconds 5
      try { $proc.Refresh() } catch { break }
      if ($proc.HasExited) { break }

      $now = Get-Date
      $lastRegistered = Get-LatestLogTime $outLog '"msg":"registered worker"'
      $disconnected = Get-LatestLogTime $outLog 'worker connection closed unexpectedly|failed to connect to LiveKit server'

      if ($disconnected -and (-not $lastRegistered -or $disconnected -gt $lastRegistered)) {
        if (-not $unhealthySince) { $unhealthySince = $now }
      } else {
        $unhealthySince = $null
      }

      $unregisteredTooLong = $unhealthySince -and (($now - $unhealthySince).TotalSeconds -ge 30)
      $neverRegistered = (-not $lastRegistered) -and (($now - $startedAt).TotalSeconds -ge 90)

      if ($unregisteredTooLong -or $neverRegistered) {
        $reason = if ($unregisteredTooLong) { 'LiveKit baglantisi 30 sn icinde yenilenmedi' } else { 'worker 90 sn icinde LiveKit e kaydolamadi' }
        Write-Watchdog "pipeline unhealthy pid=$($proc.Id): $reason; restarting"
        Stop-ProcessTree $proc.Id
        break
      }
    }
  } catch {
    Write-Watchdog "pipeline start failed: $($_.Exception.Message); retrying in 5s"
  }

  try {
    if ($proc -and -not $proc.HasExited) { Stop-ProcessTree $proc.Id }
    if ($proc) {
      $proc.WaitForExit(10000) | Out-Null
      Write-Watchdog "pipeline exited pid=$($proc.Id) code=$($proc.ExitCode); restarting in 5s"
    }
  } catch { }

  Start-Sleep -Seconds 5
}
