# Starts the hub's admin page on this PC and opens it in the default browser.
# If it is already running, only the page is opened. Ctrl+C in this window stops it.
param(
    # Starts the server without opening a browser.
    [switch]$NoBrowser
)
$ErrorActionPreference = 'Stop'
$admin = Join-Path $PSScriptRoot 'admin'
$port = (Get-Content (Join-Path $admin 'admin.config.json') -Raw | ConvertFrom-Json).port
$address = "http://127.0.0.1:$port"

# 'ours', 'other' (another program has the port) or 'none'.
function Get-Listener {
    if (-not (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction Ignore)) { return 'none' }
    try { $answer = Invoke-WebRequest "$address/" -UseBasicParsing -TimeoutSec 5 } catch { return 'other' }
    if ($answer.Headers['X-VerseTAK-Admin']) { 'ours' } else { 'other' }
}

switch (Get-Listener) {
    'ours' {
        Write-Host "The admin page is already running: $address"
        if (-not $NoBrowser) { Start-Process $address }
        exit 0
    }
    'other' {
        Write-Host "Port $port is taken by another program. Change ""port"" in tools\admin\admin.config.json."
        exit 1
    }
}

$node = Get-Command node -CommandType Application -ErrorAction Ignore | Select-Object -First 1
if (-not $node) { Write-Host 'Node.js 20 or newer is needed (https://nodejs.org).'; exit 1 }

$server = Start-Process $node.Source -ArgumentList "`"$(Join-Path $admin 'server.mjs')`"" -NoNewWindow -PassThru
$null = $server.Handle # Without this the exit code is lost.
try {
    $until = (Get-Date).AddSeconds(15)
    while (-not $server.HasExited -and (Get-Listener) -ne 'ours' -and (Get-Date) -lt $until) {
        Start-Sleep -Milliseconds 200
    }
    if (-not $server.HasExited -and -not $NoBrowser) { Start-Process $address }
    $server.WaitForExit()
    exit $server.ExitCode
}
finally {
    if (-not $server.HasExited) { $server.Kill() }
}
