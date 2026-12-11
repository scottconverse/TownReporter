<#
  DK-5: after the watchdog stops a stale app process, it must wait for the
  port to actually free before any start path runs.

  The live failure (2026-12-11): the watchdog stopped PID 72160 on port 3000 at
  00:26:37 and launched start-townreporter.ps1 two seconds later. That script's
  `if (-not (Test-TownReporterPort $port))` still saw the dying process as the
  port owner, skipped the app start, and logged "=== start finished ===". The
  watchdog then polled 45 s for a paper that was never started.

  This test proves the wait itself, against a real listener this run starts and
  stops by PID on spare port 3057. It needs no Postgres, no scheduled task and
  no build: Wait-TownReporterPortFree lives in ops\lib-port.ps1 and is called by
  ops\watchdog.ps1 between the stop and the start.

  The two cases:
    1. a listener that stays up longer than the timeout: the wait reports it
       did NOT free, and it spent the whole timeout asking.
    2. a listener that exits on its own a few seconds in: the wait reports it
       freed, and only after the process was actually gone.

  Before the fix there is no Wait-TownReporterPortFree at all, so this exits 1
  at the first check.

  ASCII only: PS 5.1 reads a BOM-less UTF-8 file as ANSI.
#>

$ErrorActionPreference = 'Stop'
$script:failures = 0
$script:spawned = @()

function Say($message) { Write-Host $message }
function Fail($message) { Say "  FAIL $message"; $script:failures++ }
function Ok($message) { Say "  ok   $message" }

$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
. (Join-Path $repoRoot 'ops\lib-port.ps1')

$testPort = 3057
$world = Join-Path ([IO.Path]::GetTempPath()) ("dk5-port-release-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
$listenerPath = Join-Path $world 'listener.mjs'
New-Item -ItemType Directory -Force -Path $world | Out-Null

function Get-ListenerOwners {
  @(Get-NetTCPConnection -LocalPort $testPort -State Listen -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty OwningProcess -Unique)
}

function Wait-ForListener([int]$ProcessId, [int]$Seconds) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    if ((Get-ListenerOwners) -contains $ProcessId) { return $true }
    Start-Sleep -Milliseconds 200
  }
  return $false
}

function Start-Listener([int]$LifetimeMs) {
  # PORT and LIFETIME are passed in the environment so the inline script needs
  # no quoting games. It exits on its own after LIFETIME; the test never relies
  # on that for cleanup -- cleanup stops this PID.
  $previousPort = $env:PORT
  $previousLifetime = $env:LISTENER_LIFETIME_MS
  $env:PORT = "$testPort"
  $env:LISTENER_LIFETIME_MS = "$LifetimeMs"
  try {
    $proc = Start-Process -FilePath $script:node -ArgumentList $listenerPath -WorkingDirectory $world `
      -WindowStyle Hidden -RedirectStandardOutput (Join-Path $world "listener-$LifetimeMs.out") `
      -RedirectStandardError (Join-Path $world "listener-$LifetimeMs.err") -PassThru
    $script:spawned += $proc.Id
    return $proc
  } finally {
    if ($previousPort) { $env:PORT = $previousPort } else { Remove-Item Env:\PORT -ErrorAction SilentlyContinue }
    if ($previousLifetime) { $env:LISTENER_LIFETIME_MS = $previousLifetime } else { Remove-Item Env:\LISTENER_LIFETIME_MS -ErrorAction SilentlyContinue }
  }
}

try {
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'node is not on PATH' }
  $script:node = (Get-Command node -ErrorAction Stop).Source

  @'
