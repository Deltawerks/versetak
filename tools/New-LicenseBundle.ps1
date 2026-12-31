#Requires -Version 7
# Collects the licence texts of every third-party package that is built into the VerseTAK programs in one text file, for
# the release download. It reads the sources Cargo already has on this PC and downloads nothing.
param(
    [string]$OutputPath = (Join-Path $PSScriptRoot '..\target\THIRD-PARTY-LICENSES.txt')
)
$ErrorActionPreference = 'Stop'
$target = 'x86_64-pc-windows-msvc'
$manifest = Join-Path $PSScriptRoot '..\Cargo.toml'
# Packages that ship no licence file, and the file in tools\licenses that holds their text (its README says where it is from).
$keptTexts = @{
    'tonic-prost'         = 'LICENSE-grpc-rust.txt'
    'webview2-com'        = 'LICENSE-webview2-rs.txt'
    'webview2-com-macros' = 'LICENSE-webview2-rs.txt'
    'webview2-com-sys'    = 'LICENSE-webview2-rs.txt'
}

$json = cargo metadata --locked --offline --format-version 1 --filter-platform $target --manifest-path $manifest
if ($LASTEXITCODE -ne 0) { throw "cargo metadata failed (exit code $LASTEXITCODE)" }
$metadata = $json | ConvertFrom-Json -AsHashtable

$packages = @{}
foreach ($package in $metadata.packages) { $packages[$package.id] = $package }
$nodes = @{}
foreach ($node in $metadata.resolve.nodes) { $nodes[$node.id] = $node }

# Cargo's metadata joins the features that tests ask for with those of the programs, so a package or two more than the
# programs hold can be in the list; none is left out.
# Everything `versetak` reaches through normal dependencies. Those of kind "build" and "dev" have a name there; normal ones have none.
$root = $metadata.packages | Where-Object { $_.name -eq 'versetak' -and $_.id -in $metadata.workspace_members }
$found = [System.Collections.Generic.HashSet[string]]::new()
$queue = [System.Collections.Generic.Queue[string]]::new()
$queue.Enqueue($root.id)
while ($queue.Count) {
    $id = $queue.Dequeue()
    if (-not $found.Add($id)) { continue }
    foreach ($dependency in $nodes[$id].deps) {
        if ($dependency.dep_kinds.Where({ $null -eq $_.kind })) { $queue.Enqueue($dependency.pkg) }
    }
}
$thirdParty = @($found | Where-Object { $_ -notin $metadata.workspace_members } | ForEach-Object { $packages[$_] } |
    Sort-Object { $_.name }, { [version]($_.version -replace '[-+].*') })

function Get-Heading($Package) {
    $licence = if ($Package.license) { $Package.license }
    elseif ($Package.license_file) { "its own licence, in the file $(Split-Path $Package.license_file -Leaf) of its repository" }
    else { 'no licence declared' }
    "$($Package.name) $($Package.version): $licence"
}

$line = '=' * 80
$text = [System.Text.StringBuilder]::new()
$null = $text.AppendLine('Licence texts of the third-party packages that are built into the VerseTAK programs.')
$without = @()
$files = 0
foreach ($package in $thirdParty) {
    $folder = Split-Path $package.manifest_path
    if (-not (Test-Path -LiteralPath $folder)) { throw "the source of $($package.name) $($package.version) is not on this PC; build VerseTAK first" }
    $licences = @(Get-ChildItem -LiteralPath $folder -File -Force | Where-Object Name -Match '^(LICENSE|LICENCE|COPYING|NOTICE|UNLICENSE)' | Sort-Object Name)
    if (-not $licences -and $package.license_file) { $licences = @(Get-Item -LiteralPath (Join-Path $folder $package.license_file)) }
    if (-not $licences -and $keptTexts.ContainsKey($package.name)) {
        $licences = @(Get-Item -LiteralPath (Join-Path $PSScriptRoot 'licenses' $keptTexts[$package.name]))
    }
    if (-not $licences) { $without += "$($package.name) $($package.version)"; continue }
    $null = $text.AppendLine().AppendLine($line).AppendLine((Get-Heading $package)).AppendLine($line)
    foreach ($licence in $licences) {
        $content = [System.IO.File]::ReadAllText($licence.FullName).ReplaceLineEndings().Trim()
        $null = $text.AppendLine().AppendLine("--- $($licence.Name) ---").AppendLine().AppendLine($content)
        $files++
    }
}
if ($without) {
    throw "no licence text for: $($without -join ', '). Put the text of each into tools\licenses and name it in `$keptTexts in this script"
}

$path = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputPath)
$null = New-Item -ItemType Directory -Force (Split-Path $path)
[System.IO.File]::WriteAllText($path, $text.ToString())
"$($thirdParty.Count) packages, $files licence files"
