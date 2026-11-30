$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$file = Join-Path $root 'server\index.mjs'
if (-not (Test-Path $file)) { throw "server/index.mjs غير موجود في $root" }
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backup = "$file.before-inventory-history-$stamp.bak"
Copy-Item $file $backup -Force
$text = Get-Content $file -Raw -Encoding UTF8
$needle = "if(req.method==='GET'&&path==='/api/inventory/movements'){await requirePermission(req,'inventory.view');return sendJson(res,200,{ok:true,data:await listMovements(url.searchParams.get('limit'))});}"
$route = $needle + "`r`nif(req.method==='GET'&&path==='/api/inventory/history'){await requirePermission(req,'inventory.view');return sendJson(res,200,{ok:true,data:await listMovements(url.searchParams.get('limit'))});}"
if ($text.Contains("path==='/api/inventory/history'")) { Write-Host 'Route /api/inventory/history موجود بالفعل. لا يوجد تغيير.'; exit 0 }
if (-not $text.Contains($needle)) { throw 'لم أجد route الأصلي لـ /api/inventory/movements؛ لم يتم تعديل الملف.' }
$text = $text.Replace($needle, $route)
Set-Content $file -Value $text -Encoding UTF8
Write-Host "تمت إضافة /api/inventory/history. Backup: $backup"
