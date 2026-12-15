if (-not (Get-NetFirewallRule -DisplayName "CineVault Web (TCP 8098)" -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -DisplayName "CineVault Web (TCP 8098)" -Direction Inbound -Protocol TCP -LocalPort 8098 -Action Allow -Profile Private,Public | Out-Null
}
Get-NetFirewallApplicationFilter |
  Where-Object { $_.Program -like "*node.exe*" } |
  Get-NetFirewallRule -ErrorAction SilentlyContinue |
  Where-Object { $_.Action -eq "Block" } |
  Remove-NetFirewallRule -ErrorAction SilentlyContinue

Get-NetFirewallRule -DisplayName "CineVault*" | Select-Object DisplayName, Enabled, Direction, Action, Profile | Format-Table -AutoSize