import net from "node:net";
const port = Number(process.env.PORT);
const lifetime = Number(process.env.LISTENER_LIFETIME_MS || "60000");
net.createServer(() => {}).listen(port, "127.0.0.1", () => console.log("listener on " + port));
setTimeout(() => process.exit(0), lifetime);
'@ | Set-Content -LiteralPath $listenerPath -Encoding ASCII

  Say "DK-5 port release: spare port $testPort, world $world"

  # The premise: the spare port is free before this run. Never stop an unknown
  # process to get it -- say so and exit.
  $owners = @(Get-ListenerOwners)
  if ($owners.Count -gt 0) {
    throw "port $testPort already has a listener (PID $($owners -join ', ')); refusing to run"
  }

  # The function under test must exist. Before the DK-5 fix it does not, and
  # this is the first thing the test says.
  $waitCommand = Get-Command Wait-TownReporterPortFree -ErrorAction SilentlyContinue
  if (-not $waitCommand) {
    Fail 'ops\lib-port.ps1 does not define Wait-TownReporterPortFree'
  } else {
    Ok 'ops\lib-port.ps1 defines Wait-TownReporterPortFree'
  }

  if (-not $waitCommand) {
    Say ''
    Say "test-watchdog-port-release.ps1 : $($script:failures) check(s) failed"
    exit 1
  }

  # --- 1. a listener that outlives the timeout ------------------------------
  Say ''
  Say '1. a listener still up after the timeout'
  $held = Start-Listener 120000
  if (-not (Wait-ForListener $held.Id 20)) { throw "the held listener did not come up on $testPort" }
  Ok 'the held listener owns the port'

  $watch = [Diagnostics.Stopwatch]::StartNew()
  $heldResult = Wait-TownReporterPortFree -Port $testPort -ProcessIds @($held.Id) -TimeoutSeconds 2
  $watch.Stop()
  if ($heldResult.Freed -eq $false) { Ok 'it reported the port did NOT free' } else { Fail 'it reported the port freed while the listener was still up' }
  if ($heldResult.Seconds -ge 1.5) { Ok ("it spent the whole timeout asking ({0:N1} s)" -f $heldResult.Seconds) }
  else { Fail ("it gave up before the timeout ({0:N1} s of 2 s)" -f $heldResult.Seconds) }
  if ($watch.Elapsed.TotalSeconds -ge 1.5) { Ok ("the call itself waited ({0:N1} s)" -f $watch.Elapsed.TotalSeconds) }
  else { Fail ("the call returned at once ({0:N1} s)" -f $watch.Elapsed.TotalSeconds) }
  if ([bool](Get-Process -Id $held.Id -ErrorAction SilentlyContinue)) { Ok 'the held listener was not touched' } else { Fail 'the held listener died' }
  Stop-Process -Id $held.Id -Force -ErrorAction SilentlyContinue
  $gone = $false
  for ($i = 0; $i -lt 100 -and -not $gone; $i++) {
    if (-not (Get-Process -Id $held.Id -ErrorAction SilentlyContinue)) { $gone = $true } else { Start-Sleep -Milliseconds 100 }
  }
  Ok 'the held listener was stopped by its own PID'

  # --- 2. a listener that frees the port a few seconds in -------------------
  Say ''
  Say '2. a listener that exits on its own'
  # Ten seconds, so a loaded machine cannot free the port before the call below
  # is made; the assertion is still that the wait SPENT time waiting, not that
  # it happened to land at a particular second.
  $timed = Start-Listener 10000
  if (-not (Wait-ForListener $timed.Id 20)) { throw "the timed listener did not come up on $testPort" }
  Ok 'the timed listener owns the port'

  $watch = [Diagnostics.Stopwatch]::StartNew()
  $timedResult = Wait-TownReporterPortFree -Port $testPort -ProcessIds @($timed.Id) -TimeoutSeconds 30
  $watch.Stop()
  if ($timedResult.Freed -eq $true) { Ok 'it reported the port freed' } else { Fail 'it did not report the port freed' }
  if ($timedResult.Seconds -ge 1.5) { Ok ("it waited for the process to go ({0:N1} s)" -f $timedResult.Seconds) }
  else { Fail ("it returned as soon as it was called ({0:N1} s); nothing was waited for" -f $timedResult.Seconds) }
  if (-not [bool](Get-Process -Id $timed.Id -ErrorAction SilentlyContinue)) { Ok 'the listener was gone when the wait returned' }
  else { Fail 'the wait returned while the listener was still running' }
  if ($timedResult.Freed -eq $true -and (Get-ListenerOwners).Count -eq 0) { Ok 'the port really is free now' }
  else { Fail 'the port still has a listener after the wait reported it freed' }

} finally {
  foreach ($processId in $script:spawned) {
    Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue
  }
  # Only this run's own listener file and log files live in $world.
  Remove-Item -LiteralPath $world -Recurse -Force -ErrorAction SilentlyContinue
}

Say ''
if ($script:failures -gt 0) {
  Say "test-watchdog-port-release.ps1 : $($script:failures) check(s) failed"
  exit 1
}
Say 'test-watchdog-port-release.ps1 : every check passed'
exit 0
