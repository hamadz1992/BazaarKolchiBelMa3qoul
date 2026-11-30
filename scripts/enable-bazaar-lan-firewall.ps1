# Run this script in PowerShell as Administrator on the computer hosting Bazaar.
# Opens Bazaar ports only on PRIVATE networks.
$ErrorActionPreference = 'Stop'
$rules = @(
  @{ Name = 'Bazaar POS API TCP 8787'; Port = 8787 },
  @{ Name = 'Bazaar Mobile Web TCP 4174'; Port = 4174 }
)
foreach ($rule in $rules) {
  Get-NetFirewallRule -DisplayName $rule.Name -ErrorAction SilentlyContinue |
    Remove-NetFirewallRule -ErrorAction SilentlyContinue
  New-NetFirewallRule -DisplayName $rule.Name -Direction Inbound -Action Allow `
    -Protocol TCP -LocalPort $rule.Port -Profile Private | Out-Null
}
Write-Host 'Bazaar firewall rules added for Private networks only.' -ForegroundColor Green
Write-Host 'Do not expose TCP 8787 directly to the Internet.'
