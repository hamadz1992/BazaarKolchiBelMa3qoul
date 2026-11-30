$ErrorActionPreference = 'Stop'
$base = Join-Path $env:ProgramData 'BazaarKolchiBelMa3qoul'
$exe = Join-Path $base 'cloudflared.exe'
New-Item -ItemType Directory -Force -Path $base | Out-Null
if (-not (Test-Path $exe)) {
  $url = 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe'
  Write-Host '[remote] Downloading official Cloudflare cloudflared...'
  Invoke-WebRequest -Uri $url -OutFile $exe -UseBasicParsing
}
if (-not (Test-Path $exe)) { throw 'cloudflared.exe could not be downloaded.' }
& $exe --version
if ($args.Count -gt 0) {
  & $exe @args
  exit $LASTEXITCODE
}
Write-Host '[remote] Cloudflare Quick Tunnel is ready. No domain or Cloudflare account is required.'
