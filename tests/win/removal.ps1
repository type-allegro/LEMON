# Finds the window of the process, reads its check box and ticks it as an assistive program does
# (removal.test.mjs).
param([int]$Of)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$owner = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $Of)
$box = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::CheckBox)
$until = (Get-Date).AddSeconds(20)
$found = $null
while (-not $found -and (Get-Date) -lt $until) {
  $window = [System.Windows.Automation.AutomationElement]::RootElement.FindFirst([System.Windows.Automation.TreeScope]::Children, $owner)
  if ($window) { $found = $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $box) }
  if (-not $found) { Start-Sleep -Milliseconds 100 }
}
if (-not $found) { throw 'no check box' }
$toggle = $found.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
# The state of a box that is ticked at first is told only after a change.
$seen = [ordered]@{ enabled = $found.Current.IsEnabled }
if ($seen.enabled) { $toggle.Toggle(); Start-Sleep -Milliseconds 300 }
$seen.then = "$($toggle.Current.ToggleState)"
$seen | ConvertTo-Json -Compress
