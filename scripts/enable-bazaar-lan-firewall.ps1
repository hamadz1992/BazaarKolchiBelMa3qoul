# Run this script in PowerShell as Administrator on the computer hosting Bazaar.
# Allow Bazaar ports on private LANs, and allow the API from Tailscale peers only.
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

# Tailscale IPv4 addresses are allocated from 100.64.0.0/10.
# Scope this additional API rule to Tailscale peers, regardless of the
# Windows network profile assigned to the Tailscale adapter.
$tailscaleRule = 'Bazaar POS API TCP 8787 - Tailscale'
Get-NetFirewallRule -DisplayName $tailscaleRule -ErrorAction SilentlyContinue |
  Remove-NetFirewallRule -ErrorAction SilentlyContinue
New-NetFirewallRule -DisplayName $tailscaleRule -Direction Inbound -Action Allow `
  -Protocol TCP -LocalPort 8787 -RemoteAddress '100.64.0.0/10' -Profile Any | Out-Null

Write-Host 'Bazaar firewall rules added for Private LANs and Tailscale peers.' -ForegroundColor Green
Write-Host 'TCP 8787 over Tailscale is limited to 100.64.0.0/10.'
Write-Host 'Do not expose TCP 8787 directly to the public Internet.'
