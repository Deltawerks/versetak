#Requires -Version 7
# Builds what is deployed as the site: `web/` with its code as one compressed file, into `web-build/` or the folder that
# -Out names. That folder is emptied first; one that holds anything but an earlier build is refused. -RequireConfig, for a
# deploy, refuses to build without `web/config.js`. After a refusal, or an error or a warning of esbuild, the script ends
# with a non-zero code and the folder is as it was. The work is done in build-site.mjs, with the esbuild that `npm ci`
# installs.
param(
    [string]$Out = (Join-Path $PSScriptRoot '..\web-build'),
    [switch]$RequireConfig
)
$ErrorActionPreference = 'Stop'

if (-not (Test-Path (Join-Path $PSScriptRoot '..\node_modules\esbuild'))) {
    throw 'esbuild is not installed. Run `npm ci` in the project folder first.'
}
$folder = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Out)
node (Join-Path $PSScriptRoot 'build-site.mjs') $folder ($RequireConfig ? '--require-config' : $null)
exit $LASTEXITCODE
