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

Write-Watchdog 'watchdog started'

while ($true) {
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $outLog = Join-Path $logDir "pipeline.watchdog.$stamp.log"
  $errLog = Join-Path $logDir "pipeline.watchdog.$stamp.err.log"

  try {
    $proc = Start-Process -FilePath 'cmd.exe' `
      -ArgumentList '/c', 'pnpm --filter @siparis/livekit-agent-pipeline start' `
      -WorkingDirectory $root `
      -RedirectStandardOutput $outLog `
      -RedirectStandardError $errLog `
      -WindowStyle Hidden `
      -PassThru
    Write-Watchdog "pipeline started pid=$($proc.Id) log=$outLog"
    $proc.WaitForExit()
    Write-Watchdog "pipeline exited pid=$($proc.Id) code=$($proc.ExitCode); restarting in 5s"
  } catch {
    Write-Watchdog "pipeline start failed: $($_.Exception.Message); retrying in 5s"
  }

  Start-Sleep -Seconds 5
}
