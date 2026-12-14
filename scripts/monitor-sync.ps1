param(
    [ValidateRange(10, 3600)]
    [int]$DurationSeconds = 300
)

$ErrorActionPreference = 'Stop'
$base = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } elseif ($env:APPDATA) { $env:APPDATA } else { $PWD.Path }
$desktopLog = Join-Path $base 'Bazaar\logs\sync-monitor.jsonl'
$capture = Join-Path $PWD ("sync-monitor-" + (Get-Date -Format 'yyyyMMdd-HHmmss') + ".log")
$adbCommand = Get-Command adb -ErrorAction SilentlyContinue

Write-Host "Bazaar sync monitor: $DurationSeconds seconds"
Write-Host "Windows log: $desktopLog"
Write-Host "Combined capture: $capture"

$jobs = @()
$jobs += Start-Job -Name 'BazaarDesktopMonitor' -ArgumentList $desktopLog -ScriptBlock {
    param($logPath)
    while (-not (Test-Path -LiteralPath $logPath)) { Start-Sleep -Seconds 1 }
    Get-Content -LiteralPath $logPath -Tail 0 -Wait | ForEach-Object {
        if ($_ -match '"device":"computer"') { "[PC] $_" }
    }
}

if ($adbCommand) {
    $adbPath = $adbCommand.Source
    $jobs += Start-Job -Name 'BazaarPhoneMonitor' -ArgumentList $adbPath -ScriptBlock {
        param($adb)
        & $adb logcat -v time -s BAZAAR-WEBVIEW:E 2>&1 |
            ForEach-Object {
                if ($_ -match '\[BAZAAR-SYNC-MONITOR\]') { "[PHONE] $_" }
            }
    }
    Write-Host 'Phone monitor: adb detected. Keep the phone connected by USB with USB debugging enabled.'
} else {
    Write-Warning 'adb was not found. Windows monitoring will run, but phone logs will not be collected. Install Android Platform Tools and add adb to PATH.'
}

$until = (Get-Date).AddSeconds($DurationSeconds)
try {
    while ((Get-Date) -lt $until) {
        foreach ($job in $jobs) {
            $lines = Receive-Job -Job $job -ErrorAction SilentlyContinue
            foreach ($line in $lines) {
                $line | Tee-Object -FilePath $capture -Append
            }
        }
        Start-Sleep -Milliseconds 400
    }
}
finally {
    $jobs | Stop-Job -ErrorAction SilentlyContinue
    foreach ($job in $jobs) {
        Receive-Job -Job $job -ErrorAction SilentlyContinue | ForEach-Object {
            $_ | Tee-Object -FilePath $capture -Append
        }
        Remove-Job -Job $job -Force -ErrorAction SilentlyContinue
    }
}

Write-Host ''
Write-Host "Monitoring finished. Log saved to: $capture"
