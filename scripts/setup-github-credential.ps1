$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:APPDATA 'BazaarKolchiBelMa3qoul'
$file = Join-Path $dir 'github-token.dat'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
Write-Host ''
Write-Host 'Bazaar Kolchi Bel Ma3qoul - GitHub credential setup' -ForegroundColor Cyan
Write-Host 'The token will be encrypted with Windows DPAPI for this Windows user.'
Write-Host 'Never put the token in project code or remote.json.'
Write-Host ''
$token = Read-Host 'GitHub PAT' -AsSecureString
if ($token.Length -eq 0) { throw 'No token was provided.' }

Add-Type -AssemblyName System.Security

# Convert the SecureString to bytes only in memory, protect them with
# Windows DPAPI (CurrentUser), then store only Base64 ciphertext on disk.
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($token)
try {
    $plainText = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    $plainBytes = [Text.Encoding]::UTF8.GetBytes($plainText)
    $encrypted = [System.Security.Cryptography.ProtectedData]::Protect(
        $plainBytes,
        $null,
        [System.Security.Cryptography.DataProtectionScope]::CurrentUser
    )
    [Convert]::ToBase64String($encrypted) | Set-Content -LiteralPath $file -Encoding ASCII
}
finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    if ($plainText) { $plainText = $null }
}

Write-Host ''
Write-Host 'GitHub credential saved locally in encrypted form.' -ForegroundColor Green
Write-Host "Path: $file"
Write-Host 'Run the credential test before npm run desktop.'
