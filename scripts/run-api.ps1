$ErrorActionPreference = 'Continue'

$root = 'C:\SiparisAsistani'
$apiDir = Join-Path $root 'apps\api'
$watchdogLog = Join-Path $apiDir 'api.watchdog.log'

$createdNew = $false
$mutex = [System.Threading.Mutex]::new($true, 'Local\SiparisAsistaniApiWatchdog', [ref]$createdNew)
if (-not $createdNew) {
  exit 0
}

function Write-Watchdog([string]$message) {
  $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $message
  Add-Content -LiteralPath $watchdogLog -Value $line -Encoding UTF8
}

function Get-ApiHealth {
  try {
    $response = Invoke-WebRequest -Uri 'http://127.0.0.1:3001/api/health' -UseBasicParsing -TimeoutSec 4
    return ($response.StatusCode -eq 200)
  } catch {
    return $false
  }
}

function Get-ApiProcesses {
  return @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'dist[\\/]main' })
}

function Stop-ApiProcess([int]$processId) {
  try {
    & taskkill.exe /PID $processId /T /F 2>$null | Out-Null
  } catch { }
}

Write-Watchdog 'API watchdog started'

$unhealthyChecks = 0
while ($true) {
  if (Get-ApiHealth) {
    $unhealthyChecks = 0
    Start-Sleep -Seconds 5
    continue
  }

  $processes = @(Get-ApiProcesses)
  if ($processes.Count -eq 0) {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $outLog = Join-Path $apiDir "api.watchdog.$stamp.log"
    $errLog = Join-Path $apiDir "api.watchdog.$stamp.err.log"
    try {
      $proc = Start-Process -FilePath 'node' `
        -ArgumentList 'dist/main' `
        -WorkingDirectory $apiDir `
        -RedirectStandardOutput $outLog `
        -RedirectStandardError $errLog `
        -WindowStyle Hidden `
        -PassThru
      Write-Watchdog "API down; started pid=$($proc.Id) log=$outLog"
    } catch {
      Write-Watchdog "API start failed: $($_.Exception.Message)"
    }
    $unhealthyChecks = 0
    Start-Sleep -Seconds 5
    continue
  }

  $unhealthyChecks++
  Write-Watchdog "API unhealthy (check $unhealthyChecks) pid=$($processes[0].ProcessId)"
  if ($unhealthyChecks -ge 3) {
    foreach ($process in $processes) {
      Stop-ApiProcess ([int]$process.ProcessId)
    }
    Write-Watchdog 'Stopped unhealthy API process; restarting'
    $unhealthyChecks = 0
  }
  Start-Sleep -Seconds 5
}
