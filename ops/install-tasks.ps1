<#
  Register every scheduled task TownReporter needs. Idempotent.

  SELF-HOSTING.md described six tasks and left the reader to create them by
  hand in Task Scheduler, which is not a reproducible setup: an audit called
  the operations layer advertised but not reproducible (TW-004). This is the
  script that makes the document true.

  Safe to run repeatedly. Each task is unregistered and re-registered, so
  running it after a path change or a script rename fixes the definition
  instead of leaving a stale one behind.

  Two decisions are baked in, both learned the hard way:

  * The two five-minute tasks run through run-hidden.vbs rather than
    powershell.exe. -WindowStyle Hidden does not stop the flash: Task
    Scheduler creates the console host and shows it before the script's own
    window style applies, so a window appeared and stole keyboard focus twelve
    times an hour. wscript.exe has no console of its own.

  * Restart and Tunnel Restart are tasks with no trigger rather than child
    processes of the app. A process cannot restart itself, and a tunnel restart
    cannot deliver its own result over the tunnel it has just killed.

  * The paper and the tunnel also start at boot, not only at logon, and all six
    tasks run whether or not anyone is signed in. That needs an elevated shell.
    Tasks are registered as this user with no stored password (S4U), RunLevel
    Limited. A task run that way still gets a FULL admin token for an admin
    user, and postgres.exe refuses one (measured Oct 16 with S4U + Limited), so
    the ops scripts read the cluster port from the config files instead of
    `postgres.exe -C` (Get-TownReporterClusterPort in lib-ownership.ps1); pg_ctl
    starts the server under a restricted token on its own. Run without
    elevation, the tasks keep the at-logon form and the script says so.

  ASCII only: Windows PowerShell 5.1 reads a BOM-less UTF-8 file as ANSI, so
  anything else comes out as mojibake and can truncate a line.

  Usage:
    powershell -ExecutionPolicy Bypass -File ops\install-tasks.ps1
    powershell -ExecutionPolicy Bypass -File ops\install-tasks.ps1 -WhatIf
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param()

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "lib-ownership.ps1")
Assert-TownReporterLegacyOwnership

$ops  = $PSScriptRoot
$app  = Split-Path -Parent $ops
$ps   = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
$wscr = "$env:WINDIR\System32\wscript.exe"
$vbs  = Join-Path $ops "run-hidden.vbs"

function Require-File($path) {
  if (-not (Test-Path $path)) { throw "Missing required file: $path" }
}

Require-File (Join-Path $ops "start-townreporter.ps1")
Require-File (Join-Path $ops "run-tunnel.ps1")
Require-File (Join-Path $ops "restart-app.ps1")
Require-File (Join-Path $ops "restart-tunnel.ps1")
Require-File (Join-Path $ops "watchdog.ps1")
Require-File (Join-Path $ops "cron-tick.ps1")
Require-File $vbs

function PsAction($script) {
  New-ScheduledTaskAction -Execute $ps `
    -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}"' -f (Join-Path $ops $script))
}

# Hidden launcher: no console is ever drawn, and it waits so the task result
# is the script's real exit code and two runs cannot overlap.
function HiddenAction($script) {
  New-ScheduledTaskAction -Execute $wscr `
    -Argument ('"{0}" "{1}"' -f $vbs, (Join-Path $ops $script))
}

