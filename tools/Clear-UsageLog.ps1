#Requires -Version 7.3
<#
.SYNOPSIS
Removes the usage log's lines that are older than a number of days from VerseTAK's hub.

.DESCRIPTION
For the hub's owner, signed in with gcloud (gcloud auth login). It reads and removes only under /log.
An org's records of its ops, accounts and live ops are never touched. It prints counts and ages, never
a callsign, an id or an op's code. A line's age is the time of its last write, which the hub itself
stamped; "now" is taken from the hub's own answer, so a wrong clock on this PC removes nothing early.
It stops with an error, and says so, when the hub answers with something it does not understand:
a clean-up that quietly does nothing would break what the public texts promise.

.PARAMETER Days
How old a line must be to go. 30 is what the public texts promise.

.PARAMETER Look
Only count what would go. Removes nothing.
#>
param(
    [ValidateRange(7, 3650)] [int]$Days = 30,
    [switch]$Look,
    [string]$Base = 'https://versetak-default-rtdb.firebaseio.com'
)
$ErrorActionPreference = 'Stop'
$pageSize = 500
$mostPages = 400

$token = (& gcloud auth print-access-token 2>$null | Select-Object -First 1)
if (-not $token) { throw 'gcloud gave no sign-in. Sign in with: gcloud auth login' }
$headers = @{ Authorization = "Bearer $token" }

# The lines of one answer, by their ids as the hub spells them: ids differ by upper and lower case.
function Read-Lines([string]$Query) {
    $answer = Invoke-WebRequest -Uri "$Base/log.json?$Query" -Headers $headers -TimeoutSec 60
    $lines = if ([string]::IsNullOrWhiteSpace($answer.Content) -or $answer.Content.Trim() -eq 'null') { @{} } else { $answer.Content | ConvertFrom-Json -AsHashtable }
    if ($lines -isnot [System.Collections.IDictionary]) { throw 'the hub answered with something that is no list of lines' }
    [pscustomobject]@{ Lines = $lines; Date = [string]($answer.Headers['Date'] | Select-Object -First 1) }
}
function Test-Number($value) { $value -is [ValueType] -and $value -isnot [bool] }

# The hub's own time, from the answer to a first small question.
$first = Read-Lines 'orderBy=%22t1%22&limitToFirst=1'
if (-not $first.Date) { throw 'the hub gave no time' }
$now = [DateTimeOffset]::Parse($first.Date, [Globalization.CultureInfo]::InvariantCulture)
$cutoff = $now.AddDays(-$Days).ToUnixTimeMilliseconds()
$oldestAge = $null
foreach ($entry in $first.Lines.GetEnumerator()) {
    if ($entry.Value -is [System.Collections.IDictionary] -and (Test-Number $entry.Value['t1'])) {
        $oldestAge = [Math]::Floor(($now.ToUnixTimeMilliseconds() - [double]$entry.Value['t1']) / 86400000)
    }
}

$found = 0; $removed = 0; $from = $null
$seen = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
foreach ($page in 1..$mostPages) {
    $query = "orderBy=%22t1%22&endAt=$cutoff&limitToFirst=$pageSize" + $(if ($null -ne $from) { "&startAt=$from" } else { '' })
    $lines = (Read-Lines $query).Lines
    if ($lines.Count -eq 0) { break }
    $old = [System.Collections.Generic.List[object]]::new()
    $known = 0
    foreach ($entry in $lines.GetEnumerator()) {
        $id = [string]$entry.Key
        $t1 = if ($entry.Value -is [System.Collections.IDictionary]) { $entry.Value['t1'] } else { $null }
        if ($id -cnotmatch '^[A-Za-z0-9]{20}$' -or -not (Test-Number $t1) -or [double]$t1 -gt $cutoff) { continue }
        if ($seen.Add($id)) { $old.Add([pscustomobject]@{ Id = $id; T1 = [double]$t1 }) } else { $known++ }
    }
    if ($old.Count -eq 0) {
        if ($Look -and $known -eq $lines.Count) {
            if ($lines.Count -lt $pageSize) { break }
            # A full page written in one moment: count every line of that moment, then go on after it.
            foreach ($entry in (Read-Lines "orderBy=%22t1%22&equalTo=$from").Lines.GetEnumerator()) {
                if ([string]$entry.Key -cmatch '^[A-Za-z0-9]{20}$' -and $seen.Add([string]$entry.Key)) { $found++ }
            }
            $from = [long]$from + 1
            continue
        }
        throw "the hub gave $($lines.Count) old lines of which none can be removed: lines without a proper id or time are in the way"
    }
    $found += $old.Count
    if ($Look) {
        # Nothing goes, so the next page starts at the newest time of this one.
        $from = [long](($old | Measure-Object -Property T1 -Maximum).Maximum)
    } else {
        $gone = [System.Collections.Specialized.OrderedDictionary]::new([StringComparer]::Ordinal)
        foreach ($line in $old) { $gone.Add($line.Id, $null) }
        $null = Invoke-WebRequest -Method Patch -Uri "$Base/log.json?print=silent" -Headers $headers -ContentType 'application/json' -Body ($gone | ConvertTo-Json -Compress) -TimeoutSec 60
        $removed += $old.Count
    }
}

"usage log, $(if ($Look) { 'a look only' } else { 'clean-up' }), $($now.ToString('yyyy-MM-dd HH:mm')) UTC by the hub's clock"
"oldest line before: $(if ($null -eq $oldestAge) { 'none, the log is empty' } else { "$oldestAge days old" })"
"lines older than $Days days: $found"
"removed: $removed"
