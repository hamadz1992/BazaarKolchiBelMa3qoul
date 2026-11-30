$ErrorActionPreference = 'Stop'
$base = Join-Path $env:ProgramData 'BazaarKolchiBelMa3qoul'
$exe = Join-Path $base 'cloudflared.exe'
$config = Join-Path $base 'cloudflared-config.yml'
$info = Join-Path $base 'remote.json'
New-Item -ItemType Directory -Force -Path $base | Out-Null

if (-not (Test-Path $exe)) {
  $url = 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe'
  Write-Host 'Downloading cloudflared...'
  Invoke-WebRequest -Uri $url -OutFile $exe
}

& $exe --version
Write-Host ''
Write-Host 'Cloudflare Login: سيُفتح المتصفح لتسجيل الدخول إلى حساب Cloudflare.'
& $exe tunnel login

$name = Read-Host 'اسم Tunnel (مثال: bazaar-shop-01)'
if ([string]::IsNullOrWhiteSpace($name)) { throw 'اسم Tunnel مطلوب.' }

$hostname = Read-Host 'اسم HTTPS العام (مثال: shop01.example.com)'
if ($hostname -notmatch '^[A-Za-z0-9][A-Za-z0-9.-]+\.[A-Za-z]{2,}$') { throw 'اسم HTTPS غير صالح. يجب أن يكون ضمن نطاق تملكه في Cloudflare.' }

Write-Host "Creating named tunnel: $name"
$createOutput = & $exe tunnel create $name 2>&1 | Out-String
Write-Host $createOutput

$uuid = $null
if ($createOutput -match 'Created tunnel .+ with id ([0-9a-f-]{36})') { $uuid = $Matches[1] }
if (-not $uuid) {
  $list = & $exe tunnel list --output json | ConvertFrom-Json
  $match = $list | Where-Object { $_.name -eq $name } | Select-Object -First 1
  if ($match) { $uuid = $match.id }
}
if (-not $uuid) { throw 'تعذر الحصول على Tunnel ID.' }

$cred = Join-Path $base "$uuid.json"
# cloudflared stores credentials in the user profile; copy the exact tunnel credential here.
$defaultCred = Join-Path $env:USERPROFILE ".cloudflared\$uuid.json"
if (-not (Test-Path $defaultCred)) { throw "ملف اعتماد Tunnel غير موجود: $defaultCred" }
Copy-Item $defaultCred $cred -Force

Write-Host "Routing DNS: $hostname"
& $exe tunnel route dns $name $hostname

@"
tunnel: $uuid
credentials-file: $cred
ingress:
  - hostname: $hostname
    service: http://127.0.0.1:8787
  - service: http_status:404
"@ | Set-Content -Path $config -Encoding UTF8

[ordered]@{
  tunnelName = $name
  tunnelId = $uuid
  publicUrl = "https://$hostname"
  configuredAt = (Get-Date).ToUniversalTime().ToString('o')
} | ConvertTo-Json | Set-Content -Path $info -Encoding UTF8

Write-Host ''
Write-Host '============================================='
Write-Host 'تم إعداد Cloudflare Tunnel الدائم بنجاح.'
Write-Host "العنوان: https://$hostname"
Write-Host "API:     https://$hostname/api"
Write-Host 'أعد تشغيل Bazaar ليبدأ Tunnel تلقائيًا.'
Write-Host '============================================='
