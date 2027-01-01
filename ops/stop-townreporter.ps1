<#
  Stops this install's TownReporter server, and the Reddit reader with it.
  Postgres only if you ask.

  Never matches by image name: `node.exe` and `postgres.exe` both run on this
  machine for other things, and a blanket stop-by-name has taken down
  unrelated software here before. Redlib is stopped the same way -- through
  the pid file the reddit-search skill wrote, never by its image name.

  Postgres is shared. One cluster (the .env port) serves the live paper, the
  development copy, the end-to-end databases and whatever scratch databases
  are in flight, so stopping it as part of stopping the paper reaches a long
  way past the paper. It is now opt-in.

    ops\stop-townreporter.ps1                    # the app and the Reddit reader
    ops\stop-townreporter.ps1 -IncludeDatabase   # those and the cluster
#>
[CmdletBinding()]
param([switch]$IncludeDatabase)
. (Join-Path $PSScriptRoot "lib-ownership.ps1")
Assert-TownReporterLegacyOwnership

$app = Split-Path -Parent $PSScriptRoot

<#
  Stop the server on THIS install's port, not every TownReporter on the box.

  The match was on the command line alone. Every instance runs the same
  `node .output/server/index.mjs`, with no absolute path in it, so the filter
  read as "stop the paper" and behaved as "stop every TownReporter server on
  this machine". This box runs a development copy and several throwaway
  instances beside the live one, so a promotion would have taken them all
  down, and the first sign would have been someone else's work stopping for
  no reason.

  The port is the discriminator: it comes from this install's own .env, and
  two servers cannot share one. Whoever is listening on it IS this install.
#>
. (Join-Path $PSScriptRoot "lib-port.ps1")

# Get-TownReporterPortOwner (lib-port.ps1): an unfiltered port check would
# also catch some other program's IPv6-only listener on the same port
# number, which is not this install and must not be reported or touched.
$owners = Get-TownReporterPortOwner $port
if ($owners.Count -eq 0) {
  Write-Host "nothing is listening on $port"
}
foreach ($owner in $owners) {
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$owner" -ErrorAction SilentlyContinue
  if (-not $proc) { continue }
  # Belt and braces: the port says which install, this says it is our server
  # and not something unrelated that happens to have taken the socket.
  if ($proc.Name -ne 'node.exe' -or !($proc.CommandLine -replace '/', '\').Contains((Join-Path $app '.output\server\index.mjs'))) {
    Write-Host "port $port is held by PID $owner ($($proc.Name)), which is not this app -- leaving it alone"
    continue
  }
  Write-Host "stopping app PID $owner on port $port"
  Stop-Process -Id $owner -Force -ErrorAction SilentlyContinue
}

<#
  The Reddit reader goes down with the paper.

  A Redlib left running is a process holding an upstream Reddit identity, and
  it is ours to take down: this script is "stop everything" on the Control
  menu, and Redlib is part of everything. Through the pid file only -- see
  lib-redlib.ps1. When the recorded pid belongs to something else, or its
  executable cannot be read, Stop-Redlib refuses and says so rather than
  killing a process it cannot identify.

  Wrapped, like the start side: the app is already down by the time this runs,
  and a problem with an optional reader must not change that answer.
#>
try {
  . (Join-Path $PSScriptRoot "lib-redlib.ps1")
  $redlib = Stop-Redlib
  switch ($redlib) {
    'stopped'     { Write-Host "stopped the Reddit reader (Redlib)" }
    'not-running' { Write-Host "the Reddit reader was not running" }
    'absent'      { Write-Host "no Reddit reader is installed here; nothing to stop" }
    'refused'     { Write-Host "the Reddit reader's recorded pid is not a Redlib this script can stop -- leaving it alone" }
  }
} catch {
  Write-Host "could not stop the Reddit reader: $($_.Exception.Message)"
}

$bin  = $OwnedPgBin
$data = $OwnedPgData
if (-not $IncludeDatabase) {
  Write-Host "leaving Postgres running (shared with the development copy); pass -IncludeDatabase to stop it too"
} elseif (Get-NetTCPConnection -LocalPort $OwnedPgPort -State Listen -ErrorAction SilentlyContinue) {
  Write-Host "stopping Postgres on $OwnedPgPort"
  & "$bin\pg_ctl.exe" -D $data stop -m fast
}