$atLogon    = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$atStartup  = New-ScheduledTaskTrigger -AtStartup
$identity   = [Security.Principal.WindowsIdentity]::GetCurrent()
$elevated   = (New-Object Security.Principal.WindowsPrincipal -ArgumentList $identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$principal  = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType S4U -RunLevel Limited
$everyFive  = New-ScheduledTaskTrigger -Once -At (Get-Date).Date `
                -RepetitionInterval (New-TimeSpan -Minutes 5)

$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Hours 2) `
  -Priority 5

<#
  The Watchdog gets its own, much shorter limit: 30 minutes, not 2 hours.

  Why 30. Its longest legal run is a repair plus the nightly backup it may
  take inside the same run:
    * up to 300 s waiting for an app start to answer (the task path), on top
      of bounded probes -- two 20 s app probes with a 30 s gap, a 30 s public
      probe, and the Postgres/alert psql probes now capped at about a minute
      each;
    * a ~700 MB pg_dump, a verified copy to D:, and the prune, all inside
      Invoke-TownReporterBackupRun.
  It does NOT wait out WATCHDOG_START_DEADLINE_SECONDS (600 s): a start that
  old is stopped and restarted by a later run, not waited on by this one. So
  30 minutes (1800 s) covers the worst legal run with margin.

  Why not 2 hours. The task runs every 5 minutes with
  MultipleInstances=IgnoreNew, so a run that wedges stops every other run.
  On 2026-12-09 one did -- an unbounded psql connect -- and the paper was
  unwatched for 2 hours, until Task Scheduler killed it at this limit. A
  shorter limit bounds that silence to 30 minutes.
#>
$watchdogSettings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 30) `
  -Priority 5

$tasks = @(
  @{ Name = "TownReporter";                Action = (PsAction     "start-townreporter.ps1"); Trigger = $atLogon;   Boot = $true; Why = "starts Postgres, migrates, serves the paper" },
  @{ Name = "TownReporter Tunnel";         Action = (PsAction     "run-tunnel.ps1");         Trigger = $atLogon;   Boot = $true; Why = "connects the Cloudflare Tunnel" },
  @{ Name = "TownReporter Monitors";       Action = (HiddenAction "cron-tick.ps1");          Trigger = $everyFive; Why = "rechecks watched sources, drains desk jobs" },
  @{ Name = "TownReporter Watchdog";       Action = (HiddenAction "watchdog.ps1");           Trigger = $everyFive; Why = "restarts whatever has stopped"; Settings = $watchdogSettings },
  @{ Name = "TownReporter Restart";        Action = (PsAction     "restart-app.ps1");        Trigger = $null;      Why = "on demand, from the Server page" },
  @{ Name = "TownReporter Tunnel Restart"; Action = (PsAction     "restart-tunnel.ps1");     Trigger = $null;      Why = "on demand, from the Server page" }
)

<#
  There is NO task for Redlib or Ollama, and that is the decision, not an
  oversight.

  Nothing about them needs its own trigger:

  * Redlib starts at logon, because "TownReporter" (above) runs
    start-townreporter.ps1, which starts the paper and then starts Redlib if it
    is down and installed -- detached, so an optional reader never holds up the
    paper. If it stops later, "TownReporter Watchdog" (above, every five
    minutes) starts it again. A dedicated task would be a second starter racing
    the watchdog, which is exactly the class of bug the ownership guards in
    lib-ownership.ps1 exist to catch.
  * Ollama is not ours to schedule: it is started by the operator's own Startup
    shortcut (Ollama.lnk), and the watchdog reads that shortcut's target rather
    than restating it. A task here would be a second launch path that could
    drift from the one this machine is known to work with.

  So both are reached through tasks that already exist. Adding a task here would
  also mean an installer change on every machine, for no new coverage.
#>

Write-Host ""
Write-Host "  TownReporter scheduled tasks"
Write-Host "  ----------------------------"
Write-Host "  app: $app"
Write-Host ""
if (-not $elevated) {
  Write-Host "  Boot start was not set up: run this script as administrator to make the paper start without a sign-in."
  Write-Host ""
}

# A second checkout is the obvious footgun: this machine has a production
# install and a development one, and running this from the wrong folder
# silently repoints the live paper's tasks at the dev copy. Say so and stop.
$conflict = @()
foreach ($t in $tasks) {
  $ex = Get-ScheduledTask -TaskName $t.Name -ErrorAction SilentlyContinue
  if (-not $ex) { continue }
  $existingArgs = ($ex.Actions | ForEach-Object { $_.Arguments }) -join " "
  if (@($ex.Actions).Count -ne 1 -or $existingArgs -cne $t.Action.Arguments -or $ex.Actions[0].Execute -ine $t.Action.Execute) {
    $conflict += "  $($t.Name)`n    now: $existingArgs"
  }
}
if ($conflict.Count -gt 0 -and -not $PSBoundParameters.ContainsKey('WhatIf')) {
  Write-Host ""
  Write-Host "  STOP. These tasks already point at a DIFFERENT install:" -ForegroundColor Yellow
  $conflict | ForEach-Object { Write-Host $_ }
  Write-Host ""
  Write-Host "  This script would repoint them at:"
  Write-Host "    $ops"
  Write-Host ""
  Write-Host "  If that is what you want, unregister them first or run with -Force."
  Write-Host "  If you are in a development checkout, you are in the wrong folder."
  Write-Host ""
  throw "Refusing to repoint scheduled tasks from another install."
}

foreach ($t in $tasks) {
  $name = $t.Name
  if (-not $PSCmdlet.ShouldProcess($name, "register scheduled task")) { continue }

  $existing = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  if ($existing) {
    Unregister-ScheduledTask -TaskName $name -Confirm:$false
  }

  # Per-task settings: only the Watchdog overrides the shared set, so its
  # 30-minute ExecutionTimeLimit cannot leak onto any other task.
  $taskSettings = if ($t.Settings) { $t.Settings } else { $settings }
  $args = @{
    TaskName    = $name
    Action      = $t.Action
    Settings    = $taskSettings
    Description = "TownReporter: $($t.Why)"
  }
  if ($t.Trigger) { $args.Trigger = $t.Trigger }
  if ($elevated) {
    $args.Principal = $principal
    if ($t.Boot) { $args.Trigger = @($atStartup, $t.Trigger) }
  }

  Register-ScheduledTask @args | Out-Null
  $verb = if ($existing) { "updated" } else { "created" }
  Write-Host ("  {0,-9} {1,-30} {2}" -f $verb, $name, $t.Why)
}

Write-Host ""
Write-Host "  Done. Check them with:  ops\status.ps1"
Write-Host "  The two five-minute tasks run hidden; you should never see a window."
Write-Host ""
