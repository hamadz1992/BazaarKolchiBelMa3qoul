@echo off
setlocal
title Bazaar - Enable Cloud Sync

echo Configuring Bazaar cloud sync...
echo.

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference = 'Stop';" ^
  "$dir = Join-Path $env:APPDATA 'bazaar-kolchi-belma3qoul';" ^
  "$file = Join-Path $dir '.env';" ^
  "New-Item -ItemType Directory -Force -Path $dir | Out-Null;" ^
  "$lines = @(); if (Test-Path -LiteralPath $file) { $lines = @(Get-Content -LiteralPath $file) };" ^
  "$lines = @($lines | Where-Object { $_ -notmatch '^\s*SUPABASE_URL\s*=' });" ^
  "$lines += 'SUPABASE_URL=https://sfkexloenuyjkofkrktl.supabase.co';" ^
  "$text = ($lines -join [Environment]::NewLine) + [Environment]::NewLine;" ^
  "[IO.File]::WriteAllText($file, $text, (New-Object System.Text.UTF8Encoding($false)));" ^
  "Write-Host 'Cloud endpoint configured.' -ForegroundColor Green;" ^
  "Write-Host 'No shared secret was added. Bazaar will create a protected per-installation key when the updated app starts.';"
if errorlevel 1 (
  echo.
  echo Configuration failed. Run this file again or contact support.
  pause
  exit /b 1
)

echo.
echo Configuration completed.
echo Close Bazaar completely, then open it again.
pause
endlocal
