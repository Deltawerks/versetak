<#
.SYNOPSIS
    Signs a program file with DeltaWerks LLC's code-signing certificate and checks the result.

.DESCRIPTION
    The certificate is kept by Microsoft (Artifact Signing). This script hands the file to
    Microsoft's SignTool, which asks that service for the signature, and then checks what came
    back: the signature is valid, it carries a timestamp, the signer is DeltaWerks LLC, and the
    certificate names nothing but the company, its city, state and country.

    The file is signed in place, so its bytes change. Sign the program before
    `versetak-cli update-sign` and before the zip is made, and use that one signed file for
    both (DEVELOPING.md, "Releases").

    What it needs, all outside every repository, under -ClientRoot:
      <version>\pkg\      Microsoft's signing client (NuGet package Microsoft.ArtifactSigning.Client,
                          unpacked); the newest version folder is used
      metadata.json       the signing account's address, its name and the certificate profile's name
      dotnet\             optional: a .NET runtime unpacked from Microsoft's zip, used when Windows
                          has none new enough for the signing client
    and this PC signed in to Azure (`az login`) as an account that may sign.

    Every signature counts against the signing account's monthly allowance. A file that already
    carries a valid DeltaWerks LLC signature is left alone.

.PARAMETER File
    The program file to sign.

.PARAMETER ClientRoot
    The folder described above. Default: .versetak-release\signing-client in the user folder.

.PARAMETER CheckOnly
    Sign nothing; only check the signature the file has.

.EXAMPLE
    pwsh tools\Sign-Program.ps1 -File target\release\versetak.exe
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$File,
    [string]$ClientRoot = (Join-Path $env:USERPROFILE '.versetak-release\signing-client'),
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$Signer = 'DeltaWerks LLC'
$TimestampServer = 'http://timestamp.acs.microsoft.com'
# The parts of a name a certificate may show. Anything else (a street, a postal code) stops the script.
$AllowedNameParts = @('CN', 'O', 'L', 'S', 'C')

function Stop-With([string]$message) {
    Write-Host "NOT SIGNED: $message" -ForegroundColor Red
    exit 1
}

# Splits "CN=A, O=B, L=C" into pairs. A value that holds a comma is quoted by Windows.
function Get-NameParts([string]$subject) {
    $parts = [System.Collections.Generic.List[object]]::new()
    foreach ($m in [regex]::Matches($subject, '(?:^|,\s*)([A-Za-z0-9.]+)=("(?:[^"]|"")*"|[^,]*)')) {
        $parts.Add([pscustomobject]@{ Key = $m.Groups[1].Value; Value = $m.Groups[2].Value.Trim('"') })
    }
    return $parts
}

# What the file's signature says. Returns $null when the file is not signed.
function Get-SignatureFacts([string]$path) {
    $s = Get-AuthenticodeSignature -LiteralPath $path
    if ($s.Status -eq 'NotSigned' -or -not $s.SignerCertificate) { return $null }
    $parts = Get-NameParts $s.SignerCertificate.Subject
    [pscustomobject]@{
        Status      = [string]$s.Status
        Subject     = $s.SignerCertificate.Subject
        CommonName  = ($parts | Where-Object Key -eq 'CN' | Select-Object -First 1).Value
        Company     = ($parts | Where-Object Key -eq 'O' | Select-Object -First 1).Value
        ExtraParts  = @($parts | Where-Object { $_.Key -notin $AllowedNameParts } | ForEach-Object Key)
        Timestamped = [bool]$s.TimeStamperCertificate
    }
}

# Why a signature is not acceptable, or $null when it is.
function Test-SignatureFacts($facts) {
    if (-not $facts) { return 'the file carries no signature' }
    if ($facts.Status -ne 'Valid') { return "Windows says the signature is $($facts.Status)" }
    if ($facts.CommonName -ne $Signer -or $facts.Company -ne $Signer) {
        return "the signer is not $Signer"
    }
    if ($facts.ExtraParts.Count) {
        return "the certificate shows more than the company, city, state and country ($($facts.ExtraParts -join ', '))"
    }
    if (-not $facts.Timestamped) { return 'the signature has no timestamp, so it would stop counting in three days' }
    return $null
}

if (-not (Test-Path -LiteralPath $File -PathType Leaf)) { Stop-With "there is no file $File" }
$File = (Resolve-Path -LiteralPath $File).Path

