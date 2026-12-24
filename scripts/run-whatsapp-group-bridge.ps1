$ErrorActionPreference = 'Continue'

$root = 'C:\SiparisAsistani'
$logDir = Join-Path $root 'apps\whatsapp-group-bridge'
$watchdogLog = Join-Path $logDir 'bridge.watchdog.log'

$createdNew = $false
$mutex = [System.Threading.Mutex]::new($true, 'Local\SiparisAsistaniWhatsAppGroupBridgeWatchdog', [ref]$createdNew)
if (-not $createdNew) {
  exit 0
}

function Write-Watchdog([string]$message) {
  $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $message
  Add-Content -LiteralPath $watchdogLog -Value $line -Encoding UTF8
}

function Stop-ProcessTree([int]$processId) {
  try {
    & taskkill.exe /PID $processId /T /F 2>$null | Out-Null
  } catch { }
}

Write-Watchdog 'watchdog started'

while ($true) {
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $outLog = Join-Path $logDir "bridge.$stamp.log"
  $errLog = Join-Path $logDir "bridge.$stamp.err.log"
  $proc = $null

  try {
    $proc = Start-Process -FilePath 'cmd.exe' `
      -ArgumentList '/c', 'npm --workspace @siparis/whatsapp-group-bridge run start' `
      -WorkingDirectory $root `
      -RedirectStandardOutput $outLog `
      -RedirectStandardError $errLog `
      -WindowStyle Hidden `
      -PassThru
    Write-Watchdog "bridge started pid=$($proc.Id) log=$outLog"
    $proc.WaitForExit()
  } catch {
    Write-Watchdog "bridge start failed: $($_.Exception.Message); retrying in 5s"
  }

  try {
    if ($proc -and -not $proc.HasExited) { Stop-ProcessTree $proc.Id }
  } catch { }
  Start-Sleep -Seconds 5
}
