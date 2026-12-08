<#
  ArchLens helper for Windows.

    .\archlens.ps1 start          start the server hidden in the background (and open the browser)
    .\archlens.ps1 stop           stop the background server
    .\archlens.ps1 restart        stop, then start
    .\archlens.ps1 status         show whether it runs (exit code 1 when it is down)
    .\archlens.ps1 logs [-Follow] show the last log lines (follow with -Follow)
    .\archlens.ps1 autostart      start ArchLens at logon (Task Scheduler)
    .\archlens.ps1 no-autostart   remove the logon task
    .\archlens.ps1 <folder...>    any other arguments go to the CLI (e.g. a folder to analyse)

  Options: -Port <n> (default 4173 or $env:ARCHLENS_PORT), -NoOpen
#>
[CmdletBinding()]
param(
  [Parameter(Position = 0)] [string] $Command = 'start',
  [Parameter(Position = 1, ValueFromRemainingArguments = $true)] [string[]] $Rest = @(),
  [int] $Port = 0,
  [switch] $NoOpen,
  [switch] $Follow
)

$ErrorActionPreference = 'Stop'
$ScriptPath = $MyInvocation.MyCommand.Path
$Root = Split-Path -Parent $ScriptPath
$Cli = Join-Path $Root 'src\cli.js'
$StateDir = if ($env:ARCHLENS_HOME) { $env:ARCHLENS_HOME } else { Join-Path $env:USERPROFILE '.archlens' }
$PidFile = Join-Path $StateDir 'server.pid'
$LogFile = Join-Path $StateDir 'server.log'
$ErrFile = Join-Path $StateDir 'server.err.log'
$TaskName = 'ArchLens'
if (-not $Port) { $Port = if ($env:ARCHLENS_PORT) { [int]$env:ARCHLENS_PORT } else { 4173 } }
New-Item -ItemType Directory -Force -Path $StateDir | Out-Null

function Get-Node {
  $n = Get-Command node -ErrorAction SilentlyContinue
  if (-not $n) { Write-Host 'Node.js 18+ is required: https://nodejs.org' -ForegroundColor Red; exit 2 }
  return $n.Source
}

function Get-SavedPid {
  if (-not (Test-Path $PidFile)) { return $null }
  $p = (Get-Content $PidFile -Raw).Trim()
  if ($p -match '^\d+$') { return [int]$p } else { return $null }
}

# Finds the running ArchLens server: the saved pid must be alive and answer /api/health on one of the ports it may use.
function Get-Running {
  $savedPid = Get-SavedPid
  if (-not $savedPid) { return $null }
  if (-not (Get-Process -Id $savedPid -ErrorAction SilentlyContinue)) { return $null }
  for ($p = $Port; $p -le $Port + 20; $p++) {
    try {
      $h = Invoke-RestMethod -Uri "http://127.0.0.1:$p/api/health" -TimeoutSec 2
      if ($h.name -eq 'archlens' -and $h.pid -eq $savedPid) { return [pscustomobject]@{ Pid = $savedPid; Url = "http://127.0.0.1:$p/"; Version = $h.version } }
    } catch { }
  }
  return [pscustomobject]@{ Pid = $savedPid; Url = $null; Version = $null }
}

function Start-ArchLens {
  $r = Get-Running
  if ($r -and $r.Url) {
    Write-Host "ArchLens is already running at $($r.Url) (pid $($r.Pid))"
    if (-not $NoOpen) { Start-Process $r.Url }
    return
  }
  $node = Get-Node
  $nodeArgs = @("`"$Cli`"", '--no-open', '-p', "$Port")
  $proc = Start-Process -FilePath $node -ArgumentList $nodeArgs -WorkingDirectory $Root -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput $LogFile -RedirectStandardError $ErrFile
  Set-Content -Path $PidFile -Value $proc.Id -Encoding ascii
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 250
    if ($proc.HasExited) { break }
    $r = Get-Running
    if ($r -and $r.Url) {
      Write-Host "ArchLens started at $($r.Url) (pid $($r.Pid))"
      if (-not $NoOpen) { Start-Process $r.Url }
      return
    }
  }
  Write-Host 'ArchLens did not start. Last log lines:' -ForegroundColor Red
  if (Test-Path $ErrFile) { Get-Content $ErrFile -Tail 20 }
  exit 1
}

function Stop-ArchLens {
  $savedPid = Get-SavedPid
  if ($savedPid -and (Get-Process -Id $savedPid -ErrorAction SilentlyContinue)) {
    Stop-Process -Id $savedPid -Force
    Write-Host "ArchLens stopped (pid $savedPid)"
  } else {
    Write-Host 'ArchLens is not running'
  }
  Remove-Item $PidFile -ErrorAction SilentlyContinue
}

function Show-Status {
  $r = Get-Running
  if ($r -and $r.Url) { Write-Host "ArchLens $($r.Version) is running at $($r.Url) (pid $($r.Pid))" -ForegroundColor Green; exit 0 }
  if ($r) { Write-Host "ArchLens process $($r.Pid) is alive but does not answer on ports $Port-$($Port + 20)" -ForegroundColor Yellow; exit 1 }
  Write-Host 'ArchLens is not running' -ForegroundColor Yellow
  exit 1
}

function Show-Logs {
  if (-not (Test-Path $LogFile)) { Write-Host "No log yet ($LogFile)"; return }
  Write-Host "== $LogFile"
  if ($Follow) { Get-Content $LogFile -Tail 50 -Wait } else {
    Get-Content $LogFile -Tail 50
    if ((Test-Path $ErrFile) -and (Get-Item $ErrFile).Length -gt 0) { Write-Host "== $ErrFile"; Get-Content $ErrFile -Tail 30 }
  }
}

function Enable-Autostart {
  $ps = Join-Path $PSHOME 'powershell.exe'
  if (-not (Test-Path $ps)) { $ps = 'powershell.exe' }
  $arg = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$ScriptPath`" start -NoOpen -Port $Port"
  $action = New-ScheduledTaskAction -Execute $ps -Argument $arg -WorkingDirectory $Root
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Description 'Starts the ArchLens server at logon' -Force | Out-Null
  Write-Host "ArchLens will start at logon (Task Scheduler task '$TaskName')"
}

function Disable-Autostart {
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "Removed the logon task '$TaskName'"
  } else { Write-Host 'Autostart was not enabled' }
}

switch ($Command.ToLower()) {
  'start' { Start-ArchLens }
  'stop' { Stop-ArchLens }
  'restart' { Stop-ArchLens; Start-Sleep -Milliseconds 400; Start-ArchLens }
  'status' { Show-Status }
  'logs' { Show-Logs }
  'autostart' { Enable-Autostart }
  'no-autostart' { Disable-Autostart }
  { $_ -in @('help', '-h', '--help', '/?') } { Get-Help $ScriptPath; & (Get-Node) $Cli --help }
  default {
    # anything else (folders, CLI options) goes straight to the CLI in the foreground
    $node = Get-Node
    & $node $Cli $Command @Rest
    exit $LASTEXITCODE
  }
}