$before = Get-SignatureFacts $File
if ($CheckOnly) {
    $why = Test-SignatureFacts $before
    if ($why) { Stop-With $why }
    Write-Host "Signed by $Signer, timestamped, valid."
    Write-Host "Certificate shows: $($before.Subject)"
    exit 0
}
if ($before -and -not (Test-SignatureFacts $before)) {
    Write-Host "Already signed by $Signer, timestamped, valid. Nothing to do."
    exit 0
}
if ($before) { Stop-With "the file already carries a signature that is not acceptable: $(Test-SignatureFacts $before)" }

# --- the tools ---------------------------------------------------------------------------

$kits = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
$signtool = Get-ChildItem $kits -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' -and $_.Name -notmatch '^10\.0\.20348\.' } |
    Where-Object { [version]$_.Name -ge [version]'10.0.22621.755' } |
    Sort-Object { [version]$_.Name } -Descending |
    ForEach-Object { Join-Path $_.FullName 'x64\signtool.exe' } |
    Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $signtool) { Stop-With "no SignTool 10.0.22621.755 or newer under $kits (it comes with the Windows SDK)" }

$client = Get-ChildItem $ClientRoot -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^\d+(\.\d+)+$' -and (Test-Path (Join-Path $_.FullName 'pkg\bin\x64\Azure.CodeSigning.Dlib.dll')) } |
    Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
if (-not $client) { Stop-With "Microsoft's signing client is not under $ClientRoot" }
$clientBin = Join-Path $client.FullName 'pkg\bin\x64'
$dlib = Join-Path $clientBin 'Azure.CodeSigning.Dlib.dll'
$dlibSignature = Get-AuthenticodeSignature -LiteralPath $dlib
if ($dlibSignature.Status -ne 'Valid' -or $dlibSignature.SignerCertificate.Subject -notmatch '^CN=Microsoft Corporation,') {
    Stop-With "the signing client at $dlib is not a file signed by Microsoft"
}

$metadata = Join-Path $ClientRoot 'metadata.json'
if (-not (Test-Path $metadata)) { Stop-With "there is no $metadata" }

# The signing client says which .NET it wants. Use the one unpacked beside it if there is one.
$wanted = [version](Get-Content (Join-Path $clientBin 'Azure.CodeSigning.Dlib.runtimeconfig.json') -Raw |
    ConvertFrom-Json).runtimeOptions.framework.version
$privateRuntime = Join-Path $ClientRoot 'dotnet'
$runtimeRoots = @($privateRuntime, (Join-Path $env:ProgramFiles 'dotnet')) | Where-Object { Test-Path $_ }
$runtimeRoot = $runtimeRoots | Where-Object {
    Get-ChildItem (Join-Path $_ 'shared\Microsoft.NETCore.App') -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' -and ([version]$_.Name).Major -ge $wanted.Major }
} | Select-Object -First 1
if (-not $runtimeRoot) {
    Stop-With "the signing client needs the .NET $($wanted.Major) runtime, and neither Windows nor $privateRuntime has it"
}

# --- sign --------------------------------------------------------------------------------

$log = Join-Path ([IO.Path]::GetTempPath()) ("versetak-signtool-{0}.log" -f [guid]::NewGuid().ToString('N'))
$previousRoot = $env:DOTNET_ROOT
try {
    if ($runtimeRoot -eq $privateRuntime) { $env:DOTNET_ROOT = $privateRuntime }
    & $signtool sign /v /fd SHA256 /tr $TimestampServer /td SHA256 /dlib $dlib /dmdf $metadata $File *> $log
    $code = $LASTEXITCODE
} finally {
    $env:DOTNET_ROOT = $previousRoot
}
if ($code -ne 0) {
    Write-Host (Get-Content $log -Tail 25 | Out-String)
    Remove-Item $log -ErrorAction SilentlyContinue
    Stop-With "SignTool ended with code $code. If it says the sign-in failed, run 'az login' and try again."
}
Remove-Item $log -ErrorAction SilentlyContinue

# --- check what came back ----------------------------------------------------------------

& $signtool verify /pa /tw $File *> $null
if ($LASTEXITCODE -ne 0) { Stop-With "SignTool's own check of the new signature failed (code $LASTEXITCODE)" }
$after = Get-SignatureFacts $File
$why = Test-SignatureFacts $after
if ($why) { Stop-With "$why. The file was changed; do not release it." }

Write-Host "Signed by $Signer, timestamped, valid."
Write-Host "Certificate shows: $($after.Subject)"
Write-Host ("SHA-256 of the signed file: " + (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLower())
