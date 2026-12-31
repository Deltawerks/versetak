#Requires -Version 7
<#
.SYNOPSIS
Sets up a weekly task for this Windows user that removes usage log lines older than 30 days from the hub.

.DESCRIPTION
The task runs tools\Clear-UsageLog.ps1 once a week (Sunday 11:00, or at the next sign-in when the PC was off),
as this user, without a window and without raised rights. It needs gcloud signed in for this user. What the
last run did is written to %LOCALAPPDATA%\VerseTAK\usage-log-clean-up.txt (counts and ages only).

.PARAMETER Remove
Takes the task away again.
#>
param([switch]$Remove, [ValidateRange(7, 3650)] [int]$Days = 30)
$ErrorActionPreference = 'Stop'
$name = 'VerseTAK usage log clean-up'
if ($Remove) {
    if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $name -Confirm:$false; "removed the task: $name" }
    else { "there is no task named: $name" }
    return
}
$script = Join-Path $PSScriptRoot 'Clear-UsageLog.ps1'
if (-not (Test-Path -LiteralPath $script)) { throw "not found: $script" }
$pwsh = (Get-Command pwsh).Source
$folder = Join-Path $env:LOCALAPPDATA 'VerseTAK'
$out = Join-Path $folder 'usage-log-clean-up.txt'
$run = "`$null = New-Item -ItemType Directory -Force '$folder'; & '$script' -Days $Days *> '$out'"
# Through conhost's headless mode, so that no console window shows, not even for a moment.
$action = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\conhost.exe') -Argument "--headless `"$pwsh`" -NoProfile -Command `"$run`""
$trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Sunday -At '11:00'
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
$null = Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Force `
    -Description "Removes VerseTAK usage log lines older than $Days days from the hub. Counts only are written to $out."
"set up the task: $name (weekly, Sunday 11:00, lines older than $Days days)"
