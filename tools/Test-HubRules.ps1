# Live test of database.rules.json against the deployed VerseTAK hub.
# Signs up three anonymous identities (creator, member, stranger), exercises the accepted and the
# refused side of every rule in throwaway ops, and prints one line per case. The creator ends
# every op at the end, also after a failure. The mark an ended op leaves under /ended is permanent,
# so each run adds a few. A record under /log can be deleted by nobody but the hub's owner, so each run leaves
# some of those as well. Exit code 1 if any case fails.
# Accounts and orgs need signed-up identities: three with an address and a password, which every run uses again. Their
# passwords are random and live only in %USERPROFILE%\.versetak-release\rule-test-accounts.json. The orgs a run makes and the
# accounts' records are removed at the end, also after a failure; the mark a deleted org leaves under /orggone is permanent.
# Tokens, passwords and the web key are never printed.
param(
    [string]$ConfigPath = (Join-Path $PSScriptRoot '..\crates\vt-hub\hub.json')
)
$ErrorActionPreference = 'Stop'
$cfg = Get-Content $ConfigPath -Raw | ConvertFrom-Json
$db = $cfg.database_url.TrimEnd('/')
$key = $cfg.api_key
$project = (Get-Content (Join-Path $PSScriptRoot '..\.firebaserc') -Raw | ConvertFrom-Json).projects.default
if (([uri]$db).Host -notlike "$project-*") { throw "the local config does not point at the project in .firebaserc ($project)" }

# Requests carry the key or a token in the address, so a failure is reported by status only.
# A request that got no answer at all is sent again, twice at most; an answer is never retried.
$script:resent = 0
function Send-Request([string]$Method, [string]$Uri, [string]$Json) {
    $p = @{ Method = $Method; Uri = $Uri; SkipHttpErrorCheck = $true; TimeoutSec = 30 }
    if ($Json) { $p.Body = $Json; $p.ContentType = 'application/json' }
    for ($try = 1; $try -le 3; $try++) {
        try {
            $r = Invoke-WebRequest @p
            return [pscustomobject]@{ Status = [int]$r.StatusCode; Content = $r.Content }
        }
        catch { if ($try -lt 3) { $script:resent++; Start-Sleep -Seconds 1 } }
    }
    [pscustomobject]@{ Status = 0; Content = '' }
}
function New-AnonUser {
    $r = Send-Request Post "https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=$key" '{"returnSecureToken":true}'
    if ($r.Status -ne 200) { throw "anonymous sign-up failed (HTTP $($r.Status))" }
    $u = $r.Content | ConvertFrom-Json
    [pscustomobject]@{ Uid = $u.localId; Token = $u.idToken }
}
function Invoke-Db([string]$Method, [string]$Path, $User, $Body, [string]$Format = '', [string]$Ask = '') {
    $query = @()
    if ($User) { $query += "auth=$([uri]::EscapeDataString($User.Token))" }
    if ($Format) { $query += "format=$Format" }
    if ($Ask) { $query += $Ask }
    $uri = "$db/$Path.json" + $(if ($query) { '?' + ($query -join '&') })
    $json = if ($null -ne $Body) { ConvertTo-Json $Body -Depth 8 -Compress } else { '' }
    Send-Request $Method $uri $json
}

$script:failed = 0
$script:total = 0
function Write-Case([bool]$Ok, [string]$Expect, [string]$Name, [string]$Got) {
    $script:total++
    if (-not $Ok) { $script:failed++ }
    '{0} {1,-6} {2} ({3})' -f $(if ($Ok) { 'PASS' } else { 'FAIL' }), $Expect, $Name, $Got
}
# An expired token is answered with 401 too, so a refusal counts only when the rules gave it.
function Test-Refused($Result) { $Result.Status -in 401, 403 -and $Result.Content -match 'Permission denied' }
function Assert-Case([string]$Name, $Result, [string]$Expect) {
    $refused = Test-Refused $Result
    $ok = if ($Expect -eq 'allow') { $Result.Status -eq 200 } else { $refused }
    Write-Case $ok $Expect $Name "HTTP $($Result.Status)$(if ($refused) { ', permission denied' })"
}
function With($Base, $Extra) { $h = @{} + $Base; foreach ($k in $Extra.Keys) { $h[$k] = $Extra[$k] }; $h }
function Without($Base, [string]$Field) { $h = @{} + $Base; $h.Remove($Field); $h }

$alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
$script:codes = [System.Collections.Generic.List[string]]::new()
# Writes outside a well-formed op path. Nobody can read these back, so the answer is kept with the path.
$script:strays = [System.Collections.Generic.List[object]]::new()
# Every code handed out is remembered, so clean-up also finds an op that a wrong rule let through.
function New-Code {
    $c = -join (1..12 | ForEach-Object { $alphabet[(Get-Random -Maximum 32)] })
    $script:codes.Add($c)
    $c
}

# A usage record's id. Nobody can read or delete a record, so those that the hub took are counted and named at the end.
$script:records = [System.Collections.Generic.List[string]]::new()
$letters = [char[]]'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
function New-Sid([int]$Length = 20) { -join (1..$Length | ForEach-Object { $letters[(Get-Random -Maximum 62)] }) }

$sv = @{ '.sv' = 'timestamp' }
function New-Meta($User, [string]$Shape, $Extra = @{}) { With @{ created = $sv; by = $User.Uid; shape = $Shape } $Extra }
$platoon = @{ kind = 'platoon'; name = '1ST PLATOON'; order = 0 }
$squad = @{ kind = 'squad'; name = 'ALPHA'; order = 0 }

$slow = @{
    handle = 'SIM KESTREL'; lvl = 'up'; hb = 4; st_at = 1797970000000; loco = 'seated'; crew = 'pilot'
    place = @('Stanton', 'Daymar', 'Shubin SAL-2'); ship = 'Aegis Sabre Firebird : SIM KESTREL'; veh = 'spaceship'
    shard = 'pub_test_1_100'; jn = 'Nonce_-1'; in_game = $true; seen = $sv; ver = '0.2.0'
    ct = @{ id = 'c-1'; t = 'Clear the outpost'; g = 'Test Giver'; o = 'Reach the outpost'; n = 3; m = 5; end = 1797970900000 }
    cq = @{ t = 'Guard the relay'; h = 'q'; at = 1797969500000 }
    qt = @{ n = 'Sabre Firebird'; state = 'traveling'; dest = 'Daymar'; eta = 1797970042000 }
    op = 'qnav'; seat = 'Pilot Seat'; arm = $true; gs = 'load'; ld = $true; mm = 'nav'
    inj = @(@{ p = 'Left arm'; s = 'minor'; t = 3; at = 1797970000000 }, @{ p = 'Head'; s = 'severe'; t = 1; at = 1797969000000 })
}
$fast = @{
    hp = 76; o2 = 98; hr = 72; bt = 36.5; rad = 12; food = 80; water = 65; tox = 1; hull = 92; sh = 100; h2 = 55; qf = 40; seen = $sv
    xt = -48; air = $false; atm = 0.3; g = 1.1; sf = @(100, 60, 40, 60); cm = @{ d = 22; n = 0 }; sv = 28; ping = 40
    al = @{ m = 1; h = 1; x = 1; p = 2; w = 1; t = 2; s = 1; c = 2; q = 1; r = 2 }
}

# The brief record: thirteen fields of the slow one, checked alike, and the last name of its place. The full slow record
# above has no id.
$short = @{}
foreach ($f in 'handle', 'lvl', 'hb', 'st_at', 'in_game', 'gs', 'shard', 'jn', 'ship', 'crew', 'loco', 'seen') { $short[$f] = $slow[$f] }
$short.id = 'new'
$short.pl = $slow.place[-1]

# Ending an op is one write on the database root: the op goes with the invites of its party, and its code is marked as used up.
function Stop-Op([string]$Code, $User, $Mark = $true) {
    Invoke-Db Patch '' $User @{ "ops/$Code" = $null; "partyInvites/$Code" = $null; "ended/$Code" = $Mark }
}

# An identity with an address and a password, signed in, or signed up when there is none yet. The passwords are not under
# %LOCALAPPDATA%, which can be a private one for commands started from inside another app. The folder holds other files: only this
# one is read or written.
$passwordFile = Join-Path $env:USERPROFILE '.versetak-release\rule-test-accounts.json'
function Get-Passwords {
    if (-not (Test-Path -LiteralPath $passwordFile)) { return @{} }
    # An error of the reader could quote the file, so it is not shown.
    $kept = try { Get-Content -LiteralPath $passwordFile -Raw | ConvertFrom-Json -AsHashtable } catch { $null }
    if ($kept -isnot [System.Collections.IDictionary] -or @($kept.Values | Where-Object { $_ -isnot [string] -or -not $_ }).Count) {
        throw "The passwords of the three test accounts could not be read: $passwordFile is empty or damaged."
    }
    $kept
}
function New-PasswordUser([string]$Name) {
    $kept = Get-Passwords
    if (-not $kept[$Name]) {
        $kept[$Name] = -join (1..32 | ForEach-Object { $letters[[System.Security.Cryptography.RandomNumberGenerator]::GetInt32(62)] })
        $folder = Split-Path $passwordFile
        if (-not (Test-Path -LiteralPath $folder)) { New-Item -ItemType Directory $folder | Out-Null }
        ConvertTo-Json $kept | Set-Content -LiteralPath $passwordFile
    }
    $body = ConvertTo-Json @{ email = "$($Name)@rules.versetak.invalid"; password = $kept[$Name]; returnSecureToken = $true }
    $r = Send-Request Post "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=$key" $body
    # An address that is not signed up and a wrong password are answered alike; the second then fails to sign up as well.
    if ($r.Status -eq 400) { $r = Send-Request Post "https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=$key" $body }
    if ($r.Status -ne 200) {
        throw "Could not sign in the three test accounts (HTTP $($r.Status)). Check that email and password sign-in is switched on for the hub, and that $passwordFile holds the passwords these accounts were made with; if the file was lost, delete the three accounts named owner@rules.versetak.invalid, officer@rules.versetak.invalid and joiner@rules.versetak.invalid in the Firebase console and run again."
    }
    $u = $r.Content | ConvertFrom-Json
    [pscustomobject]@{ Uid = $u.localId; Token = $u.idToken }
}

$creator = New-AnonUser; $member = New-AnonUser; $stranger = New-AnonUser
$owner = New-PasswordUser 'owner'; $officer = New-PasswordUser 'officer'; $joiner = New-PasswordUser 'joiner'
# Every org a run tries to make, and the ids of those that were there and of those that were deleted
$script:orgs = [System.Collections.Generic.List[object]]::new()
$script:orgsMade = [System.Collections.Generic.HashSet[string]]::new()
$script:orgMarks = [System.Collections.Generic.HashSet[string]]::new()

function Test-Stray([string]$Name, [string]$Path, $Body) {
    $r = Invoke-Db Put $Path $creator $Body
    $script:strays.Add([pscustomobject]@{ Path = $Path; Refused = (Test-Refused $r) })
    Assert-Case $Name $r deny
}
# A value as the hub stores it with a priority beside it
function New-Marked($Value) { @{ '.value' = $Value; '.priority' = 'any text' } }
function Test-Create([string]$Name, $Body, [string]$Expect) {
    Assert-Case $Name (Invoke-Db Patch "ops/$(New-Code)" $creator $Body) $Expect
}
function Test-Unit([string]$Name, [string]$Id, $Unit, [string]$Expect) {
    Test-Create $Name @{ meta = (New-Meta $creator 'company'); 'units/p1' = $platoon; "units/$Id" = $Unit } $Expect
}
function Test-Slow([string]$Name, $Extra, [string]$Expect) {
    Assert-Case "roster: $Name" (Invoke-Db Put "$op/roster/$($member.Uid)" $member (With $slow $Extra)) $Expect
}
function Test-Fast([string]$Name, $Extra, [string]$Expect) {
    Assert-Case "vitals: $Name" (Invoke-Db Put "$op/vitals/$($member.Uid)" $member (With $fast $Extra)) $Expect
}
function Test-Brief([string]$Name, $Extra, [string]$Expect) {
    Assert-Case "brief: $Name" (Invoke-Db Put "$op/brief/$($member.Uid)" $member (With $short $Extra)) $Expect
}
# A claim and its slot in one write, as a page makes them
function New-Key { -join (1..32 | ForEach-Object { 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-'[(Get-Random -Maximum 64)] }) }
function Send-Claim($User, [string]$Key, $Slot, $By = $User, [string]$Path = $op) {
    Invoke-Db Patch $Path $User @{ "claims/$Key" = @{ by = $By.Uid; slot = $Slot }; "slots/$($User.Uid)/$Slot" = $Key }
}
# A player with a board of their own in an op, as SHARE MY STATUS leaves them: their record names the link they joined by, and
# their page made that link and acts for them. One identity stands in for the program and the page.
function Enter-Op($User, [string]$Path) {
    $key = New-Key
    Assert-Case 'player with a board: their record' (Invoke-Db Put "$Path/roster/$($User.Uid)" $User (With $slow @{ jn = "c-$(New-Sid 16)"; jk = $key })) allow
    Assert-Case 'player with a board: their page''s claim' (Send-Claim $User $key '0' $User $Path) allow
    Assert-Case 'player with a board: their page acts for them' (Invoke-Db Put "$Path/pages/$($User.Uid)" $User $User.Uid) allow
}
function Test-Assign([string]$Name, $Value, [string]$Expect) {
    Assert-Case "assign: $Name" (Invoke-Db Put "$op/assign/$($member.Uid)" $creator $Value) $Expect
}

# A usage record made in one write, as the program and the boards make theirs
function Send-Log($User, $Record, [string]$Sid = (New-Sid)) {
    $r = Invoke-Db Put "log/$Sid" $User $Record
    if ($r.Status -eq 200) { $script:records.Add($Sid) }
    $r
}
function Test-Log([string]$Name, $Record, [string]$Expect) { Assert-Case "log: $Name" (Send-Log $member $Record) $Expect }
# A later write into a record that is there
function Test-Turn([string]$Name, [string]$Sid, $Fields, [string]$Expect, $User = $member) {
    Assert-Case "log: $Name" (Invoke-Db Patch "log/$Sid" $User $Fields) $Expect
}

function Invoke-Cases {
    $code = New-Code
    $op = "ops/$code"
    "op under test: $($code.Substring(0,4))-$($code.Substring(4,4))-$($code.Substring(8,4))"

    # Reading
    Assert-Case 'read an op without signing in' (Invoke-Db Get $op $null) deny
    Assert-Case 'list all ops' (Invoke-Db Get 'ops' $creator) deny
    Assert-Case 'read the database root' (Invoke-Db Get '' $creator) deny
    $r = Invoke-Db Get $op $stranger
    Assert-Case 'read a made-up well-formed code' $r allow
    Write-Case ($r.Content.Trim() -eq 'null') check 'a made-up code reads as empty' $r.Content.Trim()
    Assert-Case 'read a code that is too short' (Invoke-Db Get 'ops/ABC' $creator) deny
    Assert-Case 'read a code with a letter outside the alphabet' (Invoke-Db Get 'ops/K7QM2XPA9RTU' $creator) deny
    Assert-Case 'read a lower-case code' (Invoke-Db Get 'ops/k7qm2xpa9rt0' $creator) deny
    Assert-Case 'read a path outside the layout' (Invoke-Db Get "rooms/$code" $creator) deny
    Test-Stray 'write a path outside the layout' "rooms/$code/meta" @{ created = $sv; by = $creator.Uid }

    # Before the op exists
    Assert-Case 'roster write before the op exists' (Invoke-Db Put "$op/roster/$($member.Uid)" $member $slow) deny
    Assert-Case 'vitals write before the op exists' (Invoke-Db Put "$op/vitals/$($member.Uid)" $member $fast) deny
    Assert-Case 'brief write before the op exists' (Invoke-Db Put "$op/brief/$($member.Uid)" $member $short) deny
    Assert-Case 'a claim before the op exists' (Send-Claim $creator (New-Key) '0') deny
    Assert-Case 'a page binds itself before the op exists' (Invoke-Db Put "$op/pages/$($creator.Uid)" $creator $creator.Uid) deny
    Assert-Case 'assign write before the op exists' (Invoke-Db Put "$op/assign/$($member.Uid)" $member @{ role = 'medic' }) deny
    Assert-Case 'op name before the op exists' (Invoke-Db Put "$op/meta/name" $member 'SIM OP') deny
    Assert-Case 'unit before the op exists' (Invoke-Db Put "$op/units/s1" $creator $squad) deny

    # Creating: meta
    $m = New-Meta $creator 'squad'
    Assert-Case 'create without signing in' (Invoke-Db Patch "ops/$(New-Code)" $null @{ meta = $m; 'units/s1' = $squad }) deny
    Test-Stray 'create with a malformed code' 'ops/K7QM2XPA9RTU/meta' $m
    # A unit in the same write also needs meta/by to be the writer, so these three send meta alone.
    Assert-Case 'create with meta alone' (Invoke-Db Put "ops/$(New-Code)/meta" $creator $m) allow
    Assert-Case 'meta alone in someone else''s name' (Invoke-Db Put "ops/$(New-Code)/meta" $creator (New-Meta $member 'squad')) deny
    Assert-Case 'meta alone without by' (Invoke-Db Put "ops/$(New-Code)/meta" $creator (Without $m 'by')) deny
    $new = New-Code
    Assert-Case 'create an op together with its tombstone' (Invoke-Db Patch '' $creator @{ "ops/$new/meta" = $m; "ended/$new" = $true }) deny
    Test-Create 'create in someone else''s name' @{ meta = (New-Meta $member 'squad'); 'units/s1' = $squad } deny
    Test-Create 'create with a made-up time' @{ meta = (With $m @{ created = 123 }); 'units/s1' = $squad } deny
    foreach ($f in 'created', 'by', 'shape') { Test-Create "create without $f" @{ meta = (Without $m $f); 'units/s1' = $squad } deny }
    Test-Create 'create with a made-up shape' @{ meta = (New-Meta $creator 'army'); 'units/s1' = $squad } deny
    Test-Create 'create with an unknown meta field' @{ meta = (With $m @{ note = 'x' }); 'units/s1' = $squad } deny
    Test-Create 'create with an empty op name' @{ meta = (With $m @{ name = '' }); 'units/s1' = $squad } deny
    Test-Create 'create with a 41-character op name' @{ meta = (With $m @{ name = 'N' * 41 }); 'units/s1' = $squad } deny
    Test-Create 'create with a number as op name' @{ meta = (With $m @{ name = 5 }); 'units/s1' = $squad } deny
    Test-Create 'create with an unknown branch' @{ meta = $m; 'units/s1' = $squad; junk = 'x' } deny
    Test-Create 'create a squad op with a 40-character name' @{ meta = (With $m @{ name = 'N' * 40 }); 'units/s1' = $squad } allow
    Test-Create 'create a platoon op' @{ meta = (New-Meta $creator 'platoon'); 'units/p1' = $platoon
        'units/s1' = (With $squad @{ parent = 'p1' }); 'units/s2' = (With $squad @{ name = 'BRAVO'; parent = 'p1'; order = 1 }) } allow

    # Creating: units
    Test-Unit 'unit at its limits (24-character name, 40-character title, order 99)' 's1' @{ kind = 'squad'; name = 'U' * 24; title = 'T' * 40; parent = 'p1'; order = 99 } allow
    foreach ($id in 'p0', 'p7') { Test-Unit "unit id $id" $id $platoon deny }
    foreach ($id in 's0', 's01', 's49', 'x1') { Test-Unit "unit id $id" $id $squad deny }
    Test-Unit 'squad id with kind platoon' 's1' $platoon deny
    Test-Unit 'platoon id with kind squad' 'p2' $squad deny
    Test-Unit 'unit with a made-up kind' 's1' (With $squad @{ kind = 'team' }) deny
    foreach ($f in 'kind', 'name', 'order') { Test-Unit "unit without $f" 's1' (Without $squad $f) deny }
    Test-Unit 'unit with an empty name' 's1' (With $squad @{ name = '' }) deny
    Test-Unit 'unit with a 25-character name' 's1' (With $squad @{ name = 'U' * 25 }) deny
    Test-Unit 'unit with a 41-character title' 's1' (With $squad @{ title = 'T' * 41 }) deny
    foreach ($f in 'name', 'title', 'parent') { Test-Unit "unit with $f as a number" 's1' (With $squad @{ $f = 5 }) deny }
    foreach ($f in 'name', 'title') { Test-Unit "unit with $f as a record" 's1' (With $squad @{ $f = @{ x = 'y' } }) deny }
    Test-Unit 'unit with order -1' 's1' (With $squad @{ order = -1 }) deny
    Test-Unit 'unit with order 100' 's1' (With $squad @{ order = 100 }) deny
    Test-Unit 'unit with order 1.5' 's1' (With $squad @{ order = 1.5 }) deny
    Test-Unit 'unit with order as text' 's1' (With $squad @{ order = '1' }) deny
    Test-Unit 'squad under a platoon that does not exist' 's1' (With $squad @{ parent = 'p2' }) deny
    Test-Unit 'squad under a squad' 's1' (With $squad @{ parent = 's1' }) deny
    Test-Unit 'platoon under a platoon' 'p2' (With $platoon @{ parent = 'p1' }) deny
    Test-Unit 'unit with an unknown field' 's1' (With $squad @{ color = 'red' }) deny

    # Creating: a priority on any part of the request
    $ok = @{ meta = (New-Meta $creator 'platoon'); 'units/p1' = $platoon; 'units/s1' = (With $squad @{ parent = 'p1' }) }
    Test-Create 'create without any priority' $ok allow
    foreach ($f in 'shape', 'by') { Test-Create "create with a priority on meta $f" (With $ok @{ meta = (With $ok.meta @{ $f = (New-Marked $ok.meta[$f]) }) }) deny }
    foreach ($f in 'kind', 'parent', 'order') { Test-Create "create with a priority on unit $f" (With $ok @{ 'units/s1' = (With $ok['units/s1'] @{ $f = (New-Marked $ok['units/s1'][$f]) }) }) deny }
    Test-Create 'create with a priority on meta' (With $ok @{ meta = (With $ok.meta @{ '.priority' = 'any text' }) }) deny
    Test-Create 'create with a priority on a unit' (With $ok @{ 'units/s1' = (With $ok['units/s1'] @{ '.priority' = 'any text' }) }) deny
    Test-Create 'create with a priority on the units branch' (With $ok @{ 'units/.priority' = 'any text' }) deny
    Test-Create 'create with a priority on the op' (With $ok @{ '.priority' = 'any text' }) deny

    # The op the remaining cases use: every unit id there is, except s48
    $body = @{ meta = (New-Meta $creator 'company' @{ name = 'SIM OP' }) }
    1..6 | ForEach-Object { $body["units/p$_"] = @{ kind = 'platoon'; name = "PLATOON $_"; order = $_ - 1 } }
    1..47 | ForEach-Object { $body["units/s$_"] = @{ kind = 'squad'; name = "SQUAD $_"; parent = "p$([math]::Ceiling($_ / 8))"; order = $_ - 1 } }
    Assert-Case 'create a company op with p1 to p6 and s1 to s47' (Invoke-Db Patch $op $creator $body) allow
    Test-Unit 'unit id s48' 's48' (With $squad @{ parent = 'p1' }) allow

    # Meta afterwards
    Assert-Case 'a second meta by a stranger' (Invoke-Db Put "$op/meta" $stranger (New-Meta $stranger 'company')) deny
    Assert-Case 'a second meta by the creator' (Invoke-Db Put "$op/meta" $creator (New-Meta $creator 'company')) deny
    Assert-Case 'change shape' (Invoke-Db Put "$op/meta/shape" $creator 'squad') deny
    Assert-Case 'change by' (Invoke-Db Put "$op/meta/by" $stranger $stranger.Uid) deny
    # Handing the op over: the owner offers it and the offered one takes it. In an op of its own that
    # comes back to its creator, who has to end it.
    $given = New-Code
    $gm = "ops/$given/meta"
    Assert-Case 'create an op with an offer in it' (Invoke-Db Patch "ops/$(New-Code)" $creator @{ meta = (New-Meta $creator 'squad' @{ offer = $member.Uid }); 'units/s1' = $squad }) deny
    Assert-Case 'create an op to hand over' (Invoke-Db Patch "ops/$given" $creator @{ meta = (New-Meta $creator 'squad'); 'units/s1' = $squad }) allow
    $take = @{ by = $member.Uid; offer = $null }
    Assert-Case 'take: without an offer' (Invoke-Db Patch $gm $member $take) deny
    Assert-Case 'offer: by a stranger, to themself' (Invoke-Db Put "$gm/offer" $stranger $stranger.Uid) deny
    Assert-Case 'offer: without signing in' (Invoke-Db Put "$gm/offer" $null $member.Uid) deny
    $malformed = [ordered]@{ 'to empty text' = ''; 'to 129 characters' = 'a' * 129; 'to a character outside the set' = 'some-one'
        'to a text ending in a line break' = "someone`n"; 'to a number' = 5; 'to true' = $true; 'to a record' = @{ x = 'y' }; 'with a priority' = (New-Marked $member.Uid) }
    foreach ($k in $malformed.Keys) { Assert-Case "offer: $k" (Invoke-Db Put "$gm/offer" $creator $malformed[$k]) deny }
    Assert-Case 'offer: to 1 character' (Invoke-Db Put "$gm/offer" $creator 'a') allow
    Assert-Case 'offer: to 128 characters' (Invoke-Db Put "$gm/offer" $creator ('aZ09' * 32)) allow
    Assert-Case 'offer: the owner offers the op to a member' (Invoke-Db Put "$gm/offer" $creator $member.Uid) allow
    Assert-Case 'offer: a stranger changes it' (Invoke-Db Put "$gm/offer" $stranger $stranger.Uid) deny
    Assert-Case 'offer: a stranger removes it' (Invoke-Db Delete "$gm/offer" $stranger) deny
    Assert-Case 'offer: the offered one only removes it' (Invoke-Db Delete "$gm/offer" $member) deny
    Assert-Case 'offer: the owner withdraws it' (Invoke-Db Delete "$gm/offer" $creator) allow
    Assert-Case 'take: a withdrawn offer' (Invoke-Db Patch $gm $member $take) deny
    Assert-Case 'offer: made again' (Invoke-Db Put "$gm/offer" $creator $member.Uid) allow
    Assert-Case 'take: by a stranger' (Invoke-Db Patch $gm $stranger @{ by = $stranger.Uid; offer = $null }) deny
    Assert-Case 'take: by a stranger, for the offered one' (Invoke-Db Patch $gm $stranger $take) deny
    Assert-Case 'take: by the offered one, for a stranger' (Invoke-Db Patch $gm $member @{ by = $stranger.Uid; offer = $null }) deny
    Assert-Case 'take: by the owner, for the offered one' (Invoke-Db Patch $gm $creator $take) deny
    Assert-Case 'take: the owner sets by directly' (Invoke-Db Put "$gm/by" $creator $member.Uid) deny
    Assert-Case 'take: without signing in' (Invoke-Db Patch $gm $null $take) deny
    Assert-Case 'take: the offer stays' (Invoke-Db Put "$gm/by" $member $member.Uid) deny
    Assert-Case 'take: with a new offer' (Invoke-Db Patch $gm $member @{ by = $member.Uid; offer = $stranger.Uid }) deny
    Assert-Case 'take: by removed' (Invoke-Db Patch $gm $member @{ by = $null; offer = $null }) deny
    Assert-Case 'take: with a priority' (Invoke-Db Patch $gm $member @{ by = (New-Marked $member.Uid); offer = $null }) deny
    Assert-Case 'end the op as the offered one' (Stop-Op $given $member) deny
    Assert-Case 'take: by the offered one' (Invoke-Db Patch $gm $member $take) allow
    $r = Invoke-Db Get $gm $stranger
    $got = $r.Content | ConvertFrom-Json -AsHashtable
    Write-Case ($r.Status -eq 200 -and $got.by -eq $member.Uid -and -not $got.ContainsKey('offer')) check 'the op has its new owner and no offer' "HTTP $($r.Status)"
    Assert-Case 'end the op as its old owner' (Stop-Op $given $creator) deny
    Assert-Case 'offer: by the old owner' (Invoke-Db Put "$gm/offer" $creator $creator.Uid) deny
    Assert-Case 'offer: by the new owner' (Invoke-Db Put "$gm/offer" $member $creator.Uid) allow
    Assert-Case 'take: back by the creator' (Invoke-Db Patch $gm $creator @{ by = $creator.Uid; offer = $null }) allow
    $passed = New-Code
    Assert-Case 'create an op for its new owner to end' (Invoke-Db Patch "ops/$passed" $creator @{ meta = (New-Meta $creator 'squad'); 'units/s1' = $squad }) allow
    Assert-Case 'offer it' (Invoke-Db Put "ops/$passed/meta/offer" $creator $member.Uid) allow
    Assert-Case 'take it' (Invoke-Db Patch "ops/$passed/meta" $member $take) allow
    Assert-Case 'end the op as its new owner' (Stop-Op $passed $member) allow
    Assert-Case 'change created' (Invoke-Db Put "$op/meta/created" $creator $sv) deny
    foreach ($f in 'created', 'by', 'shape') { Assert-Case "delete meta $f" (Invoke-Db Delete "$op/meta/$f" $creator) deny }
    Assert-Case 'delete meta on its own' (Invoke-Db Delete "$op/meta" $creator) deny
    Assert-Case 'add an unknown meta field' (Invoke-Db Put "$op/meta/note" $creator 'x') deny
    # Only the op's holder changes its name. The refusals below are the holder's own, so that only the name can be what is wrong.
    Assert-Case 'op name changed by a stranger' (Invoke-Db Patch "$op/meta" $stranger @{ name = 'SIM OTHER' }) deny
    Assert-Case 'op name removed by a stranger' (Invoke-Db Delete "$op/meta/name" $stranger) deny
    Assert-Case 'op name changed by the op''s holder' (Invoke-Db Patch "$op/meta" $creator @{ name = 'N' * 40 }) allow
    Assert-Case 'op name changed to 41 characters' (Invoke-Db Put "$op/meta/name" $creator ('N' * 41)) deny
    Assert-Case 'op name changed to empty text' (Invoke-Db Put "$op/meta/name" $creator '') deny
    Assert-Case 'op name changed without signing in' (Invoke-Db Put "$op/meta/name" $null 'X') deny
    Assert-Case 'op name removed without signing in' (Invoke-Db Delete "$op/meta/name" $null) deny
    Assert-Case 'op name changed to a number' (Invoke-Db Put "$op/meta/name" $creator 5) deny
    Assert-Case 'op name changed to a record' (Invoke-Db Put "$op/meta/name" $creator @{ x = 'y' }) deny
    Assert-Case 'write below the op name' (Invoke-Db Put "$op/meta/name/x" $creator 'y') deny
    Assert-Case 'op name removed by the op''s holder' (Invoke-Db Delete "$op/meta/name" $creator) allow
    Assert-Case 'op name set again' (Invoke-Db Put "$op/meta/name" $creator 'SIM OP') allow

    # Units afterwards
    $late = With $squad @{ parent = 'p1' }
    Assert-Case 'unit added later by the creator' (Invoke-Db Put "$op/units/s48" $creator $late) deny
    Assert-Case 'unit added later by a stranger' (Invoke-Db Put "$op/units/s48" $stranger $late) deny
    Assert-Case 'unit added later together with a new meta' (Invoke-Db Patch $op $creator @{ meta = (New-Meta $creator 'company'); 'units/s48' = $late }) deny
    Assert-Case 'name written into a unit that does not exist' (Invoke-Db Put "$op/units/s48/name" $creator 'X') deny
    Assert-Case 'title written into a unit that does not exist' (Invoke-Db Put "$op/units/s48/title" $creator 'X') deny
    Assert-Case 'change unit kind' (Invoke-Db Patch "$op/units/s1" $creator @{ kind = 'platoon' }) deny
    Assert-Case 'change unit parent' (Invoke-Db Patch "$op/units/s1" $creator @{ parent = 'p2' }) deny
    Assert-Case 'remove unit parent' (Invoke-Db Delete "$op/units/s1/parent" $creator) deny
    Assert-Case 'change unit order' (Invoke-Db Patch "$op/units/s1" $creator @{ order = 5 }) deny
    $whole = @{ kind = 'squad'; name = 'SQUAD 1'; parent = 'p1'; order = 0 }
    Assert-Case 'replace a whole unit with another parent' (Invoke-Db Put "$op/units/s1" $creator (With $whole @{ parent = 'p2' })) deny
    Assert-Case 'replace a whole unit with another order' (Invoke-Db Put "$op/units/s1" $creator (With $whole @{ order = 5 })) deny
    foreach ($p in 'units/s1/name', 'units/p1/name', 'units/s1/title') { Assert-Case "$p changed by a stranger" (Invoke-Db Put "$op/$p" $stranger 'RED') deny }
    Assert-Case 'rename a unit and set its title' (Invoke-Db Patch "$op/units/s1" $creator @{ name = 'U' * 24; title = 'T' * 40 }) allow
    Assert-Case 'rename a platoon' (Invoke-Db Put "$op/units/p1/name" $creator 'RED') allow
    Assert-Case 'rename a unit to 25 characters' (Invoke-Db Put "$op/units/s1/name" $creator ('U' * 25)) deny
    Assert-Case 'rename a unit to empty text' (Invoke-Db Put "$op/units/s1/name" $creator '') deny
    Assert-Case 'rename a unit without signing in' (Invoke-Db Put "$op/units/s1/name" $null 'X') deny
    Assert-Case 'remove a unit name' (Invoke-Db Delete "$op/units/s1/name" $creator) deny
    Assert-Case 'change a title to 41 characters' (Invoke-Db Put "$op/units/s1/title" $creator ('T' * 41)) deny
    Assert-Case 'change a title without signing in' (Invoke-Db Put "$op/units/s1/title" $null 'X') deny
    foreach ($f in 'name', 'title') {
        Assert-Case "change a unit $f to a number" (Invoke-Db Put "$op/units/s1/$f" $creator 5) deny
        Assert-Case "change a unit $f to a record" (Invoke-Db Put "$op/units/s1/$f" $creator @{ x = 'y' }) deny
        Assert-Case "write below a unit $f" (Invoke-Db Put "$op/units/s1/$f/x" $creator 'y') deny
    }
    Assert-Case 'change a title' (Invoke-Db Put "$op/units/s1/title" $creator 'HEAVY WEAPONS') allow
    Assert-Case 'remove a title' (Invoke-Db Delete "$op/units/s1/title" $creator) allow
    Assert-Case 'add an unknown unit field' (Invoke-Db Put "$op/units/s1/color" $creator 'red') deny
    Assert-Case 'delete a unit' (Invoke-Db Delete "$op/units/s1" $creator) deny
    Assert-Case 'delete all units' (Invoke-Db Delete "$op/units" $creator) deny

    # Slow record
    Assert-Case 'roster heartbeat on a missing record' (Invoke-Db Patch "$op/roster/$($member.Uid)" $member @{ seen = $sv }) deny
    Assert-Case 'assign for a uid with no roster' (Invoke-Db Put "$op/assign/$($member.Uid)" $stranger @{ role = 'medic' }) deny
    Assert-Case 'vitals write before the roster record' (Invoke-Db Put "$op/vitals/$($member.Uid)" $member $fast) deny
    Assert-Case 'vitals heartbeat before the roster record' (Invoke-Db Patch "$op/vitals/$($member.Uid)" $member @{ seen = $sv }) deny
    Test-Slow 'full record' @{} allow
    Assert-Case 'roster: minimal record of another uid' (Invoke-Db Put "$op/roster/$($creator.Uid)" $creator @{ handle = '?'; lvl = 'unknown'; seen = $sv }) allow
    Assert-Case 'roster: write for someone else''s uid' (Invoke-Db Put "$op/roster/$($member.Uid)" $stranger $slow) deny
    Assert-Case 'roster: write without signing in' (Invoke-Db Put "$op/roster/$($member.Uid)" $null $slow) deny
    Assert-Case 'roster: delete someone else''s record' (Invoke-Db Delete "$op/roster/$($member.Uid)" $creator) deny
    Assert-Case 'roster: plain text instead of a record' (Invoke-Db Put "$op/roster/$($member.Uid)" $member 'x') deny
    foreach ($f in 'handle', 'lvl', 'seen') {
        Assert-Case "roster: record without $f" (Invoke-Db Put "$op/roster/$($member.Uid)" $member (Without $slow $f)) deny
        Assert-Case "roster: remove $f from the record" (Invoke-Db Patch "$op/roster/$($member.Uid)" $member @{ $f = $null }) deny
    }
    Test-Slow 'unknown field' @{ aUEC = 5 } deny
    Test-Slow 'unknown field pg' @{ pg = 'PageOfTheLink01' } deny
    Test-Slow 'empty handle' @{ handle = '' } deny
    $texts = [ordered]@{ handle = 40; ship = 120; shard = 80; ver = 20 }
    foreach ($f in $texts.Keys) {
        Test-Slow "$f of $($texts[$f]) characters" @{ $f = 'X' * $texts[$f] } allow
        Test-Slow "$f of $($texts[$f] + 1) characters" @{ $f = 'X' * ($texts[$f] + 1) } deny
        Test-Slow "$f as a number" @{ $f = 5 } deny
    }
    $enums = [ordered]@{
        lvl = 'up', 'low', 'crit', 'down', 'dead', 'unknown'
        loco = 'unknown', 'on_foot', 'eva', 'seated'
        crew = 'pilot', 'gunner', 'crew'
        veh = 'spaceship', 'ground', 'gravlev', 'boat'
        op = 'flight', 'combat', 'turret', 'missile', 'scan', 'mining', 'qnav', 'refuel', 'salvage'
        gs = 'menu', 'load'
        mm = 'nav', 'scm', 'stealth'
    }
    foreach ($f in $enums.Keys) {
        foreach ($v in $enums[$f]) { Test-Slow "$f $v" @{ $f = $v } allow }
        Test-Slow "$f with a made-up value" @{ $f = 'zombie' } deny
        Test-Slow "$f as a number" @{ $f = 5 } deny
    }
    Test-Slow 'seat of 1 character' @{ seat = 'S' } allow
    Test-Slow 'seat of 32 characters' @{ seat = 'S' * 32 } allow
    Test-Slow 'seat of 33 characters' @{ seat = 'S' * 33 } deny
    Test-Slow 'empty seat' @{ seat = '' } deny
    Test-Slow 'seat as a number' @{ seat = 5 } deny
    foreach ($f in 'arm', 'ld') {
        Test-Slow "$f true" @{ $f = $true } allow
        Test-Slow "$f false" @{ $f = $false } deny
        Test-Slow "$f as text" @{ $f = 'true' } deny
    }

    # Injuries
    $hurt = $slow.inj[0]
    Test-Slow 'one injury' @{ inj = @($hurt) } allow
    Test-Slow 'four injuries' @{ inj = @($hurt, $hurt, $hurt, $hurt) } allow
    Test-Slow 'a fifth injury' @{ inj = @($hurt, $hurt, $hurt, $hurt, $hurt) } deny
    Test-Slow 'inj as text' @{ inj = 'Head' } deny
    Test-Slow 'inj with a text in it' @{ inj = @('Head') } deny
    Test-Slow 'inj with a named child' @{ inj = @{ head = $hurt } } deny
    foreach ($f in 'p', 's', 't', 'at') { Test-Slow "an injury without $f" @{ inj = @(Without $hurt $f) } deny }
    Test-Slow 'an injury with an unknown field' @{ inj = @(With $hurt @{ note = 'x' }) } deny
    Test-Slow 'inj.p of 24 characters' @{ inj = @(With $hurt @{ p = 'P' * 24 }) } allow
    Test-Slow 'inj.p of 25 characters' @{ inj = @(With $hurt @{ p = 'P' * 25 }) } deny
    Test-Slow 'empty inj.p' @{ inj = @(With $hurt @{ p = '' }) } deny
    Test-Slow 'inj.p as a number' @{ inj = @(With $hurt @{ p = 5 }) } deny
    foreach ($v in 'minor', 'moderate', 'severe') { Test-Slow "inj.s $v" @{ inj = @(With $hurt @{ s = $v }) } allow }
    Test-Slow 'inj.s with a made-up value' @{ inj = @(With $hurt @{ s = 'deadly' }) } deny
    foreach ($v in 1, 2, 3) { Test-Slow "inj.t $v" @{ inj = @(With $hurt @{ t = $v }) } allow }
    foreach ($v in 0, 4, 1.5, '1') { Test-Slow "inj.t $v$(if ($v -is [string]) { ' as text' })" @{ inj = @(With $hurt @{ t = $v }) } deny }
    foreach ($v in -1, 1.5, '1') { Test-Slow "inj.at $v$(if ($v -is [string]) { ' as text' })" @{ inj = @(With $hurt @{ at = $v }) } deny }
    foreach ($v in 0, 5) { Test-Slow "hb $v" @{ hb = $v } allow }
    foreach ($v in 6, -1, 2.5, '3') { Test-Slow "hb $v$(if ($v -is [string]) { ' as text' })" @{ hb = $v } deny }
    Test-Slow 'st_at as text' @{ st_at = '1' } deny
    Test-Slow 'in_game false' @{ in_game = $false } allow
    Test-Slow 'in_game as text' @{ in_game = 'true' } deny
    Test-Slow 'made-up seen time' @{ seen = 5 } deny
    Test-Slow 'eight places of 80 characters' @{ place = @(1..8 | ForEach-Object { 'P' * 80 }) } allow
    Test-Slow 'nine places' @{ place = @(1..9 | ForEach-Object { 'P' }) } deny
    Test-Slow 'a place of 81 characters' @{ place = @('P' * 81) } deny
    Test-Slow 'a place as a number' @{ place = @(5) } deny
    Test-Slow 'place with a named child' @{ place = @{ planet = 'Daymar' } } deny
    Test-Slow 'place as one text' @{ place = 'Daymar' } deny
    Test-Slow 'jn of 8 characters' @{ jn = 'aZ09_-xy' } allow
    Test-Slow 'jn of 32 characters' @{ jn = 'j' * 32 } allow
    Test-Slow 'jn of 7 characters' @{ jn = 'j' * 7 } deny
    Test-Slow 'jn of 33 characters' @{ jn = 'j' * 33 } deny
    Test-Slow 'jn with a character outside the set' @{ jn = 'nonce+nonce' } deny
    Test-Slow 'jn ending in a line break' @{ jn = "noncenonce`n" } deny
    foreach ($v in 'wait', 'notel', 'refused', 'nogame') { Test-Slow "gl $v" @{ gl = $v } allow }
    Test-Slow 'gl with a made-up value' @{ gl = 'zombie' } deny
    Test-Slow 'gl as a number' @{ gl = 5 } deny
    Test-Slow 'ch of 1 character' @{ ch = 'L' } allow
    Test-Slow 'ch of 24 characters' @{ ch = 'C' * 24 } allow
    Test-Slow 'ch with every kind of character allowed' @{ ch = 'Az 09_.-' } allow
    Test-Slow 'empty ch' @{ ch = '' } deny
    Test-Slow 'ch of 25 characters' @{ ch = 'C' * 25 } deny
    Test-Slow 'ch with a slash' @{ ch = 'LIVE/x' } deny
    Test-Slow 'ch ending in a line break' @{ ch = "LIVE`n" } deny
    Test-Slow 'ch as a number' @{ ch = 5 } deny
    Test-Slow 'id new' @{ id = 'new' } allow
    Test-Slow 'id with another text' @{ id = 'old' } deny
    Test-Slow 'id as true' @{ id = $true } deny
    $reasons = @{ gl = 'wait'; ch = 'HOTFIX'; id = 'new' }
    Test-Slow 'gl, ch and id together' $reasons allow
    foreach ($f in 'gl', 'ch', 'id') { Test-Slow "priority on $f" (With $reasons @{ $f = (New-Marked $reasons[$f]) }) deny }

    # Contract
    $ct = $slow.ct
    Test-Slow 'ct with only a title' @{ ct = @{ t = 'x' } } allow
    Test-Slow 'ct without t' @{ ct = (Without $ct 't') } deny
    Test-Slow 'ct with empty t' @{ ct = (With $ct @{ t = '' }) } deny
    Test-Slow 'ct as text' @{ ct = 'x' } deny
    Test-Slow 'ct with an unknown field' @{ ct = (With $ct @{ reward = 5 }) } deny
    $texts = [ordered]@{ t = 100; id = 80; g = 80; o = 160 }
    foreach ($f in $texts.Keys) {
        Test-Slow "ct.$f of $($texts[$f]) characters" @{ ct = (With $ct @{ $f = 'X' * $texts[$f] }) } allow
        Test-Slow "ct.$f of $($texts[$f] + 1) characters" @{ ct = (With $ct @{ $f = 'X' * ($texts[$f] + 1) }) } deny
        Test-Slow "ct.$f as a number" @{ ct = (With $ct @{ $f = 5 }) } deny
    }
    foreach ($f in 'n', 'm') {
        foreach ($v in 0, 99) { Test-Slow "ct.$f $v" @{ ct = (With $ct @{ $f = $v }) } allow }
        foreach ($v in -1, 100, 1.5, '1') { Test-Slow "ct.$f $v$(if ($v -is [string]) { ' as text' })" @{ ct = (With $ct @{ $f = $v }) } deny }
    }
    Test-Slow 'ct.end as text' @{ ct = (With $ct @{ end = '1' }) } deny

    # The contract last quit or failed
    $cq = $slow.cq
    Test-Slow 'cq failed' @{ cq = (With $cq @{ h = 'f' }) } allow
    foreach ($f in 't', 'h', 'at') { Test-Slow "cq without $f" @{ cq = (Without $cq $f) } deny }
    Test-Slow 'cq as text' @{ cq = 'x' } deny
    Test-Slow 'cq with an unknown field' @{ cq = (With $cq @{ id = 'c-1' }) } deny
    Test-Slow 'cq.t of 100 characters' @{ cq = (With $cq @{ t = 'X' * 100 }) } allow
    Test-Slow 'cq.t of 101 characters' @{ cq = (With $cq @{ t = 'X' * 101 }) } deny
    Test-Slow 'cq with empty t' @{ cq = (With $cq @{ t = '' }) } deny
    Test-Slow 'cq.t as a number' @{ cq = (With $cq @{ t = 5 }) } deny
    foreach ($v in '', 'x', 'qf', 'Q', $true) { Test-Slow "cq.h '$v'" @{ cq = (With $cq @{ h = $v }) } deny }
    Test-Slow 'cq.at as text' @{ cq = (With $cq @{ at = '1' }) } deny

    # Quantum travel
    $qt = $slow.qt
    foreach ($v in 'off', 'idle', 'aligning', 'traveling', 'cooldown') { Test-Slow "qt.state $v" @{ qt = @{ n = 'x'; state = $v } } allow }
    Test-Slow 'qt.state with a made-up value' @{ qt = (With $qt @{ state = 'warp' }) } deny
    foreach ($f in 'n', 'state') { Test-Slow "qt without $f" @{ qt = (Without $qt $f) } deny }
    Test-Slow 'qt with empty n' @{ qt = (With $qt @{ n = '' }) } deny
    Test-Slow 'qt as text' @{ qt = 'x' } deny
    Test-Slow 'qt with an unknown field' @{ qt = (With $qt @{ speed = 5 }) } deny
    foreach ($f in 'n', 'dest') {
        Test-Slow "qt.$f of 80 characters" @{ qt = (With $qt @{ $f = 'X' * 80 }) } allow
        Test-Slow "qt.$f of 81 characters" @{ qt = (With $qt @{ $f = 'X' * 81 }) } deny
        Test-Slow "qt.$f as a number" @{ qt = (With $qt @{ $f = 5 }) } deny
    }
    Test-Slow 'qt.eta as text' @{ qt = (With $qt @{ eta = '1' }) } deny

    Test-Slow 'full record again' @{} allow
    foreach ($f in 'ct/t', 'cq/t', 'cq/h', 'cq/at', 'qt/n', 'qt/state') { Assert-Case "roster: remove $f from the record" (Invoke-Db Patch "$op/roster/$($member.Uid)" $member @{ $f = $null }) deny }
    foreach ($f in 'handle', 'lvl', 'seen', 'ct/t', 'cq/t', 'cq/h', 'cq/at', 'qt/n', 'qt/state') { Assert-Case "roster: delete $f at its own path" (Invoke-Db Delete "$op/roster/$($member.Uid)/$f" $member) deny }
    Assert-Case 'roster heartbeat' (Invoke-Db Patch "$op/roster/$($member.Uid)" $member @{ seen = $sv }) allow
    # The program sends what changed: the fields it names are replaced or removed, and the rest stays.
    $own = "$op/roster/$($member.Uid)"
    Assert-Case 'roster: change one field' (Invoke-Db Patch $own $member @{ hb = 2; seen = $sv }) allow
    Assert-Case 'roster: remove one field' (Invoke-Db Patch $own $member @{ ship = $null; seen = $sv }) allow
    Assert-Case 'roster: replace a shorter place' (Invoke-Db Patch $own $member @{ place = @('Stanton'); seen = $sv }) allow
    $r = Invoke-Db Get $own $stranger
    $got = $r.Content | ConvertFrom-Json -AsHashtable
    Write-Case ($r.Status -eq 200 -and $got.hb -eq 2 -and -not $got.ContainsKey('ship') -and $got.place.Count -eq 1 -and $got.handle -eq $slow.handle -and $got.ct.t -eq $slow.ct.t) check 'roster: the changed record keeps its other fields' "HTTP $($r.Status)"
    Assert-Case 'roster: change one field to a wrong value' (Invoke-Db Patch $own $member @{ hb = 6; seen = $sv }) deny
    Assert-Case 'roster heartbeat with a made-up time' (Invoke-Db Patch "$op/roster/$($member.Uid)" $member @{ seen = 5 }) deny
    Assert-Case 'roster heartbeat by someone else' (Invoke-Db Patch "$op/roster/$($member.Uid)" $stranger @{ seen = $sv }) deny

    # Brief record
    $own = "$op/brief/$($member.Uid)"
    Assert-Case 'brief: heartbeat on a missing record' (Invoke-Db Patch $own $member @{ seen = $sv }) deny
    Test-Brief 'full record' @{} allow
    Assert-Case 'brief: minimal record of another uid' (Invoke-Db Put "$op/brief/$($creator.Uid)" $creator @{ handle = '?'; lvl = 'unknown'; seen = $sv }) allow
    Assert-Case 'brief: record of somebody without a slow record' (Invoke-Db Put "$op/brief/$($stranger.Uid)" $stranger $short) deny
    Assert-Case 'brief: write for another member''s uid' (Invoke-Db Put $own $creator $short) deny
    Assert-Case 'brief: write for someone else''s uid by a stranger' (Invoke-Db Put $own $stranger $short) deny
    Assert-Case 'brief: write without signing in' (Invoke-Db Put $own $null $short) deny
    Assert-Case 'brief: delete someone else''s record' (Invoke-Db Delete $own $creator) deny
    Assert-Case 'brief: the whole branch at once' (Invoke-Db Put "$op/brief" $member @{ $member.Uid = $short }) deny
    Assert-Case 'brief: plain text instead of a record' (Invoke-Db Put $own $member 'x') deny
    foreach ($f in 'handle', 'lvl', 'seen') {
        Assert-Case "brief: record without $f" (Invoke-Db Put $own $member (Without $short $f)) deny
        Assert-Case "brief: remove $f from the record" (Invoke-Db Patch $own $member @{ $f = $null }) deny
        Assert-Case "brief: delete $f at its own path" (Invoke-Db Delete "$own/$f" $member) deny
    }
    Test-Brief 'unknown field' @{ aUEC = 5 } deny
    foreach ($f in 'ver', 'veh', 'place') { Test-Brief "$f, which only the slow record has" @{ $f = $slow[$f] } deny }
    Test-Brief 'empty handle' @{ handle = '' } deny
    $texts = [ordered]@{ handle = 40; shard = 80; ship = 120; pl = 80 }
    foreach ($f in $texts.Keys) {
        Test-Brief "$f of $($texts[$f]) characters" @{ $f = 'X' * $texts[$f] } allow
        Test-Brief "$f of $($texts[$f] + 1) characters" @{ $f = 'X' * ($texts[$f] + 1) } deny
        Test-Brief "$f as a number" @{ $f = 5 } deny
    }
    Test-Brief 'pl as a list' @{ pl = @('Stanton', 'Daymar') } deny
    foreach ($f in 'lvl', 'gs', 'crew', 'loco') {
        foreach ($v in $enums[$f]) { Test-Brief "$f $v" @{ $f = $v } allow }
        Test-Brief "$f with a made-up value" @{ $f = 'zombie' } deny
        Test-Brief "$f as a number" @{ $f = 5 } deny
    }
    foreach ($v in 0, 5) { Test-Brief "hb $v" @{ hb = $v } allow }
    foreach ($v in 6, -1, 2.5, '3') { Test-Brief "hb $v$(if ($v -is [string]) { ' as text' })" @{ hb = $v } deny }
    Test-Brief 'st_at as text' @{ st_at = '1' } deny
    Test-Brief 'in_game false' @{ in_game = $false } allow
    Test-Brief 'in_game as text' @{ in_game = 'true' } deny
    Test-Brief 'made-up seen time' @{ seen = 5 } deny
    foreach ($n in 8, 32) { Test-Brief "jn of $n characters" @{ jn = 'j' * $n } allow }
    foreach ($n in 7, 33) { Test-Brief "jn of $n characters" @{ jn = 'j' * $n } deny }
    Test-Brief 'jn with a character outside the set' @{ jn = 'nonce+nonce' } deny
    Test-Brief 'jn ending in a line break' @{ jn = "noncenonce`n" } deny
    Test-Brief 'jn as a number' @{ jn = 5 } deny
    Test-Brief 'id with another text' @{ id = 'old' } deny
    Test-Brief 'id as true' @{ id = $true } deny
    Assert-Case 'brief: record without id' (Invoke-Db Put $own $member (Without $short 'id')) allow
    Test-Brief 'priority on the record' @{ '.priority' = 'any text' } deny
    foreach ($f in 'handle', 'lvl', 'hb', 'st_at', 'in_game', 'gs', 'shard', 'jn', 'id', 'ship', 'crew', 'pl', 'loco') { Test-Brief "priority on $f" @{ $f = (New-Marked $short[$f]) } deny }
    Test-Brief 'full record again' @{} allow
    Assert-Case 'brief: priority alone on seen' (Invoke-Db Put "$own/seen/.priority" $member 'any text') deny
    Assert-Case 'brief: heartbeat' (Invoke-Db Patch $own $member @{ seen = $sv }) allow
    Assert-Case 'brief: change one field' (Invoke-Db Patch $own $member @{ hb = 2; seen = $sv }) allow
    Assert-Case 'brief: remove one field' (Invoke-Db Patch $own $member @{ gs = $null; seen = $sv }) allow
    $r = Invoke-Db Get $own $stranger
    $got = $r.Content | ConvertFrom-Json -AsHashtable
    Write-Case ($r.Status -eq 200 -and $got.Count -eq 13 -and $got.hb -eq 2 -and -not $got.ContainsKey('gs') -and $got.handle -eq $short.handle -and $got.seen -gt 1700000000000) check 'brief: a stranger with the code reads the changed record, which keeps its other fields' "HTTP $($r.Status)"
    Assert-Case 'brief: read without signing in' (Invoke-Db Get $own $null) deny
    Assert-Case 'brief: change one field to a wrong value' (Invoke-Db Patch $own $member @{ hb = 6; seen = $sv }) deny
    Assert-Case 'brief: heartbeat with a made-up time' (Invoke-Db Patch $own $member @{ seen = 5 }) deny
    Assert-Case 'brief: heartbeat by someone else' (Invoke-Db Patch $own $stranger @{ seen = $sv }) deny
    Assert-Case 'brief: removed by its owner' (Invoke-Db Delete $own $member) allow
    Assert-Case 'brief: written again after that' (Invoke-Db Put $own $member $short) allow

    # Fast record
    Assert-Case 'vitals: field without seen on a missing record' (Invoke-Db Patch "$op/vitals/$($member.Uid)" $member @{ hp = 50 }) deny
    # seen is the only required vitals field, so a bare heartbeat is a complete record.
    Assert-Case 'vitals heartbeat on a missing record' (Invoke-Db Patch "$op/vitals/$($member.Uid)" $member @{ seen = $sv }) allow
    Test-Fast 'full record' @{} allow
    Assert-Case 'vitals: record with only seen' (Invoke-Db Put "$op/vitals/$($creator.Uid)" $creator @{ seen = $sv }) allow
    Assert-Case 'vitals: write for someone else''s uid' (Invoke-Db Put "$op/vitals/$($member.Uid)" $stranger $fast) deny
    Assert-Case 'vitals: write without signing in' (Invoke-Db Put "$op/vitals/$($member.Uid)" $null $fast) deny
    Assert-Case 'vitals: delete someone else''s record' (Invoke-Db Delete "$op/vitals/$($member.Uid)" $creator) deny
    Assert-Case 'vitals: record without seen' (Invoke-Db Put "$op/vitals/$($member.Uid)" $member (Without $fast 'seen')) deny
    Assert-Case 'vitals: remove seen from the record' (Invoke-Db Patch "$op/vitals/$($member.Uid)" $member @{ seen = $null }) deny
    Assert-Case 'vitals: delete seen at its own path' (Invoke-Db Delete "$op/vitals/$($member.Uid)/seen" $member) deny
    Test-Fast 'unknown field' @{ aUEC = 5 } deny
    Test-Fast 'made-up seen time' @{ seen = 5 } deny
    foreach ($f in 'hp', 'o2', 'food', 'water', 'hull', 'sh', 'h2', 'qf', 'bt') {
        foreach ($v in 0, 100) { Test-Fast "$f $v" @{ $f = $v } allow }
        foreach ($v in -1, 100.5, '50') { Test-Fast "$f $v$(if ($v -is [string]) { ' as text' })" @{ $f = $v } deny }
    }
    foreach ($v in 0, 300) { Test-Fast "hr $v" @{ hr = $v } allow }
    foreach ($v in -1, 301, 72.5, '72') { Test-Fast "hr $v$(if ($v -is [string]) { ' as text' })" @{ hr = $v } deny }
    foreach ($v in 0.01, 1000000) { Test-Fast "rad $v" @{ rad = $v } allow }
    foreach ($v in 0, -1, 1000001, '5') { Test-Fast "rad $v$(if ($v -is [string]) { ' as text' })" @{ rad = $v } deny }
    foreach ($v in 1, 2, 3) { Test-Fast "tox $v" @{ tox = $v } allow }
    foreach ($v in 0, 4, 1.5, '1') { Test-Fast "tox $v$(if ($v -is [string]) { ' as text' })" @{ tox = $v } deny }
    $wholes = [ordered]@{ xt = -300, 0, 2000; sv = 0, 500; ping = 0, 10, 5000 }
    foreach ($f in $wholes.Keys) { foreach ($v in $wholes[$f]) { Test-Fast "$f $v" @{ $f = $v } allow } }
    foreach ($v in -301, 2001, 20.5, '20') { Test-Fast "xt $v$(if ($v -is [string]) { ' as text' })" @{ xt = $v } deny }
    foreach ($v in -1, 501, 28.5, '28') { Test-Fast "sv $v$(if ($v -is [string]) { ' as text' })" @{ sv = $v } deny }
    foreach ($v in -10, 45, 5010, '40') { Test-Fast "ping $v$(if ($v -is [string]) { ' as text' })" @{ ping = $v } deny }
    foreach ($v in 0, 0.1, 100) { Test-Fast "atm $v" @{ atm = $v } allow }
    foreach ($v in -0.1, 100.1, '1') { Test-Fast "atm $v$(if ($v -is [string]) { ' as text' })" @{ atm = $v } deny }
    foreach ($v in 0, 0.1, 20) { Test-Fast "g $v" @{ g = $v } allow }
    foreach ($v in -0.1, 20.1, '1') { Test-Fast "g $v$(if ($v -is [string]) { ' as text' })" @{ g = $v } deny }
    Test-Fast 'air true' @{ air = $true } deny
    Test-Fast 'air as text' @{ air = 'false' } deny
    Test-Fast 'final approach' @{ drop = @{ landed = $false; alt = 125; speed = 21; vsi = -9; gear = 'lowering'; open = $false } } allow
    Test-Fast 'on the ground' @{ drop = @{ landed = $true; gear = 'down'; open = $true } } allow
    Test-Fast 'no landing flag' @{ drop = @{ open = $true } } deny
    Test-Fast 'bad door' @{ drop = @{ landed = $true; open = 'yes' } } deny
    Test-Fast 'bad gear' @{ drop = @{ landed = $true; gear = 'none' } } deny
    Test-Fast 'bad altitude' @{ drop = @{ landed = $false; alt = -1 } } deny
    Test-Fast 'the lowest and slowest that is read' @{ drop = @{ landed = $false; alt = 1; speed = 0; vsi = -5000 } } allow
    Test-Fast 'the highest and fastest that is read' @{ drop = @{ landed = $false; alt = 65535; speed = 5000; vsi = 5000 } } allow
    foreach ($v in 0, 65536) { Test-Fast "altitude $v" @{ drop = @{ landed = $false; alt = $v } } deny }
    Test-Fast 'speed 5001' @{ drop = @{ landed = $false; speed = 5001 } } deny
    foreach ($v in -5001, 5001) { Test-Fast "vertical speed $v" @{ drop = @{ landed = $false; vsi = $v } } deny }
    Test-Fast 'unknown drop field' @{ drop = @{ landed = $true; ramp = $true } } deny
    Test-Fast 'one shield face' @{ sf = @(0) } allow
    Test-Fast 'two shield faces' @{ sf = @(100, 0) } allow
    Test-Fast 'three shield faces' @{ sf = @(1, 2, 3) } deny
    Test-Fast 'five shield faces' @{ sf = @(1, 2, 3, 4, 5) } deny
    foreach ($v in -1, 101, 50.5, '50') { Test-Fast "a shield face of $v$(if ($v -is [string]) { ' as text' })" @{ sf = @(100, $v) } deny }
    Test-Fast 'sf as a number' @{ sf = 50 } deny
    Test-Fast 'sf with a named child' @{ sf = @{ '0' = 50; front = 50 } } deny
    foreach ($f in 'd', 'n') {
        foreach ($v in 0, 999) { Test-Fast "cm.$f $v" @{ cm = (With $fast.cm @{ $f = $v }) } allow }
        foreach ($v in -1, 1000, 1.5, '1') { Test-Fast "cm.$f $v$(if ($v -is [string]) { ' as text' })" @{ cm = (With $fast.cm @{ $f = $v }) } deny }
        Test-Fast "cm without $f" @{ cm = (Without $fast.cm $f) } deny
    }
    Test-Fast 'cm as a number' @{ cm = 5 } deny
    Test-Fast 'cm with an unknown field' @{ cm = (With $fast.cm @{ x = 1 }) } deny
    foreach ($f in 'm', 'h', 'x') {
        Test-Fast "al.$f alone" @{ al = @{ $f = 1 } } allow
        foreach ($v in 0, 2, '1', $true) { Test-Fast "al.$f $v as $($v.GetType().Name)" @{ al = @{ $f = $v } } deny }
    }
    foreach ($f in 'p', 'w', 't', 's', 'c', 'q', 'r') {
        foreach ($v in 1, 2) { Test-Fast "al.$f $v" @{ al = @{ $f = $v } } allow }
        foreach ($v in 0, 3, 1.5, '1') { Test-Fast "al.$f $v as $($v.GetType().Name)" @{ al = @{ $f = $v } } deny }
    }
    Test-Fast 'an alarm that does not exist' @{ al = @{ m = 1; z = 1 } } deny
    Test-Fast 'al as a number' @{ al = 1 } deny
    Assert-Case 'vitals heartbeat' (Invoke-Db Patch "$op/vitals/$($member.Uid)" $member @{ seen = $sv }) allow
    Assert-Case 'vitals: change one field' (Invoke-Db Patch "$op/vitals/$($member.Uid)" $member @{ hp = 60; seen = $sv }) allow
    Assert-Case 'vitals: remove one field' (Invoke-Db Patch "$op/vitals/$($member.Uid)" $member @{ al = $null; seen = $sv }) allow
    # By design: seen is checked when it is written, so this keeps the old time and the member only looks older.
    Assert-Case 'vitals: change a field without refreshing seen' (Invoke-Db Patch "$op/vitals/$($member.Uid)" $member @{ hp = 50 }) allow
    Assert-Case 'vitals heartbeat with a made-up time' (Invoke-Db Patch "$op/vitals/$($member.Uid)" $member @{ seen = 5 }) deny
    Assert-Case 'vitals heartbeat by someone else' (Invoke-Db Patch "$op/vitals/$($member.Uid)" $stranger @{ seen = $sv }) deny

    # A nonce is claimed once and for good, by whoever claims it for themselves, and an identity has fifty slots for that
    $k0 = New-Key; $k1 = New-Key
    $mine = "$op/slots/$($creator.Uid)"
    Assert-Case 'claim: without signing in' (Invoke-Db Patch $op $null @{ "claims/$k0" = @{ by = $creator.Uid; slot = '0' }; "slots/$($creator.Uid)/0" = $k0 }) deny
    Assert-Case 'claim: without a slot' (Invoke-Db Put "$op/claims/$k0" $creator @{ by = $creator.Uid; slot = '0' }) deny
    Assert-Case 'claim: with a slot that holds another key' (Invoke-Db Patch $op $creator @{ "claims/$k0" = @{ by = $creator.Uid; slot = '0' }; "slots/$($creator.Uid)/0" = $k1 }) deny
    Assert-Case 'claim: for another id' (Send-Claim $creator $k0 '0' $member) deny
    Assert-Case 'claim: a slot written for another identity' (Invoke-Db Put "$op/slots/$($member.Uid)/0" $creator $k0) deny
    Assert-Case 'claim: with the slot in another identity''s place' (Invoke-Db Patch $op $creator @{ "claims/$k0" = @{ by = $creator.Uid; slot = '0' }; "slots/$($member.Uid)/0" = $k0 }) deny
    foreach ($v in '50', '-1', '07', '', 'x') { Assert-Case "claim: slot '$v'" (Invoke-Db Patch $op $creator @{ "claims/$k0" = @{ by = $creator.Uid; slot = $v }; "slots/$($creator.Uid)/$(if ($v) { $v } else { '0' })" = $k0 }) deny }
    Assert-Case 'claim: a number as slot' (Invoke-Db Patch $op $creator @{ "claims/$k0" = @{ by = $creator.Uid; slot = 0 }; "slots/$($creator.Uid)/0" = $k0 }) deny
    foreach ($n in 31, 33) { Assert-Case "claim: a key of $n characters" (Send-Claim $creator ('k' * $n) '0') deny }
    Assert-Case 'claim: a key with a character outside the set' (Send-Claim $creator ('k' * 31 + '+') '0') deny
    foreach ($f in 'by', 'slot') {
        Assert-Case "claim: without $f" (Invoke-Db Patch $op $creator @{ "claims/$k0" = (Without @{ by = $creator.Uid; slot = '0' } $f); "slots/$($creator.Uid)/0" = $k0 }) deny
        $marked = @{ by = $creator.Uid; slot = '0' }; $marked[$f] = New-Marked $marked[$f]
        Assert-Case "claim: a priority on $f" (Invoke-Db Patch $op $creator @{ "claims/$k0" = $marked; "slots/$($creator.Uid)/0" = $k0 }) deny
    }
    Assert-Case 'claim: a priority on it' (Invoke-Db Patch $op $creator @{ "claims/$k0" = @{ by = $creator.Uid; slot = '0'; '.priority' = 'any text' }; "slots/$($creator.Uid)/0" = $k0 }) deny
    Assert-Case 'claim: an unknown field' (Invoke-Db Patch $op $creator @{ "claims/$k0" = @{ by = $creator.Uid; slot = '0'; note = 'x' }; "slots/$($creator.Uid)/0" = $k0 }) deny
    Assert-Case 'claim: just an id' (Invoke-Db Patch $op $creator @{ "claims/$k0" = $creator.Uid; "slots/$($creator.Uid)/0" = $k0 }) deny
    Assert-Case 'claim: with its slot' (Send-Claim $creator $k0 '0') allow
    Assert-Case 'HUD: theme for this join link' (Invoke-Db Put "$op/hudThemes/$k0" $creator 'nova') allow
    Assert-Case 'HUD: show my own row' (Invoke-Db Put "$op/hudSelf/$k0" $creator $true) allow
    Assert-Case 'HUD: hide my own row' (Invoke-Db Put "$op/hudSelf/$k0" $creator $false) allow
    Assert-Case 'HUD: invalid self preference' (Invoke-Db Put "$op/hudSelf/$k0" $creator 'yes') deny
    Assert-Case 'HUD: another player changes my row' (Invoke-Db Put "$op/hudSelf/$k0" $stranger $true) deny
    Assert-Case 'HUD: a new theme' (Invoke-Db Put "$op/hudThemes/$k0" $creator 'ember') allow
    Assert-Case 'HUD: unknown theme' (Invoke-Db Put "$op/hudThemes/$k0" $creator 'other') deny
    Assert-Case 'HUD: a priority on the theme' (Invoke-Db Put "$op/hudThemes/$k0" $creator (New-Marked 'ember')) deny
    Assert-Case 'HUD: a priority on the own row' (Invoke-Db Put "$op/hudSelf/$k0" $creator (New-Marked $true)) deny
    Assert-Case 'HUD: unclaimed link' (Invoke-Db Put "$op/hudThemes/$k1" $creator 'night') deny
    Assert-Case 'HUD: someone else changes the theme' (Invoke-Db Put "$op/hudThemes/$k0" $stranger 'ice') deny
    Assert-Case 'HUD: someone else removes the theme' (Invoke-Db Delete "$op/hudThemes/$k0" $stranger) deny
    Assert-Case 'claim: a second one on a used slot' (Send-Claim $creator $k1 '0') deny
    Assert-Case 'claim: a second one that names the used slot' (Invoke-Db Put "$op/claims/$k1" $creator @{ by = $creator.Uid; slot = '0' }) deny
    Assert-Case 'claim: the same key by a stranger' (Send-Claim $stranger $k0 '0') deny
    Assert-Case 'claim: the same key by its page, with another slot' (Send-Claim $creator $k0 '1') deny
    Assert-Case 'claim: changed by its page' (Invoke-Db Patch "$op/claims/$k0" $creator @{ slot = '1' }) deny
    Assert-Case 'claim: removed by its page' (Invoke-Db Delete "$op/claims/$k0" $creator) deny
    Assert-Case 'claim: removed by a stranger' (Invoke-Db Delete "$op/claims/$k0" $stranger) deny
    Assert-Case 'claim: a part of it removed by its page' (Invoke-Db Delete "$op/claims/$k0/slot" $creator) deny
    Assert-Case 'claim: a child below it' (Invoke-Db Put "$op/claims/$k0/by/x" $creator $creator.Uid) deny
    Assert-Case 'claim: a priority alone' (Invoke-Db Put "$op/claims/$k0/.priority" $creator 'any text') deny
    Assert-Case 'slot: changed' (Invoke-Db Put "$mine/0" $creator $k1) deny
    Assert-Case 'slot: removed' (Invoke-Db Delete "$mine/0" $creator) deny
    Assert-Case 'slot: removed together with its claim' (Invoke-Db Patch $op $creator @{ "claims/$k0" = $null; "slots/$($creator.Uid)/0" = $null }) deny
    $malformed = [ordered]@{ 'a number' = 5; 'true' = $true; 'a short key' = 'k' * 31; 'a record' = @{ x = $k1 }; 'a priority' = (New-Marked $k1) }
    foreach ($k in $malformed.Keys) { Assert-Case "slot: with $k" (Invoke-Db Put "$mine/1" $creator $malformed[$k]) deny }
    Assert-Case 'claim: through the branch' (Invoke-Db Patch $op $creator @{ claims = @{ $k1 = @{ by = $creator.Uid; slot = '1' } }; "slots/$($creator.Uid)/1" = $k1 }) deny
    Assert-Case 'slot: through the branch' (Invoke-Db Put $mine $creator @{ '1' = $k1 }) deny
    Assert-Case 'slot: through all slots' (Invoke-Db Put "$op/slots" $creator @{ $creator.Uid = @{ '1' = $k1 } }) deny
    Assert-Case 'claim: the whole branch removed' (Invoke-Db Delete "$op/claims" $creator) deny
    Assert-Case 'slot: the whole branch removed' (Invoke-Db Delete "$op/slots" $creator) deny
    $r = Invoke-Db Get "$op/claims/$k0" $stranger
    Write-Case ($r.Status -eq 200 -and ($r.Content | ConvertFrom-Json).by -eq $creator.Uid) check 'claim: everyone in the op reads whose it is' "HTTP $($r.Status)"
    # All the other slots in one write, as a program of somebody's own would try it
    $many = @{}
    1..49 | ForEach-Object { $k = New-Key; $many["claims/$k"] = @{ by = $creator.Uid; slot = "$_" }; $many["slots/$($creator.Uid)/$_"] = $k }
    $extra = New-Key
    Assert-Case 'claim: fifty more in one write, two on one slot' (Invoke-Db Patch $op $creator (With $many @{ "claims/$extra" = @{ by = $creator.Uid; slot = '49' } })) deny
    Assert-Case 'claim: the other forty-nine in one write' (Invoke-Db Patch $op $creator $many) allow
    foreach ($v in '0', '49', '50') { Assert-Case "claim: a fifty-first, on slot $v" (Send-Claim $creator (New-Key) $v) deny }
    Assert-Case 'claim: another identity has its own slots' (Send-Claim $stranger (New-Key) '0') allow

    # A page says which player it acts for: the creator's page for the member, and nobody else says it
    $page = "$op/pages/$($creator.Uid)"
    Assert-Case 'page: bound to a player with a record' (Invoke-Db Put $page $creator $member.Uid) allow
    Assert-Case 'page: bound to another player' (Invoke-Db Put $page $creator $creator.Uid) allow
    Assert-Case 'page: bound to the first one again' (Invoke-Db Put $page $creator $member.Uid) allow
    Assert-Case 'page: bound to an id without a record' (Invoke-Db Put $page $creator $stranger.Uid) deny
    Assert-Case 'page: bound by another identity' (Invoke-Db Put $page $stranger $member.Uid) deny
    Assert-Case 'page: bound by the player it names' (Invoke-Db Put $page $member $member.Uid) deny
    Assert-Case 'page: bound without signing in' (Invoke-Db Put $page $null $member.Uid) deny
    Assert-Case 'page: a new entry for someone else' (Invoke-Db Put "$op/pages/$($member.Uid)" $creator $member.Uid) deny
    Assert-Case 'page: the whole branch at once' (Invoke-Db Put "$op/pages" $creator @{ $creator.Uid = $member.Uid }) deny
    $malformed = [ordered]@{ 'empty text' = ''; '129 characters' = 'a' * 129; 'a character outside the set' = 'some-one'
        'a number' = 5; 'true' = $true; 'a record' = @{ x = $member.Uid }; 'a priority' = (New-Marked $member.Uid) }
    foreach ($k in $malformed.Keys) { Assert-Case "page: bound with $k" (Invoke-Db Put $page $creator $malformed[$k]) deny }
    Assert-Case 'page: a child below it' (Invoke-Db Put "$page/x" $creator $member.Uid) deny
    Assert-Case 'page: a priority alone' (Invoke-Db Put "$page/.priority" $creator 'any text') deny
    $r = Invoke-Db Get $page $stranger
    Write-Case ($r.Status -eq 200 -and ($r.Content | ConvertFrom-Json) -eq $member.Uid) check 'page: everyone in the op reads whom it acts for' "HTTP $($r.Status)"
    Assert-Case 'page: removed by a stranger' (Invoke-Db Delete $page $stranger) deny
    Assert-Case 'page: removed by the player it names' (Invoke-Db Delete $page $member) deny
    Assert-Case 'page: removed by the page' (Invoke-Db Delete $page $creator) allow
    Assert-Case 'page: bound again after that' (Invoke-Db Put $page $creator $member.Uid) allow

    # Assignments
    Assert-Case 'assign: a stranger cannot set roles, leads or squads' (Invoke-Db Put "$op/assign/$($member.Uid)" $stranger @{ unit = 's1'; role = 'pilot'; lead = 'platoon' }) deny
    Test-Assign 'the op owner needs more than a page pin to edit a role' @{ role = 'pilot' } deny
    Test-Slow 'join claim reported by the program' @{ jn = 'c-1234567890ABCDEF'; jk = $k0 } allow
    $claimed = @{ jn = 'c-1234567890ABCDEF'; jk = $k0 }
    foreach ($n in 31, 33) { Test-Slow "a claim key of $n characters" (With $claimed @{ jk = 'k' * $n }) deny }
    Test-Slow 'a claim key with a character outside the set' (With $claimed @{ jk = 'k' * 31 + '+' }) deny
    Test-Slow 'a claim key that is a number' (With $claimed @{ jk = 5 }) deny
    Test-Slow 'a claim key without a link' (With $claimed @{ jn = $null }) deny
    foreach ($v in 'Nonce_-1', 'c-1234567890ABCDE', 'c-1234567890ABCDEFG', 'c-1234567890ABCDE_') { Test-Slow "a claim key beside the link $v, which no board made" (With $claimed @{ jn = $v }) deny }
    $roles = 'member', 'medic', 'marine', 'heavy', 'sniper', 'pilot', 'copilot', 'gunner', 'engineer', 'miner', 'salvager'
    foreach ($v in $roles) { Test-Assign "role $v" @{ role = $v } allow }
    Test-Assign 'role with a made-up value' @{ role = 'boss' } deny
    Test-Assign 'role leader, which is a lead' @{ role = 'leader' } deny
    Test-Assign 'role co-pilot with a hyphen' @{ role = 'co-pilot' } deny
    Assert-Case 'assign: own role cleared before checking lead changes' (Invoke-Db Delete "$op/assign/$($member.Uid)/role" $creator) allow
    foreach ($v in 'squad', 'platoon', 'company') { Test-Assign "lead $v" @{ lead = $v } allow }
    Test-Assign 'lead with a made-up value' @{ lead = 'fleet' } deny
    Test-Assign 'unit alone' @{ unit = 's47' } allow
    Test-Assign 'a squad that does not exist' @{ unit = 's48' } deny
    Test-Assign 'a platoon as unit' @{ unit = 'p1' } deny
    Test-Assign 'a malformed unit id' @{ unit = 'alpha' } deny
    Test-Assign 'unknown field' @{ unit = 's1'; note = 'x' } deny
    Test-Assign 'plain text instead of a record' 's1' deny
    Assert-Case 'assign: write without signing in' (Invoke-Db Put "$op/assign/$($member.Uid)" $null @{ role = 'medic' }) deny
    Assert-Case 'assign: change one field' (Invoke-Db Patch "$op/assign/$($member.Uid)" $creator @{ role = 'medic' }) allow
    Assert-Case 'assign: write below a field' (Invoke-Db Put "$op/assign/$($member.Uid)/role/x" $stranger 'y') deny
    Assert-Case 'assign: delete without signing in' (Invoke-Db Delete "$op/assign/$($member.Uid)" $null) deny
    Assert-Case 'assign: stranger cannot clear a role' (Invoke-Db Delete "$op/assign/$($member.Uid)" $stranger) deny
    Assert-Case 'assign: clear own role' (Invoke-Db Delete "$op/assign/$($member.Uid)/role" $creator) allow
    Assert-Case 'assign: owner clears the squad' (Invoke-Db Delete "$op/assign/$($member.Uid)" $creator) allow
    Test-Assign 'set again after the delete' @{ unit = 's2' } allow

    Invoke-LeadCases

    # A node can carry a priority beside its value; it is not part of the contract
    $u = $member.Uid
    $pri = @{ '.priority' = 'any text' }
    Assert-Case 'priority on an op name' (Invoke-Db Put "$op/meta/name" $creator (With $pri @{ '.value' = 'SIM OP' })) deny
    Assert-Case 'priority on a unit name' (Invoke-Db Put "$op/units/s1/name" $creator (With $pri @{ '.value' = 'ALPHA' })) deny
    Assert-Case 'priority alone on a unit name' (Invoke-Db Put "$op/units/s1/name/.priority" $creator 'any text') deny
    Assert-Case 'priority on a unit title' (Invoke-Db Put "$op/units/s1/title" $creator (With $pri @{ '.value' = 'HEAVY' })) deny
    Assert-Case 'priority on an assign entry' (Invoke-Db Put "$op/assign/$u" $stranger (With $pri @{ unit = 's2' })) deny
    foreach ($f in @{ unit = 's2' }, @{ role = 'medic' }, @{ lead = 'platoon' }) {
        $k = @($f.Keys)[0]
        Assert-Case "priority on assign $k" (Invoke-Db Put "$op/assign/$u/$k" $stranger (With $pri @{ '.value' = $f[$k] })) deny
    }
    Assert-Case 'priority on own roster record' (Invoke-Db Put "$op/roster/$u" $member (With $slow $pri)) deny
    Assert-Case 'priority on own vitals record' (Invoke-Db Put "$op/vitals/$u" $member (With $fast $pri)) deny
    Test-Slow 'full record without a priority' @{} allow
    foreach ($f in 'handle', 'lvl', 'hb', 'st_at', 'loco', 'crew', 'ship', 'veh', 'shard', 'jn', 'in_game', 'ver', 'op', 'seat', 'arm', 'gs', 'ld', 'mm') { Test-Slow "priority on $f" @{ $f = (New-Marked $slow[$f]) } deny }
    foreach ($g in 'ct', 'cq', 'qt') {
        Test-Slow "priority on $g" @{ $g = (With $slow[$g] $pri) } deny
        foreach ($f in $slow[$g].Keys) { Test-Slow "priority on $g.$f" @{ $g = (With $slow[$g] @{ $f = (New-Marked $slow[$g][$f]) }) } deny }
    }
    Test-Slow 'place as a record without a priority' @{ place = @{ '0' = 'Daymar' } } allow
    Test-Slow 'priority on place' @{ place = @{ '0' = 'Daymar'; '.priority' = 'any text' } } deny
    Test-Slow 'priority on place.0' @{ place = @{ '0' = (New-Marked 'Daymar') } } deny
    Test-Slow 'priority on an injury' @{ inj = @(With $slow.inj[0] $pri) } deny
    Test-Slow 'priority on inj' @{ inj = (With @{ '0' = $slow.inj[0] } $pri) } deny
    foreach ($f in $slow.inj[0].Keys) { Test-Slow "priority on inj.0.$f" @{ inj = @(With $slow.inj[0] @{ $f = (New-Marked $slow.inj[0][$f]) }) } deny }
    Test-Slow 'full record once more' @{} allow
    Test-Fast 'full record without a priority' @{} allow
    $groups = 'cm', 'al'
    foreach ($f in $fast.Keys) { if ($f -notin (@('seen', 'sf') + $groups)) { Test-Fast "priority on $f" @{ $f = (New-Marked $fast[$f]) } deny } }
    foreach ($g in $groups) {
        Test-Fast "priority on $g" @{ $g = (With $fast[$g] $pri) } deny
        foreach ($f in $fast[$g].Keys) { Test-Fast "priority on $g.$f" @{ $g = (With $fast[$g] @{ $f = (New-Marked $fast[$g][$f]) }) } deny }
    }
    Test-Fast 'priority on sf' @{ sf = (With @{ '0' = 50 } $pri) } deny
    Test-Fast 'priority on sf.0' @{ sf = @{ '0' = (New-Marked 50) } } deny
    foreach ($p in 'roster', 'vitals') { Assert-Case "$($p): priority alone on seen" (Invoke-Db Put "$op/$p/$u/seen/.priority" $member 'any text') deny }
    Assert-Case 'priority alone on a whole unit' (Invoke-Db Put "$op/units/s1/.priority" $creator 'any text') deny
    Assert-Case 'priority alone on meta' (Invoke-Db Put "$op/meta/.priority" $creator 'any text') deny
    $r = Invoke-Db Get $op $stranger $null 'export'
    Write-Case ($r.Status -eq 200 -and $r.Content -notmatch '"\.priority"') check 'no priority is stored anywhere in the op' "HTTP $($r.Status)"

    # One refused path refuses the whole write
    Assert-Case 'own roster and someone else''s vitals in one write' (Invoke-Db Patch $op $member @{ "roster/$u" = $slow; "vitals/$($creator.Uid)" = $fast }) deny
    Assert-Case 'delete meta and units as the creator' (Invoke-Db Patch $op $creator @{ meta = $null; units = $null }) deny

    # What a reader gets
    $r = Invoke-Db Get $op $stranger
    Assert-Case 'a stranger with the code reads the op' $r allow
    $got = $r.Content | ConvertFrom-Json -AsHashtable
    $ok = $r.Status -eq 200 -and $got.units.Count -eq 53 -and $got.roster[$member.Uid].seen -gt 1700000000000 -and
        $got.roster[$member.Uid].place.Count -eq 3 -and $got.vitals[$member.Uid].seen -gt 1700000000000 -and $got.assign[$member.Uid].unit -eq 's2'
    Write-Case $ok check 'read-back holds 53 units, both records with server-set times and the assignment' 'compared'
    Assert-Case 'unknown branch in the op' (Invoke-Db Put "$op/junk" $creator 'x') deny

    # The usage log: a record of one session, which only the account in its `u` writes and nobody reads
    $board = @{ u = $member.Uid; k = 'b'; op = $code; v = 'web'; t0 = $sv; t1 = $sv; rx = 100 }
    $program = With $board @{ k = 'p'; n = 'SIM KESTREL'; v = '0.2.6'; tx = 50 }
    $b = New-Sid
    $p = New-Sid
    Assert-Case 'log: make a board''s record' (Send-Log $member $board $b) allow
    Assert-Case 'log: make a program''s record, with a callsign and the bytes sent' (Send-Log $member $program $p) allow
    Test-Log 'make an overlay''s record, with the player of its link' (With $board @{ k = 'o'; m = $member.Uid }) allow
    Test-Log 'the longest player, version and callsign, and the highest counts' (With $program @{ n = 'x' * 40; v = 'x' * 20; rx = 1000000000000; tx = 1000000000000 }) allow
    Test-Log 'the longest player on a board''s record, and nothing received' (With $board @{ m = 'x' * 128; rx = 0 }) allow
    Assert-Case 'log: make a record without signing in' (Send-Log $null $board) deny
    Assert-Case 'log: make a record in someone else''s name' (Send-Log $stranger $board) deny

    Assert-Case 'log: read a record as its writer' (Invoke-Db Get "log/$b" $member) deny
    Assert-Case 'log: read a record as someone else' (Invoke-Db Get "log/$b" $stranger) deny
    Assert-Case 'log: read one field as its writer' (Invoke-Db Get "log/$b/rx" $member) deny
    Assert-Case 'log: list all records' (Invoke-Db Get 'log' $member) deny
    Assert-Case 'log: ask for the records by their last update' (Invoke-Db Get 'log' $member $null '' 'orderBy=%22t1%22&limitToLast=1') deny
    Assert-Case 'log: list only the ids of the records' (Invoke-Db Get 'log' $member $null '' 'shallow=true') deny
    Assert-Case 'log: list all records without signing in' (Invoke-Db Get 'log' $null) deny

    foreach ($f in 'u', 'k', 'op', 'v', 't0', 't1', 'rx') { Test-Log "without $f" (Without $board $f) deny }
    $bad = [ordered]@{
        'an unknown field' = @{ note = 'x' }
        'k as another letter' = @{ k = 'x' }; 'k as a number' = @{ k = 1 }; 'k empty' = @{ k = '' }
        'an op that does not exist' = @{ op = (New-Code) }; 'a malformed op code' = @{ op = 'ABC' }; 'an op that is a number' = @{ op = 5 }
        'a callsign on a board''s record' = @{ n = 'SIM KESTREL' }; 'bytes sent on a board''s record' = @{ tx = 1 }
        'a callsign on an overlay''s record' = @{ k = 'o'; n = 'SIM KESTREL' }; 'bytes sent on an overlay''s record' = @{ k = 'o'; tx = 1 }
        'an empty player' = @{ m = '' }; 'a player over 128' = @{ m = 'x' * 129 }; 'a player with a sign' = @{ m = 'a-b' }; 'a player that is a number' = @{ m = 5 }
        'an empty version' = @{ v = '' }; 'a version over 20' = @{ v = 'x' * 21 }; 'a version that is a number' = @{ v = 2 }
        'a start that is not the server''s time' = @{ t0 = 1797970000000 }; 'an update that is not the server''s time' = @{ t1 = 1797970000000 }
        'bytes received below 0' = @{ rx = -1 }; 'bytes received as a fraction' = @{ rx = 1.5 }; 'bytes received as text' = @{ rx = '100' }; 'bytes received over the limit' = @{ rx = 1000000000001 }
    }
    foreach ($name in $bad.Keys) { Test-Log $name (With $board $bad[$name]) deny }
    $bad = [ordered]@{
        'a player on a program''s record' = @{ m = $member.Uid }
        'an empty callsign' = @{ n = '' }; 'a callsign over 40' = @{ n = 'x' * 41 }; 'a callsign that is a number' = @{ n = 5 }
        'bytes sent below 0' = @{ tx = -1 }; 'bytes sent as a fraction' = @{ tx = 1.5 }; 'bytes sent as text' = @{ tx = '50' }; 'bytes sent over the limit' = @{ tx = 1000000000001 }
    }
    foreach ($name in $bad.Keys) { Test-Log $name (With $program $bad[$name]) deny }
    foreach ($bad in @{ n = 'of 19'; id = (New-Sid 19) }, @{ n = 'of 21'; id = (New-Sid 21) }, @{ n = 'with a minus sign'; id = "$(New-Sid 19)-" }, @{ n = 'with an underscore'; id = "$(New-Sid 19)_" }) {
        Assert-Case "log: an id $($bad.n)" (Send-Log $member $board $bad.id) deny
    }

    Test-Log 'priority on a record' (With $board $pri) deny
    foreach ($f in 'u', 'k', 'op', 'v', 't0', 't1', 'rx') { Test-Log "priority on $f" (With $board @{ $f = (New-Marked $board[$f]) }) deny }
    Test-Log 'priority on m' (With $board @{ m = (New-Marked $member.Uid) }) deny
    foreach ($f in 'n', 'tx') { Test-Log "priority on $f" (With $program @{ $f = (New-Marked $program[$f]) }) deny }
    # Each with the server's time in t1, so that the priority alone can be what is refused
    Test-Turn 'a later write with a priority on the record' $b @{ t1 = $sv; '.priority' = 'any text' } deny
    Test-Turn 'a later write with a priority on t0' $b @{ t1 = $sv; 't0/.priority' = 'any text' } deny
    Test-Turn 'a later write with a priority on t1' $b @{ t1 = (New-Marked $sv) } deny

    Test-Turn 'a later write, with more received' $b @{ t1 = $sv; rx = 200 } allow
    Test-Turn 'a later write, with nothing more received' $b @{ t1 = $sv; rx = 200 } allow
    Test-Turn 'a program''s later write' $p @{ t1 = $sv; rx = 200; tx = 60 } allow
    Test-Turn 'a callsign added to a board''s record' $b @{ n = 'SIM KESTREL'; t1 = $sv } deny
    Test-Turn 'bytes sent added to a board''s record' $b @{ tx = 1; t1 = $sv } deny
    Test-Turn 'a player added to a program''s record' $p @{ m = $member.Uid; t1 = $sv } deny
    Test-Turn 'a player with a sign added to a board''s record' $b @{ m = 'a-b'; t1 = $sv } deny
    Test-Turn 'a player added to a board''s record' $b @{ m = $member.Uid; t1 = $sv } allow
    Test-Turn 'the same player once more' $b @{ m = $member.Uid; t1 = $sv } allow
    Test-Turn 'a player that changes' $b @{ m = $stranger.Uid; t1 = $sv } deny
    Test-Turn 'a player removed' $b @{ m = $null; t1 = $sv } deny
    Test-Turn 'bytes received that go down' $b @{ t1 = $sv; rx = 199 } deny
    Test-Turn 'bytes sent that go down' $p @{ t1 = $sv; rx = 200; tx = 59 } deny
    Test-Turn 'a later write without the time of it' $b @{ rx = 300 } deny
    Test-Turn 'a later write with a time that is not the server''s' $b @{ t1 = 1797970000000; rx = 300 } deny
    Test-Turn 'a start that changes to the server''s time' $b @{ t0 = $sv; t1 = $sv } deny
    Test-Turn 'a start that changes to another time' $b @{ t0 = 1797970000000; t1 = $sv } deny
    Test-Turn 'a kind that changes' $b @{ k = 'o'; t1 = $sv } deny
    # Another op that exists, so that only the change can be what is refused
    $other = New-Code
    Assert-Case 'log: another op to change to' (Invoke-Db Patch "ops/$other" $creator @{ meta = (New-Meta $creator 'squad'); 'units/s1' = $squad }) allow
    Test-Turn 'an op that changes' $b @{ op = $other; t1 = $sv } deny
    Test-Turn 'an unknown field in a later write' $b @{ note = 'x'; t1 = $sv } deny
    Test-Turn 'a required field removed in a later write' $b @{ rx = $null; t1 = $sv } deny
    Test-Turn 'the bytes sent removed in a later write' $p @{ tx = $null; t1 = $sv } deny
    Test-Turn 'a later write by a second account' $b @{ t1 = $sv; rx = 300 } deny $stranger
    Test-Turn 'a later write without signing in' $b @{ t1 = $sv; rx = 300 } deny $null
    Test-Turn 'a record taken over by a second account' $b @{ u = $stranger.Uid; t1 = $sv } deny $stranger
    Test-Turn 'a record given to a second account' $b @{ u = $stranger.Uid; t1 = $sv } deny
    Assert-Case 'log: a record overwritten by a second account' (Send-Log $stranger (With $board @{ u = $stranger.Uid; rx = 300 }) $b) deny
    Assert-Case 'log: delete a record as its writer' (Invoke-Db Delete "log/$b" $member) deny
    Assert-Case 'log: delete a record as someone else' (Invoke-Db Delete "log/$b" $stranger) deny
    Assert-Case 'log: delete one field as its writer' (Invoke-Db Delete "log/$b/rx" $member) deny
    Assert-Case 'log: delete the whole log' (Invoke-Db Delete 'log' $member) deny

    # Leaving. Anybody may remove a status that its player has not renewed for a day. No run can make one, as the hub sets the time of every
    # record itself: that such a one goes is tested in web/tests/old-status.test.mjs. Here is what must stay.
    $u = $member.Uid
    foreach ($who in @{ n = 'a stranger'; u = $stranger }, @{ n = 'the op''s holder'; u = $creator }) {
        Assert-Case "old status: a live one removed by $($who.n)" (Invoke-Db Patch $op $who.u @{ "roster/$u" = $null; "vitals/$u" = $null; "brief/$u" = $null }) deny
        foreach ($p in 'roster', 'vitals', 'brief') { Assert-Case "old status: the live $p record removed by $($who.n)" (Invoke-Db Delete "$op/$p/$u" $who.u) deny }
    }
    Assert-Case 'old status: a live record''s time removed by a stranger' (Invoke-Db Delete "$op/roster/$u/seen" $stranger) deny
    Assert-Case 'leave on someone else''s behalf' (Invoke-Db Patch $op $stranger @{ "roster/$u" = $null; "vitals/$u" = $null }) deny
    # As a program from before the brief record does it. The brief one that stays can only be removed.
    Assert-Case 'leave (both records in one write) while the brief record stays' (Invoke-Db Patch $op $member @{ "roster/$u" = $null; "vitals/$u" = $null }) allow
    $r = Invoke-Db Get "$op/brief/$u" $member
    Write-Case ($r.Status -eq 200 -and $r.Content.Trim() -ne 'null') check 'the brief record is still there' "HTTP $($r.Status)"
    Assert-Case 'brief: heartbeat of one left behind' (Invoke-Db Patch "$op/brief/$u" $member @{ seen = $sv }) deny
    Assert-Case 'brief: change of one left behind' (Invoke-Db Patch "$op/brief/$u" $member @{ hb = 2; seen = $sv }) deny
    Assert-Case 'brief: one left behind written whole' (Invoke-Db Put "$op/brief/$u" $member $short) deny
    Assert-Case 'brief: one left behind removed by someone else' (Invoke-Db Delete "$op/brief/$u" $stranger) deny
    Assert-Case 'brief: one left behind removed by its owner' (Invoke-Db Delete "$op/brief/$u" $member) allow
    Assert-Case 'roster heartbeat after leaving' (Invoke-Db Patch "$op/roster/$u" $member @{ seen = $sv }) deny
    Assert-Case 'vitals heartbeat after leaving' (Invoke-Db Patch "$op/vitals/$u" $member @{ seen = $sv }) deny
    $r = Invoke-Db Get "$op/vitals/$u" $member
    Write-Case ($r.Status -eq 200 -and $r.Content.Trim() -eq 'null') check 'the refused vitals heartbeat created nothing' "HTTP $($r.Status)"
    Assert-Case 'assign write after the member left' (Invoke-Db Put "$op/assign/$u" $stranger @{ role = 'medic' }) deny
    Assert-Case 'assign delete after the member left' (Invoke-Db Delete "$op/assign/$u" $stranger) deny
    Assert-Case 'page: bound to a player who has left' (Invoke-Db Put $page $creator $u) deny
    Assert-Case 'page: removed after its player has left' (Invoke-Db Delete $page $creator) allow
    Assert-Case 'join order: roster first' (Invoke-Db Put "$op/roster/$u" $member $slow) allow
    Assert-Case 'join order: then vitals' (Invoke-Db Put "$op/vitals/$u" $member $fast) allow
    Assert-Case 'vitals deleted on its own, roster kept' (Invoke-Db Delete "$op/vitals/$u" $member) allow
    $r = Invoke-Db Get "$op/roster/$u" $member
    Write-Case ($r.Status -eq 200 -and $r.Content.Trim() -ne 'null') check 'the roster record is still there' "HTTP $($r.Status)"
    Assert-Case 'vitals written again' (Invoke-Db Put "$op/vitals/$u" $member $fast) allow
    Assert-Case 'delete own roster record alone' (Invoke-Db Delete "$op/roster/$u" $member) allow
    Assert-Case 'vitals heartbeat without a roster record' (Invoke-Db Patch "$op/vitals/$u" $member @{ seen = $sv }) deny
    Assert-Case 'vitals deleted without a roster record' (Invoke-Db Delete "$op/vitals/$u" $member) allow
    Assert-Case 'both records in one write' (Invoke-Db Patch $op $member @{ "roster/$u" = $slow; "vitals/$u" = $fast }) allow
    Assert-Case 'leave again' (Invoke-Db Patch $op $member @{ "roster/$u" = $null; "vitals/$u" = $null }) allow

    # A brief record is only ever written beside a slow one
    Assert-Case 'brief: written after the slow record is gone' (Invoke-Db Put "$op/brief/$u" $member $short) deny
    Assert-Case 'all three records in one write' (Invoke-Db Patch $op $member @{ "roster/$u" = $slow; "vitals/$u" = $fast; "brief/$u" = $short }) allow
    Assert-Case 'brief: removed on its own, the slow record kept' (Invoke-Db Delete "$op/brief/$u" $member) allow
    # The member may remove all three of their own, so only the brief record's rule can be what refuses this.
    Assert-Case 'leave that takes someone else''s brief record along' (Invoke-Db Patch $op $member @{ "roster/$u" = $null; "vitals/$u" = $null; "brief/$u" = $null; "brief/$($creator.Uid)" = $null }) deny
    Assert-Case 'the slow and the brief record made in one write' (Invoke-Db Patch $op $member @{ "roster/$u" = $slow; "brief/$u" = $short }) allow
    Assert-Case 'the slow and the brief record removed in one write' (Invoke-Db Patch $op $member @{ "roster/$u" = $null; "brief/$u" = $null }) allow
    Assert-Case 'all three records in one write again' (Invoke-Db Patch $op $member @{ "roster/$u" = $slow; "vitals/$u" = $fast; "brief/$u" = $short }) allow
    Assert-Case 'roster: deleted on its own while the brief record stays' (Invoke-Db Delete "$op/roster/$u" $member) allow
    Assert-Case 'all three records in one write over a brief one left behind' (Invoke-Db Patch $op $member @{ "roster/$u" = $slow; "vitals/$u" = $fast; "brief/$u" = $short }) allow
    Assert-Case 'leave (all three records in one write)' (Invoke-Db Patch $op $member @{ "roster/$u" = $null; "vitals/$u" = $null; "brief/$u" = $null }) allow
    $r = Invoke-Db Get "$op/brief/$u" $member
    Write-Case ($r.Status -eq 200 -and $r.Content.Trim() -eq 'null') check 'the brief record is gone after leaving' "HTTP $($r.Status)"
    Assert-Case 'old status: the fast and the brief record of somebody who has none, removed by a stranger' (Invoke-Db Patch $op $stranger @{ "vitals/$u" = $null; "brief/$u" = $null }) allow
    Assert-Case 'old status: a record written for somebody who has none, by a stranger' (Invoke-Db Put "$op/roster/$u" $stranger $slow) deny
    Assert-Case 'brief: heartbeat after leaving' (Invoke-Db Patch "$op/brief/$u" $member @{ seen = $sv }) deny

    # Ending the op
    Assert-Case 'replace the whole op' (Invoke-Db Put $op $creator @{ meta = (New-Meta $creator 'squad') }) deny
    $tomb = "ended/$code"
    Assert-Case 'read a tombstone that is not there' (Invoke-Db Get $tomb $stranger) allow
    Assert-Case 'op delete without the tombstone, by the creator' (Invoke-Db Delete $op $creator) deny
    Assert-Case 'op delete without the tombstone, by a stranger' (Invoke-Db Delete $op $stranger) deny
    Assert-Case 'tombstone without the delete' (Invoke-Db Put $tomb $creator $true) deny
    Assert-Case 'tombstone by a stranger' (Invoke-Db Put $tomb $stranger $true) deny
    Assert-Case 'tombstone for an op that does not exist' (Invoke-Db Put "ended/$(New-Code)" $creator $true) deny
    Assert-Case 'tombstone and delete for an op that does not exist' (Stop-Op (New-Code) $creator) deny
    Assert-Case 'end one op and mark another code' (Invoke-Db Patch '' $creator @{ $op = $null; "ended/$(New-Code)" = $true }) deny
    Assert-Case 'delete every branch of the op one by one, no tombstone' (Invoke-Db Patch $op $creator @{ meta = $null; units = $null; assign = $null; "roster/$($creator.Uid)" = $null; "vitals/$($creator.Uid)" = $null }) deny
    Assert-Case 'end the op as a stranger' (Stop-Op $code $stranger) deny
    Assert-Case 'end the op as a member' (Stop-Op $code $member) deny
    Assert-Case 'end the op without signing in' (Stop-Op $code $null) deny
    Assert-Case 'end the op with a tombstone of false' (Stop-Op $code $creator $false) deny
    Assert-Case 'end the op with a tombstone of text' (Stop-Op $code $creator 'true') deny
    Assert-Case 'end the op with a tombstone that holds a record' (Stop-Op $code $creator @{ x = $true }) deny
    Assert-Case 'end the op with a priority on the tombstone' (Stop-Op $code $creator (New-Marked $true)) deny
    Assert-Case 'end the op as its creator, with claims and slots in it' (Stop-Op $code $creator) allow
    $r = Invoke-Db Get $op $creator
    Write-Case ($r.Status -eq 200 -and $r.Content.Trim() -eq 'null') check 'nothing is left of the ended op' "HTTP $($r.Status)"

    # An ended code stays ended
    $r = Invoke-Db Get $tomb $stranger
    Write-Case ($r.Status -eq 200 -and $r.Content.Trim() -eq 'true') check 'the tombstone reads as true, for a stranger too' "HTTP $($r.Status)"
    Assert-Case 'read a tombstone without signing in' (Invoke-Db Get $tomb $null) deny
    Assert-Case 'read a tombstone with a malformed code' (Invoke-Db Get 'ended/ABC' $creator) deny
    Assert-Case 'list all tombstones' (Invoke-Db Get 'ended' $creator) deny
    Assert-Case 'remove a tombstone' (Invoke-Db Delete $tomb $creator) deny
    Assert-Case 'remove a tombstone as a stranger' (Invoke-Db Delete $tomb $stranger) deny
    Assert-Case 'change a tombstone' (Invoke-Db Put $tomb $creator $false) deny
    Assert-Case 'write a tombstone a second time' (Invoke-Db Put $tomb $creator $true) deny
    Assert-Case 'write below a tombstone' (Invoke-Db Put "$tomb/x" $creator $true) deny
    foreach ($who in @{ n = 'the creator'; u = $creator }, @{ n = 'a stranger'; u = $stranger }) {
        $again = @{ meta = (New-Meta $who.u 'squad'); 'units/s1' = $squad }
        Assert-Case "create an op again under an ended code, by $($who.n)" (Invoke-Db Patch $op $who.u $again) deny
    }
    Assert-Case 'create again and remove the tombstone in one write' (Invoke-Db Patch '' $creator @{ "$op/meta" = (New-Meta $creator 'squad'); $tomb = $null }) deny
    Assert-Case 'claim after the op ended' (Send-Claim $member (New-Key) '0') deny
    Assert-Case 'page: bound after the op ended' (Invoke-Db Put $page $creator $creator.Uid) deny
    Assert-Case 'roster write after the op ended' (Invoke-Db Put "$op/roster/$u" $member $slow) deny
    Assert-Case 'brief write after the op ended' (Invoke-Db Put "$op/brief/$u" $member $short) deny
    Test-Turn 'a last write after the op ended' $b @{ t1 = $sv; rx = 400 } allow
    Test-Log 'a new record for an op that has ended' $board deny

    Invoke-OrgCases
}

# Who may change whom, in an op of its own: its owner has no board in it, and two players have one each.
function Invoke-LeadCases {
    $op = "ops/$(New-Code)"
    $units = @{ meta = (New-Meta $creator 'platoon'); 'units/p1' = $platoon; 'units/s1' = (With $squad @{ parent = 'p1' }); 'units/s2' = (With $squad @{ name = 'BRAVO'; order = 1; parent = 'p1' }) }
    Assert-Case 'lead: an op for it' (Invoke-Db Patch $op $creator $units) allow
    Enter-Op $member $op
    Enter-Op $stranger $op
    $led = "$op/assign/$($member.Uid)"
    $mate = "$op/assign/$($stranger.Uid)"
    Assert-Case 'lead: the owner puts a player in a squad' (Invoke-Db Put $led $creator @{ unit = 's1' }) allow
    Assert-Case 'lead: the owner puts another one in the same squad' (Invoke-Db Put $mate $creator @{ unit = 's1' }) allow
    Assert-Case 'lead: a player sets their own role' (Invoke-Db Put "$led/role" $member 'medic') allow
    Assert-Case 'lead: the owner sets a player''s role' (Invoke-Db Put "$led/role" $creator 'pilot') deny
    Assert-Case 'assign: teammate blocked' (Invoke-Db Patch $led $stranger @{ role = 'pilot' }) deny
    foreach ($v in 'squad', 'platoon', 'company') { Assert-Case "lead: a player makes themselves $v leader" (Invoke-Db Put "$led/lead" $member $v) deny }
    Assert-Case 'lead: a player makes themselves leader while changing squad' (Invoke-Db Patch $led $member @{ unit = 's2'; lead = 'squad' }) deny
    Assert-Case 'lead: a player who leads nobody changes a squadmate''s role' (Invoke-Db Put "$mate/role" $member 'gunner') deny
    Assert-Case 'lead: the owner makes a player squad leader' (Invoke-Db Put "$led/lead" $creator 'squad') allow
    Assert-Case 'lead: a squad leader changes a squadmate''s role' (Invoke-Db Put "$mate/role" $member 'gunner') allow
    Assert-Case 'lead: a squad leader moves a squadmate' (Invoke-Db Put "$mate/unit" $member 's2') deny
    Assert-Case 'lead: a squad leader makes a squadmate leader' (Invoke-Db Put "$mate/lead" $member 'squad') deny
    Assert-Case 'lead: a squadmate changes the leader''s role' (Invoke-Db Put "$led/role" $stranger 'pilot') deny
    Assert-Case 'lead: the squadmate changes to another squad' (Invoke-Db Put "$mate/unit" $stranger 's2') allow
    Assert-Case 'lead: a squad leader changes a role in another squad' (Invoke-Db Put "$mate/role" $member 'medic') deny
    Assert-Case 'lead: a leader keeps the lead in another squad' (Invoke-Db Put "$led/unit" $member 's2') deny
    Assert-Case 'lead: a leader gives it up by changing squad' (Invoke-Db Patch $led $member @{ unit = 's2'; lead = $null }) allow
    # A player who shares from their own board changes the squads' names and titles, and not the op's
    foreach ($p in 'units/s1/name', 'units/s2/name', 'units/p1/name', 'units/s1/title') { Assert-Case "names: a player with a board changes $p" (Invoke-Db Put "$op/$p" $member 'RED') allow }
    Assert-Case 'names: a player with a board removes a title' (Invoke-Db Delete "$op/units/s1/title" $member) allow
    Assert-Case 'names: a player with a board changes the op''s name' (Invoke-Db Put "$op/meta/name" $member 'RED') deny
    Assert-Case 'names: somebody who only has the link changes a squad''s' (Invoke-Db Put "$op/units/s1/name" $joiner 'BLUE') deny
    # A page that says it acts for a player whose link another page made
    Assert-Case 'false page: it names the player' (Invoke-Db Put "$op/pages/$($joiner.Uid)" $joiner $member.Uid) allow
    Assert-Case 'false page: changes a squad''s name' (Invoke-Db Put "$op/units/s1/name" $joiner 'BLUE') deny
    Assert-Case 'false page: changes a squad''s title' (Invoke-Db Put "$op/units/s1/title" $joiner 'BLUE') deny
    Assert-Case 'false page: changes that player''s role' (Invoke-Db Put "$led/role" $joiner 'pilot') deny
    Assert-Case 'false page: changes that player''s squad' (Invoke-Db Put "$led/unit" $joiner 's1') deny
    Assert-Case 'lead: the op is ended, without invites and without a word about them' (Invoke-Db Patch '' $creator @{ $op = $null; "ended/$($op.Substring(4))" = $true }) allow
}

# The invites of an op's party into $Org, whose owner owns the op. The player who is invited is in no org.
function Invoke-InviteCases($Org) {
    $code = New-Code
    $op = "ops/$code"
    Assert-Case 'invite: an op for it' (Invoke-Db Patch $op $owner @{ meta = (New-Meta $owner 'squad'); 'units/s1' = $squad }) allow
    $box = "partyInvites/$code/$($member.Uid)"
    $slip = "$box/$($Org.Id)"
    $invite = @{ player = $member.Uid; key = $Org.Invite; n = $Org.Name; tag = $Org.Tag }
    Assert-Case 'invite: to a page that is not in the op' (Invoke-Db Put $slip $owner $invite) deny
    Enter-Op $member $op

    # Who writes one
    foreach ($who in @{ n = 'an officer who is not in the op'; u = $officer }, @{ n = 'a plain member of the org'; u = $joiner }, @{ n = 'a stranger'; u = $stranger }, @{ n = 'the invited player'; u = $member }, @{ n = 'nobody who signed in'; u = $null }) {
        Assert-Case "invite: by $($who.n)" (Invoke-Db Put $slip $who.u $invite) deny
    }
    $bad = [ordered]@{ 'another player' = @{ player = $stranger.Uid }; 'a made-up key' = @{ key = (New-Sid 24) }; 'another name' = @{ n = 'Other' }; 'another tag' = @{ tag = 'LIE' }
        'an unknown field' = @{ note = 'x' }; 'a priority' = @{ '.priority' = 'any text' } }
    foreach ($k in $bad.Keys) { Assert-Case "invite: with $k" (Invoke-Db Put $slip $owner (With $invite $bad[$k])) deny }
    foreach ($f in @($invite.Keys)) { Assert-Case "invite: without $f" (Invoke-Db Put $slip $owner (Without $invite $f)) deny }
    Assert-Case 'invite: by the org''s owner, who owns the op' (Invoke-Db Put $slip $owner $invite) allow
    # The player was removed from the org before, and may not be invited back past that
    $shut = "orgs/$($Org.Id)/out/$($member.Uid)"
    Assert-Case 'invite: the player is put on out' (Invoke-Db Put $shut $owner 'SIM KESTREL') allow
    Assert-Case 'invite: to somebody on out' (Invoke-Db Put $slip $owner $invite) deny
    Assert-Case 'invite: the player is taken off out' (Invoke-Db Delete $shut $owner) allow
    # A page that says it acts for a player whose link another page made
    Assert-Case 'invite: a false page names the player' (Invoke-Db Put "$op/pages/$($stranger.Uid)" $stranger $member.Uid) allow
    Assert-Case 'invite: to a false page' (Invoke-Db Put "partyInvites/$code/$($stranger.Uid)/$($Org.Id)" $owner $invite) deny
    Enter-Op $officer $op
    Assert-Case 'invite: by an officer with a board in the op' (Invoke-Db Put $slip $officer $invite) allow
    Enter-Op $joiner $op
    Assert-Case 'invite: by a plain member with a board in the op' (Invoke-Db Put $slip $joiner $invite) deny
    Assert-Case 'invite: to somebody who is in the org' (Invoke-Db Put "partyInvites/$code/$($joiner.Uid)/$($Org.Id)" $owner (With $invite @{ player = $joiner.Uid })) deny

    # Who reads one
    $r = Invoke-Db Get $box $member
    Write-Case ($r.Status -eq 200 -and ($r.Content | ConvertFrom-Json -AsHashtable)[$Org.Id].key -ceq $Org.Invite) check 'invite: the invited page reads it' "HTTP $($r.Status)"
    foreach ($who in @{ n = 'the one who sent it'; u = $officer }, @{ n = 'the op''s owner'; u = $owner }, @{ n = 'a stranger'; u = $stranger }, @{ n = 'nobody who signed in'; u = $null }) {
        Assert-Case "invite: read by $($who.n)" (Invoke-Db Get $box $who.u) deny
    }
    foreach ($p in 'partyInvites', "partyInvites/$code") { Assert-Case "invite: list all of $(if ($p -eq 'partyInvites') { 'them' } else { 'an op''s' })" (Invoke-Db Get $p $member) deny }

    # Who removes one, and the end of the op
    foreach ($who in @{ n = 'the one who sent it'; u = $officer }, @{ n = 'the op''s owner'; u = $owner }, @{ n = 'a stranger'; u = $stranger }) {
        Assert-Case "invite: removed by $($who.n)" (Invoke-Db Delete $slip $who.u) deny
    }
    Assert-Case 'invite: removed by the invited page' (Invoke-Db Delete $slip $member) allow
    Assert-Case 'invite: sent again' (Invoke-Db Put $slip $owner $invite) allow
    Assert-Case 'invite: all of an op''s removed while it goes on' (Invoke-Db Delete "partyInvites/$code" $owner) deny
    Assert-Case 'invite: the op is ended and its invites are left' (Invoke-Db Patch '' $owner @{ $op = $null; "ended/$code" = $true }) deny
    Assert-Case 'invite: the op is ended with its invites' (Stop-Op $code $owner) allow
    Test-Null 'invite: nothing is left of it after the op' $box $member
    Assert-Case 'invite: sent after the op ended' (Invoke-Db Put $slip $owner $invite) deny
}

# A request sent again after a lost answer can be refused because the first one landed. Only then, or when there was no
# clear answer at all, has the database to be asked what became of the write.
function Test-Unclear($Result, [int]$ResentBefore) { $Result.Status -ne 200 -and ($script:resent -ne $ResentBefore -or -not (Test-Refused $Result)) }
# Accounts and orgs. An org is made in one root write of six parts; a part named in $Skip is left out.
function New-Org([string]$Name = "Rules Test $(New-Sid 8)") {
    [pscustomobject]@{ Id = (New-Sid 16); Name = $Name; Key = ($Name -replace '[ _-]').ToLowerInvariant(); Tag = 'RT'; Invite = (New-Sid 24) }
}
function Send-Org($User, $Org, [string]$Made = '0', [string]$In = $Made, $About = @{}, $Line = @{}, [string[]]$Skip = @(), $Extra = @{}) {
    $parts = [ordered]@{
        made = @("accounts/$($User.Uid)/made/$Made", $Org.Id)
        in = @("accounts/$($User.Uid)/in/$In", $Org.Id)
        profile = @("orgs/$($Org.Id)/profile", (With @{ n = $Org.Name; tag = $Org.Tag; key = $Org.Key; by = $User.Uid; at = $sv } $About))
        line = @("orgs/$($Org.Id)/members/$($User.Uid)", (With @{ r = 'owner'; n = 'SIM KESTREL'; at = $sv; p = $In } $Line))
        name = @("orgnames/$($Org.Key)", $Org.Id)
        invite = @("orgkeys/$($Org.Id)", $Org.Invite)
    }
    $body = @{} + $Extra
    foreach ($part in $parts.Keys) { if ($part -notin $Skip -and -not $body.ContainsKey($parts[$part][0])) { $body[$parts[$part][0]] = $parts[$part][1] } }
    # Remembered before it is sent: clean-up looks for every one of them, whatever the answer was.
    $script:orgs.Add($Org)
    $before = $script:resent
    $r = Invoke-Db Patch '' $User $body
    $there = $r.Status -eq 200
    if (Test-Unclear $r $before) {
        $by = Invoke-Db Get "orgs/$($Org.Id)/profile/by" $User
        $there = $by.Status -eq 200 -and $by.Content.Trim() -ceq "`"$($User.Uid)`""
    }
    if ($there) { [void]$script:orgsMade.Add($Org.Id) }
    $r
}
# Deleting an org is one root write of five parts. Its mark under /orggone is permanent, so it is remembered.
function Stop-Org($User, $Org, [string[]]$Skip = @(), $Extra = @{}) {
    $body = With @{ "orgs/$($Org.Id)" = $null; "orgnames/$($Org.Key)" = $null; "orgkeys/$($Org.Id)" = $null; "orgjoins/$($Org.Id)" = $null; "orggone/$($Org.Id)" = $true } $Extra
    foreach ($part in $Skip) { foreach ($path in @($body.Keys)) { if ($path.StartsWith("$part/")) { $body.Remove($path) } } }
    $before = $script:resent
    $r = Invoke-Db Patch '' $User $body
    $gone = $r.Status -eq 200
    if (Test-Unclear $r $before) {
        $about = Invoke-Db Get "orgs/$($Org.Id)/profile" $owner
        $gone = $about.Status -eq 200 -and $about.Content.Trim() -eq 'null'
    }
    if ($gone) { [void]$script:orgMarks.Add($Org.Id) }
    $r
}
function Send-Join($User, $Org, [string]$Place = '0', $Line = @{}, [string[]]$Skip = @(), [string]$Invite = $Org.Invite) {
    $body = @{}
    if ('join' -notin $Skip) { $body["orgjoins/$($Org.Id)/$($User.Uid)"] = $Invite }
    if ('line' -notin $Skip) { $body["orgs/$($Org.Id)/members/$($User.Uid)"] = With @{ r = 'member'; n = 'SIM KESTREL'; at = $sv; p = $Place } $Line }
    if ('in' -notin $Skip) { $body["accounts/$($User.Uid)/in/$Place"] = $Org.Id }
    Invoke-Db Patch '' $User $body
}
# Taking somebody out of an org: their line goes, and `out` gets a callsign for them in the same write
function Send-Out($User, $Org, $Whom, $Name = 'SIM KESTREL') {
    Invoke-Db Patch "orgs/$($Org.Id)" $User @{ "members/$($Whom.Uid)" = $null; "out/$($Whom.Uid)" = $Name }
}
function Get-HandOver($Org, $From, $To) {
    $o = "orgs/$($Org.Id)"
    [ordered]@{ "$o/profile/by" = $To.Uid; "$o/members/$($To.Uid)/r" = 'owner'; "$o/members/$($From.Uid)/r" = 'officer' }
}
# An account has no write as a whole: each of its parts is a path of its own.
function Test-Account([string]$Name, $Extra, [string]$Expect) {
    Assert-Case "account: $Name" (Invoke-Db Patch "accounts/$($owner.Uid)" $owner (With @{ n = 'SIM KESTREL'; at = $sv } $Extra)) $Expect
}
function Test-OrgOp([string]$Name, $User, $Extra, [string]$Expect, [string]$Code = (New-Code)) {
    Assert-Case "org op: $Name" (Invoke-Db Patch "ops/$Code" $User @{ meta = (New-Meta $User 'squad' $Extra); 'units/s1' = $squad }) $Expect
}
function Test-Null([string]$Name, [string]$Path, $User) {
    $r = Invoke-Db Get $Path $User
    Write-Case ($r.Status -eq 200 -and $r.Content.Trim() -eq 'null') check $Name "HTTP $($r.Status)"
}

function Find-User([string]$Uid) {
    foreach ($u in $creator, $member, $stranger, $owner, $officer, $joiner) { if ($u.Uid -ceq $Uid) { return $u } }
    $creator
}
# Deletes an org as whoever owns it now, and answers whether it is gone, read back.
function Remove-Org([string]$Id, [string]$Name = '') {
    for ($try = 1; $try -le 4; $try++) {
        $r = Invoke-Db Get "orgs/$Id/profile" $owner
        if ($r.Status -eq 200 -and $r.Content.Trim() -eq 'null') {
            # Parts that a wrong rule let through without their org
            if ($Name -cmatch '^[a-z0-9]{2,40}$') {
                $n = Invoke-Db Get "orgnames/$Name" $owner
                if ($n.Status -eq 200 -and $n.Content.Trim() -ceq "`"$Id`"") { $n = Invoke-Db Delete "orgnames/$Name" $owner }
                if ($n.Status -ne 200) { Start-Sleep -Seconds 1; continue }
            }
            $d = Invoke-Db Patch '' $owner @{ "orgkeys/$Id" = $null; "orgjoins/$Id" = $null }
            if ($d.Status -eq 200) { return $true }
        }
        elseif ($r.Status -eq 200) {
            [void]$script:orgsMade.Add($Id)
            $about = $r.Content | ConvertFrom-Json
            $d = Stop-Org (Find-User $about.by) ([pscustomobject]@{ Id = $Id; Key = $about.key })
            if ($d.Status -eq 200) { continue }
        }
        Start-Sleep -Seconds 1
    }
    $false
}
# Removes an account part by part, in one write. A place of an org that is still there refuses all of it.
function Remove-Account($User) {
    $path = "accounts/$($User.Uid)"
    for ($try = 1; $try -le 3; $try++) {
        $r = Invoke-Db Get $path $User
        if ($r.Status -eq 200) {
            if ($r.Content.Trim() -eq 'null') { return $true }
            $body = @{ n = $null; at = $null }
            foreach ($i in 0..2) { $body["made/$i"] = $null }
            foreach ($i in 0..9) { $body["in/$i"] = $null }
            $lines = ($r.Content | ConvertFrom-Json -AsHashtable)['ops']
            if ($lines) { foreach ($c in $lines.Keys) { $body["ops/$c"] = $null } }
            $d = Invoke-Db Patch $path $User $body
            if ($d.Status -eq 200) { return $true }
        }
        Start-Sleep -Seconds 1
    }
    $false
}
# The signed-up identities are the same in every run, so a run that was cut off may have left their orgs and accounts.
function Clear-Leftovers {
    foreach ($who in $owner, $officer, $joiner) {
        $r = Invoke-Db Get "accounts/$($who.Uid)" $who
        if ($r.Status -ne 200) { throw "the account of a test identity could not be read (HTTP $($r.Status))" }
        if ($r.Content.Trim() -eq 'null') { continue }
        $account = $r.Content | ConvertFrom-Json -AsHashtable
        foreach ($places in $account['made'], $account['in']) {
            # The database answers places numbered from 0 as a list
            foreach ($id in $(if ($places -is [System.Collections.IDictionary]) { $places.Values } else { $places })) {
                if ($id -and -not (Remove-Org $id)) { throw "an org of an earlier run is still there: $id" }
            }
        }
    }
    foreach ($who in $owner, $officer, $joiner) { if (-not (Remove-Account $who)) { throw 'an account of an earlier run could not be removed' } }
    # Those were not made by this run.
    $script:orgsMade.Clear()
}

function Invoke-OrgCases {
    Clear-Leftovers
    $pri = @{ '.priority' = 'any text' }
    $mine = "accounts/$($owner.Uid)"

    # Accounts
    $account = @{ n = 'SIM KESTREL'; at = $sv }
    Assert-Case 'account: made by an anonymous identity' (Invoke-Db Patch "accounts/$($creator.Uid)" $creator $account) deny
    Assert-Case 'account: made without signing in' (Invoke-Db Patch $mine $null $account) deny
    Assert-Case 'account: made for someone else' (Invoke-Db Patch $mine $officer $account) deny
    Assert-Case 'account: made as one object' (Invoke-Db Put $mine $owner $account) deny
    foreach ($f in 'n', 'at') { Test-Account "without $f" @{ $f = $null } deny }
    Test-Account 'with a made-up time' @{ at = 1797970000000 } deny
    Test-Account 'with an unknown field' @{ note = 'x' } deny
    $bad = [ordered]@{ 'an empty callsign' = ''; 'a callsign of 41 characters' = 'N' * 41; 'a callsign with a dot' = 'SIM.KESTREL'
        'a callsign ending in a line break' = "SIM`n"; 'a callsign that is a number' = 5; 'a callsign that is a record' = @{ x = 'y' } }
    foreach ($k in $bad.Keys) { Test-Account "with $k" @{ n = $bad[$k] } deny }
    Test-Account 'with a priority on it' $pri deny
    foreach ($f in 'n', 'at') { Test-Account "with a priority on $f" @{ $f = (New-Marked $account[$f]) } deny }
    Assert-Case 'org: made before there is an account' (Send-Org $owner (New-Org)) deny
    Test-Account 'made, with a callsign of 40 characters' @{ n = 'Az 09_-' + 'N' * 33 } allow
    Assert-Case 'account: made by a second identity' (Invoke-Db Patch "accounts/$($officer.Uid)" $officer $account) allow
    Assert-Case 'account: read by its owner' (Invoke-Db Get $mine $owner) allow
    Assert-Case 'account: read by another signed-up identity' (Invoke-Db Get $mine $officer) deny
    Assert-Case 'account: read by an anonymous identity' (Invoke-Db Get $mine $creator) deny
    Assert-Case 'account: read without signing in' (Invoke-Db Get $mine $null) deny
    Assert-Case 'account: list all' (Invoke-Db Get 'accounts' $owner) deny
    Assert-Case 'account: callsign changed' (Invoke-Db Put "$mine/n" $owner 'SIM KESTREL') allow
    Assert-Case 'account: callsign changed by someone else' (Invoke-Db Put "$mine/n" $officer 'X') deny
    foreach ($f in 'n', 'at') { Assert-Case "account: $f removed" (Invoke-Db Delete "$mine/$f" $owner) deny }
    Assert-Case 'account: its time written again' (Invoke-Db Put "$mine/at" $owner $sv) deny
    Assert-Case 'account: removed as a whole by its owner' (Invoke-Db Delete $mine $owner) deny
    Assert-Case 'account: its parts removed by someone else' (Invoke-Db Patch $mine $officer @{ n = $null; at = $null }) deny

    # Making an org: each refused write differs from the accepted one in the one thing its name says
    Assert-Case 'org: made by an anonymous identity' (Send-Org $creator (New-Org)) deny
    Assert-Case 'org: made in someone else''s name' (Send-Org $owner (New-Org) -About @{ by = $officer.Uid }) deny
    $parts = [ordered]@{ made = 'a place in made'; in = 'a place in in'; profile = 'a profile'; line = 'the owner''s own line'; name = 'its name key' }
    foreach ($k in $parts.Keys) { Assert-Case "org: made without $($parts[$k])" (Send-Org $owner (New-Org) -Skip $k) deny }
    foreach ($f in 'n', 'tag', 'key', 'by', 'at') {
        Assert-Case "org: a profile without $f" (Send-Org $owner (New-Org) -About @{ $f = $null }) deny
        $o = New-Org
        $value = @{ n = $o.Name; tag = $o.Tag; key = $o.Key; by = $owner.Uid; at = $sv }[$f]
        Assert-Case "org: a priority on the profile's $f" (Send-Org $owner $o -About @{ $f = (New-Marked $value) }) deny
    }
    $bad = [ordered]@{ 'a priority on the profile' = $pri; 'an unknown profile field' = @{ note = 'x' }; 'a made-up time' = @{ at = 1797970000000 }
        'a tag in lower case' = @{ tag = 'rt' }; 'a tag of 1 character' = @{ tag = 'R' }; 'a tag of 7 characters' = @{ tag = 'RTRTRTR' }; 'a tag that is a number' = @{ tag = 55 } }
    foreach ($k in $bad.Keys) { Assert-Case "org: $k" (Send-Org $owner (New-Org) -About $bad[$k]) deny }
    foreach ($n in @{ n = 'a name of 41 characters'; v = "Rules Test $(New-Sid 30)" }, @{ n = 'a name that starts with a space'; v = " Rules Test $(New-Sid 8)" }, @{ n = 'a name with a sign'; v = "Rules Test! $(New-Sid 8)" }) {
        Assert-Case "org: $($n.n)" (Send-Org $owner (New-Org $n.v)) deny
    }
    $o = New-Org; $o.Key = "$($o.Key)x"
    Assert-Case 'org: a key that is not its name''s' (Send-Org $owner $o) deny
    $o = New-Org
    Assert-Case 'org: a name key that holds another org' (Send-Org $owner $o -Extra @{ "orgnames/$($o.Key)" = (New-Sid 16) }) deny
    foreach ($id in @{ n = 'of 15 characters'; v = (New-Sid 15) }, @{ n = 'of 17 characters'; v = (New-Sid 17) }, @{ n = 'with a minus sign'; v = "$(New-Sid 15)-" }) {
        $o = New-Org; $o.Id = $id.v
        Assert-Case "org: an id $($id.n)" (Send-Org $owner $o) deny
    }
    foreach ($n in 23, 25) { $o = New-Org; $o.Invite = New-Sid $n; Assert-Case "org: an invite key of $n characters" (Send-Org $owner $o) deny }
    $o = New-Org; $o.Invite = New-Marked $o.Invite
    Assert-Case 'org: a priority on the invite key' (Send-Org $owner $o) deny
    $o = New-Org
    Assert-Case 'org: an unknown branch' (Send-Org $owner $o -Extra @{ "orgs/$($o.Id)/junk" = 'x' }) deny
    foreach ($v in 'officer', 'member') { Assert-Case "org: its maker as $v" (Send-Org $owner (New-Org) -Line @{ r = $v }) deny }
    foreach ($f in 'n', 'at', 'p') { Assert-Case "org: the owner's line without $f" (Send-Org $owner (New-Org) -Line @{ $f = $null }) deny }
    $bad = [ordered]@{ 'with an unknown field' = @{ note = 'x' }; 'that names another place' = @{ p = '1' }; 'with its place as a number' = @{ p = 0 }; 'with a made-up time' = @{ at = 1797970000000 }; 'with a priority' = $pri }
    foreach ($k in $bad.Keys) { Assert-Case "org: the owner's line $k" (Send-Org $owner (New-Org) -Line $bad[$k]) deny }
    $line = @{ r = 'owner'; n = 'SIM KESTREL'; at = $sv; p = '0' }
    foreach ($f in @($line.Keys)) { Assert-Case "org: a priority on $f of the owner's line" (Send-Org $owner (New-Org) -Line @{ $f = (New-Marked $line[$f]) }) deny }
    Assert-Case 'org: made on place 3 of made' (Send-Org $owner (New-Org) '3' '0') deny
    Assert-Case 'org: made on place 10 of in' (Send-Org $owner (New-Org) '0' '10') deny
    $a = New-Org
    Assert-Case 'org: made' (Send-Org $owner $a) allow
    $oa = "orgs/$($a.Id)"

    # What there is to read of it
    $r = Invoke-Db Get "$oa/profile" $stranger
    $got = $r.Content | ConvertFrom-Json
    Write-Case ($r.Status -eq 200 -and $got.n -ceq $a.Name -and $got.tag -ceq 'RT' -and $got.key -ceq $a.Key -and $got.by -ceq $owner.Uid -and $got.at -gt 1700000000000) check 'org: an anonymous identity reads the profile' "HTTP $($r.Status)"
    $r = Invoke-Db Get "orgnames/$($a.Key)" $stranger
    Write-Case ($r.Status -eq 200 -and ($r.Content | ConvertFrom-Json) -ceq $a.Id) check 'org: an anonymous identity finds it by its name key' "HTTP $($r.Status)"
    Assert-Case 'org: profile read without signing in' (Invoke-Db Get "$oa/profile" $null) deny
    Assert-Case 'org: name key read without signing in' (Invoke-Db Get "orgnames/$($a.Key)" $null) deny
    Assert-Case 'org: read as a whole by its owner' (Invoke-Db Get $oa $owner) deny
    foreach ($p in 'orgs', 'orgnames', 'orgkeys', 'orgjoins', 'orggone') { Assert-Case "org: list all of $p" (Invoke-Db Get $p $owner) deny }

    # Names and places that are taken
    $twin = New-Org $a.Name
    Assert-Case 'org: a taken name' (Send-Org $officer $twin) deny
    Assert-Case 'org: a taken name, its key left as it is' (Send-Org $officer $twin -Skip name) deny
    Assert-Case 'org: a taken name in another spelling' (Send-Org $officer (New-Org ($a.Name -replace '^Rules Test ', 'Rules_Test-'))) deny
    $twin = New-Org; $twin.Id = $a.Id
    Assert-Case 'org: an id that is taken' (Send-Org $officer $twin) deny
    Assert-Case 'org: made a second time' (Send-Org $owner $a '1') deny
    $b = New-Org "Rules_Test-$(New-Sid 8)"; $b.Tag = 'RTRTRT'
    Assert-Case 'org: a second one, with the longest tag and a name with other separators' (Send-Org $owner $b '1') allow
    $c = New-Org
    # The rules do not ask for the invite key; an org without one can be joined by nobody.
    Assert-Case 'org: a third one, without an invite key' (Send-Org $owner $c '2' -Skip invite) allow
    Assert-Case 'join: an org without an invite key' (Send-Join $officer $c) deny
    # Three orgs are the limit: no place of an org I still own can be cleared for a fourth
    foreach ($v in '0', '1', '2') { Assert-Case "place: made $v cleared while I own its org" (Invoke-Db Delete "$mine/made/$v" $owner) deny }
    Assert-Case 'place: all of made cleared' (Invoke-Db Delete "$mine/made" $owner) deny
    foreach ($v in '0', '1', '2', '3') { Assert-Case "org: a fourth one, on place $v" (Send-Org $owner (New-Org) $v '5') deny }
    Assert-Case 'place: made names the same org again' (Invoke-Db Put "$mine/made/1" $owner $b.Id) allow
    Assert-Case 'place: made names another org of mine' (Invoke-Db Put "$mine/made/0" $owner $b.Id) deny
    foreach ($k in 'made', 'in') {
        $path = "accounts/$($officer.Uid)/$k/0"
        Assert-Case "place: $k names an org that does not exist" (Invoke-Db Put $path $officer (New-Sid 16)) deny
        Assert-Case "place: $k names someone else's org" (Invoke-Db Put $path $officer $a.Id) deny
        Assert-Case "place: $k as a number" (Invoke-Db Put $path $officer 5) deny
        Assert-Case "place: $k written by someone else" (Invoke-Db Put "$mine/$k/0" $officer $a.Id) deny
        Assert-Case "place: a priority on $k" (Invoke-Db Put "$mine/$k/0" $owner (New-Marked $a.Id)) deny
    }
    Assert-Case 'place: in names an org a second time' (Invoke-Db Put "$mine/in/5" $owner $a.Id) deny
    Assert-Case 'place: in names the same org again' (Invoke-Db Put "$mine/in/0" $owner $a.Id) allow
    Assert-Case 'place: in cleared by the owner of its org' (Invoke-Db Delete "$mine/in/0" $owner) deny

    # The parts of an org on their own
    foreach ($f in @{ n = 'Rules Test X' }, @{ tag = 'XX' }, @{ key = 'rulestestx' }, @{ at = $sv }) {
        $k = @($f.Keys)[0]
        Assert-Case "org: its owner changes $k" (Invoke-Db Put "$oa/profile/$k" $owner $f[$k]) deny
    }
    Assert-Case 'org: its owner removes the profile' (Invoke-Db Delete "$oa/profile" $owner) deny
    Assert-Case 'org: its owner adds a profile field' (Invoke-Db Put "$oa/profile/note" $owner 'x') deny
    Assert-Case 'org: its owner adds a branch' (Invoke-Db Put "$oa/junk" $owner 'x') deny
    Assert-Case 'name: a second one for the same org' (Invoke-Db Put "orgnames/rulestest$((New-Sid 8).ToLowerInvariant())" $owner $a.Id) deny
    Assert-Case 'name: one for an org that does not exist' (Invoke-Db Put "orgnames/rulestest$((New-Sid 8).ToLowerInvariant())" $owner (New-Sid 16)) deny
    Assert-Case 'name: changed by the owner' (Invoke-Db Put "orgnames/$($a.Key)" $owner $b.Id) deny
    Assert-Case 'name: removed while its org is there' (Invoke-Db Delete "orgnames/$($a.Key)" $owner) deny
    Assert-Case 'invite key: removed while its org is there' (Invoke-Db Delete "orgkeys/$($a.Id)" $owner) deny
    Assert-Case 'invite key: one for an org that does not exist' (Invoke-Db Put "orgkeys/$(New-Sid 16)" $owner (New-Sid 24)) deny
    Assert-Case 'mark: set while its org stays' (Invoke-Db Put "orggone/$($a.Id)" $owner $true) deny
    Assert-Case 'mark: set for an org that does not exist' (Invoke-Db Put "orggone/$(New-Sid 16)" $owner $true) deny

    # Deleting an org, and the places and the name it frees
    Assert-Case 'org: deleted by another signed-up identity' (Stop-Org $officer $b) deny
    Assert-Case 'org: deleted by an anonymous identity' (Stop-Org $creator $b) deny
    Assert-Case 'org: deleted without signing in' (Stop-Org $null $b) deny
    $parts = [ordered]@{ orggone = 'without the mark'; orgnames = 'while its name stays'; orgkeys = 'while its invite key stays'; orgs = 'except the org itself' }
    foreach ($k in $parts.Keys) { Assert-Case "org: deleted $($parts[$k])" (Stop-Org $owner $b -Skip $k) deny }
    $bad = [ordered]@{ 'false' = $false; 'text' = 'true'; 'a record' = @{ x = $true }; 'a priority' = (New-Marked $true) }
    foreach ($k in $bad.Keys) { Assert-Case "org: deleted with a mark of $k" (Stop-Org $owner $b -Extra @{ "orggone/$($b.Id)" = $bad[$k] }) deny }
    Assert-Case 'org: deleted by its owner' (Stop-Org $owner $c) allow
    Test-Null 'org: nothing is left of its profile' "orgs/$($c.Id)/profile" $owner
    Test-Null 'org: its name is free again' "orgnames/$($c.Key)" $owner
    Assert-Case 'mark: read by the one who set it' (Invoke-Db Get "orggone/$($c.Id)" $owner) deny
    Assert-Case 'mark: read by an anonymous identity' (Invoke-Db Get "orggone/$($c.Id)" $stranger) deny
    Assert-Case 'mark: removed' (Invoke-Db Delete "orggone/$($c.Id)" $owner) deny
    Assert-Case 'mark: set a second time' (Invoke-Db Put "orggone/$($c.Id)" $owner $true) deny
    $twin = New-Org; $twin.Id = $c.Id
    Assert-Case 'org: made under the id of a deleted one' (Send-Org $owner $twin '2') deny
    $d = New-Org $c.Name
    Assert-Case 'org: made on the places of the deleted one, with its name' (Send-Org $owner $d '2') allow
    # A join key can be left only for an org that is there. One that outlives its org can still be taken away.
    $entry = "orgjoins/$($d.Id)/$($officer.Uid)"
    Assert-Case 'join: only a key, for an org that exists' (Invoke-Db Put $entry $officer (New-Sid 24)) allow
    Assert-Case 'join: only a key, by a second one' (Invoke-Db Put "orgjoins/$($d.Id)/$($joiner.Uid)" $joiner (New-Sid 24)) allow
    Assert-Case 'join: the keys of an org that is there are removed by an anonymous identity' (Invoke-Db Delete "orgjoins/$($d.Id)" $creator) deny
    Assert-Case 'join: only a key, for an org that was never made' (Invoke-Db Put "orgjoins/$(New-Sid 16)/$($officer.Uid)" $officer (New-Sid 24)) deny
    Assert-Case 'org: deleted, its places cleared in the same write and the join keys left behind' (Stop-Org $owner $d -Skip orgjoins -Extra @{ "$mine/made/2" = $null; "$mine/in/2" = $null }) allow
    Assert-Case 'join: only a key, for a deleted org' (Invoke-Db Put "orgjoins/$($c.Id)/$($officer.Uid)" $officer (New-Sid 24)) deny
    Assert-Case 'join: a key left behind is changed' (Invoke-Db Put $entry $officer (New-Sid 24)) deny
    # The second one's key is still there, so this is allowed for being one's own and not for emptying the list.
    Assert-Case 'join: a key left behind is removed by the one who left it' (Invoke-Db Delete $entry $officer) allow
    Assert-Case 'join: the keys of a deleted org are removed by an anonymous identity' (Invoke-Db Delete "orgjoins/$($d.Id)" $creator) allow

    # Joining
    Assert-Case 'join: before there is an account' (Send-Join $joiner $a) deny
    Assert-Case 'account: made by a third identity' (Invoke-Db Patch "accounts/$($joiner.Uid)" $joiner $account) allow
    Assert-Case 'join: by an anonymous identity' (Send-Join $creator $a) deny
    Assert-Case 'join: only the key, by an anonymous identity' (Send-Join $creator $a -Skip line, in) deny
    Assert-Case 'join: with a wrong key' (Send-Join $officer $a -Invite (New-Sid 24)) deny
    Assert-Case 'join: with a malformed key' (Send-Join $officer $a -Invite 'x') deny
    $bad = [ordered]@{ 'of 23 characters' = (New-Sid 23); 'that is a number' = 5; 'with a priority' = (New-Marked $a.Invite) }
    foreach ($k in $bad.Keys) { Assert-Case "join: only a key, one $k" (Invoke-Db Put "orgjoins/$($a.Id)/$($officer.Uid)" $officer $bad[$k]) deny }
    foreach ($k in @{ join = 'the key' }, @{ in = 'a place' }, @{ line = 'a line' }) { $s = @($k.Keys)[0]; Assert-Case "join: without $($k[$s])" (Send-Join $officer $a -Skip $s) deny }
    foreach ($v in 'officer', 'owner') { Assert-Case "join: as $v" (Send-Join $officer $a -Line @{ r = $v }) deny }
    foreach ($f in 'r', 'n', 'at', 'p') { Assert-Case "join: a line without $f" (Send-Join $officer $a -Line @{ $f = $null }) deny }
    $bad = [ordered]@{ 'an unknown field' = @{ note = 'x' }; 'a made-up time' = @{ at = 1797970000000 }; 'another place in the line' = @{ p = '1' }
        'a callsign of 41 characters' = @{ n = 'N' * 41 }; 'an empty callsign' = @{ n = '' }; 'a priority' = $pri }
    foreach ($k in $bad.Keys) { Assert-Case "join: with $k" (Send-Join $officer $a -Line $bad[$k]) deny }
    Assert-Case 'join: on place 10' (Send-Join $officer $a '10') deny
    $line = @{ r = 'member'; n = 'SIM KESTREL'; at = $sv; p = '0' }
    Assert-Case 'join: a line written by the owner for someone else' (Invoke-Db Put "$oa/members/$($officer.Uid)" $owner $line) deny
    Assert-Case 'join: a key written for someone else' (Invoke-Db Put "orgjoins/$($a.Id)/$($officer.Uid)" $owner $a.Invite) deny
    Assert-Case 'out: the owner puts somebody on it who is not in the org' (Invoke-Db Put "$oa/out/$($officer.Uid)" $owner 'SIM OUTSIDER') allow
    Assert-Case 'join: by somebody on out' (Send-Join $officer $a) deny
    Assert-Case 'out: the one on it takes themself off' (Invoke-Db Delete "$oa/out/$($officer.Uid)" $officer) deny
    Assert-Case 'out: the owner takes them off' (Invoke-Db Delete "$oa/out/$($officer.Uid)" $owner) allow
    Assert-Case 'join: with the key' (Send-Join $officer $a) allow
    $old = $a.Invite; $a.Invite = New-Sid 24
    Assert-Case 'invite key: a new one by the owner' (Invoke-Db Put "orgkeys/$($a.Id)" $owner $a.Invite) allow
    Assert-Case 'join: with the old key' (Send-Join $joiner $a -Invite $old) deny
    Assert-Case 'join: with the new key' (Send-Join $joiner $a) allow
    Assert-Case 'join: a second org on the same place' (Send-Join $joiner $b '0') deny
    Assert-Case 'join: a second org on another place' (Send-Join $joiner $b '1') allow
    foreach ($who in @{ n = 'the one who joined'; u = $officer }, @{ n = 'the owner'; u = $owner }) {
        Assert-Case "join: the keys used are read by $($who.n)" (Invoke-Db Get "orgjoins/$($a.Id)" $who.u) deny
        Assert-Case "join: one key used is read by $($who.n)" (Invoke-Db Get "orgjoins/$($a.Id)/$($officer.Uid)" $who.u) deny
    }
    # The place an org took counts for the one who owns it after the write
    Assert-Case 'place: made cleared in the write that hands its org over' (Invoke-Db Patch '' $owner (With (Get-HandOver $b $owner $joiner) @{ "$mine/made/1" = $null })) allow
    Assert-Case 'hand-over: the second org back to its maker' (Invoke-Db Patch '' $joiner (Get-HandOver $b $joiner $owner)) allow
    Assert-Case 'leave: with the place cleared in the same write' (Invoke-Db Patch '' $joiner @{ "orgs/$($b.Id)/members/$($joiner.Uid)" = $null; "accounts/$($joiner.Uid)/in/1" = $null }) allow

    # Reading as a member and as somebody else; officer and joiner are both plain members here
    foreach ($p in 'members', 'out', 'ops', 'people', 'turnout', 'tasks') {
        # Who was removed is for the owner and the officers alone
        Assert-Case "org: $p read by a member" (Invoke-Db Get "$oa/$p" $joiner) $(if ($p -eq 'out') { 'deny' } else { 'allow' })
        Assert-Case "org: $p read by the owner" (Invoke-Db Get "$oa/$p" $owner) allow
        Assert-Case "org: $p read by an anonymous identity" (Invoke-Db Get "$oa/$p" $stranger) deny
        Assert-Case "org: $p read without signing in" (Invoke-Db Get "$oa/$p" $null) deny
        Assert-Case "org: $p of an org one is not in" (Invoke-Db Get "orgs/$($b.Id)/$p" $officer) deny
    }
    Assert-Case 'invite key: read by the owner' (Invoke-Db Get "orgkeys/$($a.Id)" $owner) allow
    Assert-Case 'invite key: read by a member' (Invoke-Db Get "orgkeys/$($a.Id)" $officer) deny
    Assert-Case 'invite key: read by an anonymous identity' (Invoke-Db Get "orgkeys/$($a.Id)" $stranger) deny

    # What a plain member may do
    $wm = "$oa/members/$($owner.Uid)"
    $om = "$oa/members/$($officer.Uid)"
    $jm = "$oa/members/$($joiner.Uid)"
    Assert-Case 'member: changes their own callsign' (Invoke-Db Put "$jm/n" $joiner 'SIM HARRIER') allow
    Assert-Case 'member: changes their own callsign to a malformed one' (Invoke-Db Put "$jm/n" $joiner 'SIM.HARRIER') deny
    Assert-Case 'member: changes someone else''s callsign' (Invoke-Db Put "$om/n" $joiner 'X') deny
    Assert-Case 'member: changes the time of their line' (Invoke-Db Put "$jm/at" $joiner $sv) deny
    Assert-Case 'member: changes the place of their line' (Invoke-Db Put "$jm/p" $joiner '3') deny
    foreach ($v in 'officer', 'owner') { Assert-Case "member: makes themself $v" (Invoke-Db Put "$jm/r" $joiner $v) deny }
    Assert-Case 'member: sets someone else''s role' (Invoke-Db Put "$om/r" $joiner 'officer') deny
    Assert-Case 'member: puts somebody on out' (Invoke-Db Put "$oa/out/$($stranger.Uid)" $joiner 'SIM OUTSIDER') deny
    Assert-Case 'member: writes a new invite key' (Invoke-Db Put "orgkeys/$($a.Id)" $joiner (New-Sid 24)) deny
    Assert-Case 'member: removes a member' (Send-Out $joiner $a $officer) deny
    Assert-Case 'out: the owner puts a member on it' (Invoke-Db Put "$oa/out/$($officer.Uid)" $owner 'SIM KESTREL') allow
    Assert-Case 'member: removes a member who is on out' (Invoke-Db Delete $om $joiner) deny
    Assert-Case 'member: takes somebody off out' (Invoke-Db Delete "$oa/out/$($officer.Uid)" $joiner) deny
    Assert-Case 'out: the owner takes the member off' (Invoke-Db Delete "$oa/out/$($officer.Uid)" $owner) allow
    Assert-Case 'member: deletes the org' (Stop-Org $joiner $a) deny

    # Roles
    Assert-Case 'role: a made-up one' (Invoke-Db Put "$om/r" $owner 'admiral') deny
    Assert-Case 'role: with a priority' (Invoke-Db Put "$om/r" $owner (New-Marked 'officer')) deny
    Assert-Case 'role: set by an anonymous identity' (Invoke-Db Put "$om/r" $stranger 'officer') deny
    Assert-Case 'role: the owner makes a member officer' (Invoke-Db Put "$om/r" $owner 'officer') allow
    Assert-Case 'role: the owner changes the time of a member''s line' (Invoke-Db Put "$om/at" $owner $sv) deny
    Assert-Case 'role: the owner changes the place of a member''s line' (Invoke-Db Put "$om/p" $owner '3') deny
    Assert-Case 'role: the owner changes a callsign' (Invoke-Db Put "$om/n" $owner 'X') deny
    Assert-Case 'role: the owner makes themself officer' (Invoke-Db Put "$wm/r" $owner 'officer') deny
    Assert-Case 'role: an officer sets one' (Invoke-Db Put "$jm/r" $officer 'officer') deny
    Assert-Case 'role: an officer makes themself owner' (Invoke-Db Put "$om/r" $officer 'owner') deny
    Assert-Case 'role: an officer lowers the owner' (Invoke-Db Put "$wm/r" $officer 'member') deny
    Assert-Case 'invite key: read by an officer' (Invoke-Db Get "orgkeys/$($a.Id)" $officer) allow
    Assert-Case 'org: out read by an officer' (Invoke-Db Get "$oa/out" $officer) allow
    foreach ($n in 23, 25) { Assert-Case "invite key: a new one of $n characters" (Invoke-Db Put "orgkeys/$($a.Id)" $officer (New-Sid $n)) deny }
    Assert-Case 'invite key: a new one with a priority' (Invoke-Db Put "orgkeys/$($a.Id)" $officer (New-Marked (New-Sid 24))) deny
    $a.Invite = New-Sid 24
    Assert-Case 'invite key: a new one by an officer' (Invoke-Db Put "orgkeys/$($a.Id)" $officer $a.Invite) allow

    # Who may be put on out, by whom, and under which name: any callsign, also for a member. The rules do not compare it with
    # their line, or a member could make every removal miss by changing their callsign. Joiner's is SIM HARRIER here.
    $bad = [ordered]@{ 'true' = $true; 'false' = $false; 'a number' = 5; 'a record' = @{ x = 'SIM OUTSIDER' }; 'an empty callsign' = ''; 'a callsign of 41 characters' = 'N' * 41
        'a callsign with <' = 'SIM <b>'; 'a callsign ending in a line break' = "SIM OUTSIDER`n"; 'a priority' = (New-Marked 'SIM OUTSIDER') }
    foreach ($by in @{ n = 'the owner'; u = $owner }, @{ n = 'an officer'; u = $officer }) {
        foreach ($k in $bad.Keys) { Assert-Case "out: $($by.n), with $k" (Invoke-Db Put "$oa/out/$($stranger.Uid)" $by.u $bad[$k]) deny }
        Assert-Case "out: $($by.n), an id with a sign" (Invoke-Db Put "$oa/out/some-one" $by.u 'SIM OUTSIDER') deny
        foreach ($v in 'X', ('Az 09_-' + 'N' * 33)) { Assert-Case "out: $($by.n) puts somebody on it who is not in the org, with a callsign of $($v.Length)" (Invoke-Db Put "$oa/out/$($stranger.Uid)" $by.u $v) allow }
        Assert-Case "out: $($by.n) takes them off" (Invoke-Db Delete "$oa/out/$($stranger.Uid)" $by.u) allow
        Assert-Case "out: $($by.n) puts a member on it under another name" (Invoke-Db Put "$oa/out/$($joiner.Uid)" $by.u 'SIM KESTREL') allow
        Assert-Case "out: $($by.n) puts a member on it under their own" (Invoke-Db Put "$oa/out/$($joiner.Uid)" $by.u 'SIM HARRIER') allow
        Assert-Case "out: $($by.n) takes the member off" (Invoke-Db Delete "$oa/out/$($joiner.Uid)" $by.u) allow
    }
    Assert-Case 'out: an officer puts the owner on it' (Invoke-Db Put "$oa/out/$($owner.Uid)" $officer 'SIM KESTREL') deny
    Assert-Case 'role: the owner makes a second officer' (Invoke-Db Put "$jm/r" $owner 'officer') allow
    Assert-Case 'out: an officer puts another officer on it' (Invoke-Db Put "$oa/out/$($joiner.Uid)" $officer 'SIM HARRIER') deny
    Assert-Case 'out: the owner puts an officer on it' (Invoke-Db Put "$oa/out/$($joiner.Uid)" $owner 'SIM HARRIER') allow

    # Leaving and being removed. The second officer is on out now, so only their line's own rule can refuse the first of these.
    Assert-Case 'remove: an officer removes an officer who is on out' (Invoke-Db Delete $jm $officer) deny
    Assert-Case 'out: an officer takes an officer off' (Invoke-Db Delete "$oa/out/$($joiner.Uid)" $officer) allow
    Assert-Case 'remove: an officer removes an officer' (Send-Out $officer $a $joiner 'SIM HARRIER') deny
    Assert-Case 'leave: the owner' (Invoke-Db Delete $wm $owner) deny
    Assert-Case 'remove: the owner removes themself' (Send-Out $owner $a $owner) deny
    Assert-Case 'remove: an officer removes the owner' (Send-Out $officer $a $owner) deny
    Assert-Case 'remove: the owner, somebody who is not put on out' (Invoke-Db Delete $jm $owner) deny
    $bad = [ordered]@{ 'true instead of a callsign' = $true; 'a number instead of a callsign' = 5; 'a callsign of 41 characters' = 'N' * 41; 'a callsign with <' = 'SIM <b>' }
    foreach ($k in $bad.Keys) { Assert-Case "remove: the owner removes an officer, with $k" (Send-Out $owner $a $joiner $bad[$k]) deny }
    Assert-Case 'remove: the owner removes an officer, under another name than their line''s' (Send-Out $owner $a $joiner 'SIM OTHER') allow
    $r = Invoke-Db Get "$oa/out/$($joiner.Uid)" $officer
    Write-Case ($r.Status -eq 200 -and ($r.Content | ConvertFrom-Json) -ceq 'SIM OTHER') check 'out: an officer reads the callsign that the removal wrote' "HTTP $($r.Status)"
    Assert-Case 'org: members read by one who was removed' (Invoke-Db Get "$oa/members" $joiner) deny
    foreach ($p in 'ops', 'people', 'turnout', 'tasks') { Assert-Case "org: $p read by one who was removed" (Invoke-Db Get "$oa/$p" $joiner) deny }
    Assert-Case 'invite key: read by an officer who was removed' (Invoke-Db Get "orgkeys/$($a.Id)" $joiner) deny
    Assert-Case 'org: their own entry on out read by one who was removed' (Invoke-Db Get "$oa/out/$($joiner.Uid)" $joiner) deny
    Assert-Case 'join: again while on out' (Send-Join $joiner $a) deny
    Assert-Case 'out: an officer takes the removed one off' (Invoke-Db Delete "$oa/out/$($joiner.Uid)" $officer) allow
    Assert-Case 'join: again after that, on the place that still names the org' (Send-Join $joiner $a) allow
    Assert-Case 'role: the owner makes them officer again' (Invoke-Db Put "$jm/r" $owner 'officer') allow
    # As the site does it: with a new invite key in the same write
    $old = $a.Invite
    $a.Invite = New-Sid 24
    Assert-Case 'role: the owner makes an officer member, with a new invite key' (Invoke-Db Patch '' $owner @{ "$jm/r" = 'member'; "orgkeys/$($a.Id)" = $a.Invite }) allow
    Assert-Case 'invite key: read by an officer who was made a member' (Invoke-Db Get "orgkeys/$($a.Id)" $joiner) deny
    Assert-Case 'invite key: written by an officer who was made a member' (Invoke-Db Put "orgkeys/$($a.Id)" $joiner $old) deny
    Assert-Case 'remove: an officer, a member who is not put on out' (Invoke-Db Delete $jm $officer) deny
    foreach ($k in $bad.Keys) { Assert-Case "remove: an officer removes a member, with $k" (Send-Out $officer $a $joiner $bad[$k]) deny }
    Assert-Case 'remove: an officer removes a member, under the name on their line' (Send-Out $officer $a $joiner) allow
    Assert-Case 'out: the owner takes the removed one off' (Invoke-Db Delete "$oa/out/$($joiner.Uid)" $owner) allow
    Assert-Case 'join: a second time again' (Send-Join $joiner $a) allow
    $seat = "accounts/$($joiner.Uid)/in/0"
    Assert-Case 'place: in cleared by a member who stays' (Invoke-Db Delete $seat $joiner) deny
    Assert-Case 'leave: a member' (Invoke-Db Delete $jm $joiner) allow
    Assert-Case 'place: in cleared after leaving' (Invoke-Db Delete $seat $joiner) allow
    Assert-Case 'join: after leaving, on place 1' (Send-Join $joiner $a '1') allow
    # Removed while place 1 names the org, let back in and joined again on place 0: both places name it, and the line counts on 0.
    Assert-Case 'remove: the owner removes a member' (Send-Out $owner $a $joiner) allow
    Assert-Case 'out: the owner lets them back' (Invoke-Db Delete "$oa/out/$($joiner.Uid)" $owner) allow
    Assert-Case 'join: again on place 0, while place 1 still names the org' (Send-Join $joiner $a '0') allow
    $spare = "accounts/$($joiner.Uid)/in/1"
    $r = Invoke-Db Get "accounts/$($joiner.Uid)/in" $joiner
    $got = $r.Content | ConvertFrom-Json
    $p = Invoke-Db Get "$jm/p" $joiner
    Write-Case ($r.Status -eq 200 -and $got[0] -ceq $a.Id -and $got[1] -ceq $a.Id -and $p.Content.Trim() -ceq '"0"') check 'place: two places name the org, and the line counts on place 0' "HTTP $($r.Status)"
    foreach ($who in @{ n = 'another member'; u = $officer }, @{ n = 'an anonymous identity'; u = $stranger }) {
        Assert-Case "place: the left-over one cleared by $($who.n)" (Invoke-Db Delete $spare $who.u) deny
        Assert-Case "place: the one that counts cleared by $($who.n)" (Invoke-Db Delete $seat $who.u) deny
    }
    Assert-Case 'place: the one that counts cleared while a member' (Invoke-Db Delete $seat $joiner) deny
    Assert-Case 'place: both cleared in one write while a member' (Invoke-Db Patch '' $joiner @{ $seat = $null; $spare = $null }) deny
    Assert-Case 'place: the left-over one cleared while a member' (Invoke-Db Delete $spare $joiner) allow
    Assert-Case 'place: the one that counts cleared once it is the only one' (Invoke-Db Delete $seat $joiner) deny
    # The owner clears what the joiners wrote as a whole; one entry among others is only its writer's.
    Assert-Case 'join: one key used is removed by the owner' (Invoke-Db Delete "orgjoins/$($a.Id)/$($joiner.Uid)" $owner) deny
    Assert-Case 'join: the keys used are removed by an officer' (Invoke-Db Delete "orgjoins/$($a.Id)" $officer) deny
    Assert-Case 'join: one key used is removed by the one who used it' (Invoke-Db Delete "orgjoins/$($a.Id)/$($joiner.Uid)" $joiner) allow
    Assert-Case 'join: the keys used are removed by the owner' (Invoke-Db Delete "orgjoins/$($a.Id)" $owner) allow

    # Handing an org over: three places in one write
    $all = Get-HandOver $a $owner $officer
    $k = @($all.Keys)
    $names = 'the profile''s owner', 'the new owner''s role', 'the old owner''s role'
    foreach ($i in 0..2) {
        Assert-Case "hand-over: only $($names[$i])" (Invoke-Db Patch '' $owner @{ $k[$i] = $all[$k[$i]] }) deny
        Assert-Case "hand-over: all but $($names[$i])" (Invoke-Db Patch '' $owner (Without $all $k[$i])) deny
    }
    Assert-Case 'hand-over: by the officer who would get it' (Invoke-Db Patch '' $officer $all) deny
    Assert-Case 'hand-over: to somebody who is not in the org' (Invoke-Db Patch '' $owner (Get-HandOver $a $owner $stranger)) deny
    Assert-Case 'hand-over: with a priority' (Invoke-Db Patch '' $owner (With $all @{ "$oa/profile/by" = (New-Marked $officer.Uid) })) deny
    Assert-Case 'hand-over: all three together' (Invoke-Db Patch '' $owner $all) allow
    $r = Invoke-Db Get "$oa/profile/by" $stranger
    Write-Case ($r.Status -eq 200 -and ($r.Content | ConvertFrom-Json) -ceq $officer.Uid) check 'hand-over: the profile names the new owner' "HTTP $($r.Status)"
    Assert-Case 'hand-over: the old owner sets a role' (Invoke-Db Put "$jm/r" $owner 'officer') deny
    Assert-Case 'hand-over: the old owner deletes the org' (Stop-Org $owner $a) deny
    Assert-Case 'hand-over: the old owner takes it back' (Invoke-Db Patch '' $owner (Get-HandOver $a $officer $owner)) deny
    Assert-Case 'org: made on the place of an org that was handed over' (Send-Org $owner (New-Org) '0' '3') allow
    Assert-Case 'hand-over: back by the new owner' (Invoke-Db Patch '' $officer (Get-HandOver $a $officer $owner)) allow

    # An op that names the org it runs under: owner is the org's owner, officer an officer, joiner a member
    $names = @{ org = $a.Id; on = $a.Name; ot = $a.Tag }
    Test-OrgOp 'made by a member' $joiner $names deny
    Test-OrgOp 'made by an anonymous identity' $creator $names deny
    Test-OrgOp 'made for an org one is not in' $officer @{ org = $b.Id; on = $b.Name; ot = $b.Tag } deny
    Test-OrgOp 'made for an org that does not exist' $owner (With $names @{ org = (New-Sid 16) }) deny
    Test-OrgOp 'with a malformed org' $owner (With $names @{ org = 'x' }) deny
    Test-OrgOp 'with an org that is a number' $owner (With $names @{ org = 5 }) deny
    Test-OrgOp 'with another org''s name' $owner (With $names @{ on = $b.Name }) deny
    Test-OrgOp 'with another org''s tag' $owner (With $names @{ ot = $b.Tag }) deny
    foreach ($f in 'org', 'on', 'ot') {
        Test-OrgOp "without $f" $owner (Without $names $f) deny
        Test-OrgOp "with a priority on $f" $owner (With $names @{ $f = (New-Marked $names[$f]) }) deny
    }
    $code = New-Code; $second = New-Code; $plain = New-Code
    Test-OrgOp 'made by an officer' $officer $names allow $code
    Test-OrgOp 'made by the owner' $owner $names allow $second
    Test-OrgOp 'made without an org' $owner @{} allow $plain
    Assert-Case 'org op: named after the op is made' (Invoke-Db Patch "ops/$plain/meta" $owner $names) deny
    Assert-Case 'org op: only the org named after the op is made' (Invoke-Db Put "ops/$plain/meta/org" $owner $a.Id) deny
    Assert-Case 'org op: changed to another org' (Invoke-Db Patch "ops/$second/meta" $owner @{ org = $b.Id; on = $b.Name; ot = $b.Tag }) deny
    foreach ($f in 'org', 'on', 'ot') { Assert-Case "org op: $f removed" (Invoke-Db Delete "ops/$second/meta/$f" $owner) deny }

    # A player's own line of an op, which needs a page of theirs in that op
    $lines = "accounts/$($joiner.Uid)/ops"
    $own = "$lines/$code"
    $line = @{ s = 'squad'; t0 = $sv; t1 = $sv; n = 'SIM OP'; o = $a.Id; ot = $a.Tag; u = 'ALPHA'; r = 'pilot'; l = 'squad' }
    Assert-Case 'own line: without a page in the op' (Invoke-Db Put $own $joiner $line) deny
    Assert-Case 'own line: a player to act for' (Invoke-Db Put "ops/$code/roster/$($officer.Uid)" $officer @{ handle = '?'; lvl = 'unknown'; seen = $sv }) allow
    Assert-Case 'own line: a page in the op' (Invoke-Db Put "ops/$code/pages/$($joiner.Uid)" $joiner $officer.Uid) allow
    Assert-Case 'own line: of another op, without a page in it' (Invoke-Db Put "$lines/$second" $joiner $line) deny
    Assert-Case 'own line: of an op that does not exist' (Invoke-Db Put "$lines/$(New-Code)" $joiner $line) deny
    Assert-Case 'own line: a malformed code' (Invoke-Db Put "$lines/ABC" $joiner $line) deny
    Assert-Case 'own line: written by someone else' (Invoke-Db Put $own $officer $line) deny
    Assert-Case 'own line: by an anonymous identity' (Invoke-Db Put "accounts/$($creator.Uid)/ops/$code" $creator $line) deny
    Assert-Case 'own line: through the branch' (Invoke-Db Put $lines $joiner @{ $code = $line }) deny
    foreach ($f in 's', 't0', 't1') { Assert-Case "own line: without $f" (Invoke-Db Put $own $joiner (Without $line $f)) deny }
    $bad = [ordered]@{
        'an unknown field' = @{ note = 'x' }; 'hp, a game field' = @{ hp = 76 }; 'a place, a game field' = @{ place = @('Stanton') }
        'a made-up shape' = @{ s = 'army' }; 'a made-up first time' = @{ t0 = 1797970000000 }; 'a made-up last time' = @{ t1 = 1797970000000 }
        'an empty op name' = @{ n = '' }; 'an op name of 41 characters' = @{ n = 'N' * 41 }; 'an op name that is a number' = @{ n = 5 }
        'an org id of 15 characters' = @{ o = 'o' * 15 }; 'an org tag in lower case' = @{ ot = 'rt' }
        'an empty unit' = @{ u = '' }; 'a unit of 25 characters' = @{ u = 'U' * 25 }; 'a made-up role' = @{ r = 'boss' }; 'a made-up lead' = @{ l = 'fleet' }; 'a priority' = $pri
    }
    foreach ($k in $bad.Keys) { Assert-Case "own line: with $k" (Invoke-Db Put $own $joiner (With $line $bad[$k])) deny }
    foreach ($f in @($line.Keys)) { Assert-Case "own line: a priority on $f" (Invoke-Db Put $own $joiner (With $line @{ $f = (New-Marked $line[$f]) })) deny }
    Assert-Case 'own line: with every field' (Invoke-Db Put $own $joiner $line) allow
    Assert-Case 'own line: written whole again, with a new first time' (Invoke-Db Put $own $joiner $line) deny
    Assert-Case 'own line: a new first time' (Invoke-Db Patch $own $joiner @{ t0 = $sv; t1 = $sv }) deny
    Assert-Case 'own line: the last time removed' (Invoke-Db Delete "$own/t1" $joiner) deny
    Assert-Case 'own line: the longest names' (Invoke-Db Patch $own $joiner @{ n = 'N' * 40; u = 'U' * 24; ot = 'RTRTRT'; t1 = $sv }) allow
    foreach ($v in 'member', 'medic', 'marine', 'heavy', 'sniper', 'pilot', 'copilot', 'gunner', 'engineer', 'miner', 'salvager') { Assert-Case "own line: role $v" (Invoke-Db Patch $own $joiner @{ r = $v; t1 = $sv }) allow }
    foreach ($v in 'squad', 'platoon', 'company') { Assert-Case "own line: shape and lead $v" (Invoke-Db Patch $own $joiner @{ s = $v; l = $v; t1 = $sv }) allow }
    Assert-Case 'own line: down to what it needs' (Invoke-Db Patch $own $joiner @{ n = $null; o = $null; ot = $null; u = $null; r = $null; l = $null; t1 = $sv }) allow

    # The org's record of the op: officer owns this op and is an officer of the org
    $rec = @{ s = 'squad'; by = $officer.Uid; t0 = $sv; t1 = $sv; c = 5; n = 'SIM OP' }
    $act = "$oa/ops/$code"
    Assert-Case 'org record: by the org''s owner, who does not own the op' (Invoke-Db Put $act $owner (With $rec @{ by = $owner.Uid })) deny
    Assert-Case 'org record: by a member' (Invoke-Db Put $act $joiner (With $rec @{ by = $joiner.Uid })) deny
    Assert-Case 'org record: by an anonymous identity' (Invoke-Db Put $act $creator (With $rec @{ by = $creator.Uid })) deny
    Assert-Case 'org record: without signing in' (Invoke-Db Put $act $null $rec) deny
    Assert-Case 'org record: of an op of another org' (Invoke-Db Put "orgs/$($b.Id)/ops/$second" $owner (With $rec @{ by = $owner.Uid })) deny
    Assert-Case 'org record: of an op without an org' (Invoke-Db Put "$oa/ops/$plain" $owner (With $rec @{ by = $owner.Uid })) deny
    Assert-Case 'org record: of an op that does not exist' (Invoke-Db Put "$oa/ops/$(New-Code)" $officer $rec) deny
    foreach ($f in 's', 'by', 't0', 't1', 'c') { Assert-Case "org record: without $f" (Invoke-Db Put $act $officer (Without $rec $f)) deny }
    $bad = [ordered]@{
        'an unknown field' = @{ note = 'x' }; 'a made-up shape' = @{ s = 'army' }; 'someone else as its writer' = @{ by = $owner.Uid }
        'a made-up first time' = @{ t0 = 1797970000000 }; 'a made-up last time' = @{ t1 = 1797970000000 }
        'a head count of -1' = @{ c = -1 }; 'a head count of 1001' = @{ c = 1001 }; 'a head count of 1.5' = @{ c = 1.5 }; 'a head count as text' = @{ c = '5' }
        'an empty op name' = @{ n = '' }; 'an op name of 41 characters' = @{ n = 'N' * 41 }; 'a priority' = $pri
    }
    foreach ($k in $bad.Keys) { Assert-Case "org record: with $k" (Invoke-Db Put $act $officer (With $rec $bad[$k])) deny }
    foreach ($f in @($rec.Keys)) { Assert-Case "org record: a priority on $f" (Invoke-Db Put $act $officer (With $rec @{ $f = (New-Marked $rec[$f]) })) deny }
    Assert-Case 'org record: made, with the longest name and the highest head count' (Invoke-Db Put $act $officer (With $rec @{ n = 'N' * 40; c = 1000 })) allow
    Assert-Case 'org record: a later write' (Invoke-Db Patch $act $officer @{ c = 0; t1 = $sv }) allow
    Assert-Case 'org record: a new first time' (Invoke-Db Patch $act $officer @{ t0 = $sv; t1 = $sv }) deny
    Assert-Case 'org record: a later write by the org''s owner' (Invoke-Db Patch $act $owner @{ c = 1; t1 = $sv }) deny

    # Who was there
    $crowd = "$oa/people/$code"
    $count = "$oa/turnout/$($joiner.Uid)/$code"
    $person = @{ n = 'SIM KESTREL'; t = 90; u = 'ALPHA'; r = 'pilot'; l = 'squad'; a = $joiner.Uid }
    foreach ($who in @{ n = 'the org''s owner, who does not own the op'; u = $owner }, @{ n = 'a member'; u = $joiner }, @{ n = 'an anonymous identity'; u = $creator }) {
        Assert-Case "people: by $($who.n)" (Invoke-Db Put $crowd $who.u @{ $member.Uid = $person }) deny
        Assert-Case "turnout: by $($who.n)" (Invoke-Db Put $count $who.u 90) deny
    }
    Assert-Case 'people: of an op of another org' (Invoke-Db Put "orgs/$($b.Id)/people/$second" $owner @{ $member.Uid = @{ n = 'X'; t = 1 } }) deny
    Assert-Case 'turnout: of an op of another org' (Invoke-Db Put "orgs/$($b.Id)/turnout/$($owner.Uid)/$second" $owner 90) deny
    foreach ($v in 'x', 5, $true) { Assert-Case "people: a bare $($v.GetType().Name) instead of records" (Invoke-Db Put $crowd $officer $v) deny }
    Assert-Case 'people: a priority on all of them' (Invoke-Db Put $crowd $officer (With @{ $member.Uid = $person } $pri)) deny
    foreach ($f in 'n', 't') { Assert-Case "people: without $f" (Invoke-Db Put $crowd $officer @{ $member.Uid = (Without $person $f) }) deny }
    $bad = [ordered]@{
        'an unknown field' = @{ hp = 76 }; 'an empty callsign' = @{ n = '' }; 'a callsign of 41 characters' = @{ n = 'N' * 41 }
        '-1 minutes' = @{ t = -1 }; '100001 minutes' = @{ t = 100001 }; '1.5 minutes' = @{ t = 1.5 }; 'minutes as text' = @{ t = '90' }
        'an empty unit' = @{ u = '' }; 'a unit of 25 characters' = @{ u = 'U' * 25 }; 'a made-up role' = @{ r = 'boss' }; 'a made-up lead' = @{ l = 'fleet' }
        'the account of somebody who is not in the org' = @{ a = $stranger.Uid }; 'a path to a part of a member instead of the member' = @{ a = "$($joiner.Uid)/r" }; 'a priority' = $pri
    }
    foreach ($k in $bad.Keys) { Assert-Case "people: with $k" (Invoke-Db Put $crowd $officer @{ $member.Uid = (With $person $bad[$k]) }) deny }
    foreach ($f in @($person.Keys)) { Assert-Case "people: a priority on $f" (Invoke-Db Put $crowd $officer @{ $member.Uid = (With $person @{ $f = (New-Marked $person[$f]) }) }) deny }
    Assert-Case 'people: a record id with a sign' (Invoke-Db Put $crowd $officer @{ 'some-one' = $person }) deny
    Assert-Case 'people: one with every field, one with what it needs' (Invoke-Db Put $crowd $officer @{ $member.Uid = $person; $stranger.Uid = @{ n = 'N' * 40; t = 0 } }) allow
    Assert-Case 'people: one more, with the most minutes' (Invoke-Db Put "$crowd/$($creator.Uid)" $officer @{ n = 'X'; t = 100000 }) allow
    foreach ($v in -1, 100001, 1.5, '90') { Assert-Case "turnout: $v$(if ($v -is [string]) { ' as text' })" (Invoke-Db Put $count $officer $v) deny }
    Assert-Case 'turnout: with a priority' (Invoke-Db Put $count $officer (New-Marked 90)) deny
    Assert-Case 'turnout: of somebody who is not in the org' (Invoke-Db Put "$oa/turnout/$($stranger.Uid)/$code" $officer 90) deny
    foreach ($v in 0, 100000, 90) { Assert-Case "turnout: $v" (Invoke-Db Put $count $officer $v) allow }
    Assert-Case 'org record, people and turnout in one write' (Invoke-Db Patch $oa $officer @{ "ops/$code/t1" = $sv; "people/$code" = @{ $member.Uid = $person }; "turnout/$($joiner.Uid)/$code" = 91 }) allow
    $r = Invoke-Db Get $crowd $joiner
    Write-Case ($r.Status -eq 200 -and ($r.Content | ConvertFrom-Json -AsHashtable)[$member.Uid].t -eq 90) check 'people: a member reads them' "HTTP $($r.Status)"

    # The org's owner does the same for an op of their own
    Assert-Case 'org record: by the org''s owner, for their own op' (Invoke-Db Put "$oa/ops/$second" $owner (With $rec @{ by = $owner.Uid })) allow
    Assert-Case 'people: by the org''s owner, for their own op' (Invoke-Db Put "$oa/people/$second" $owner @{ $member.Uid = $person }) allow
    Assert-Case 'turnout: by the org''s owner, for their own op' (Invoke-Db Put "$oa/turnout/$($joiner.Uid)/$second" $owner 90) allow

    # The op goes to a plain member: its new owner is no officer, and its old owner no longer owns it
    Assert-Case 'org record: the op is offered to a member' (Invoke-Db Put "ops/$code/meta/offer" $officer $joiner.Uid) allow
    Assert-Case 'org record: the member takes the op' (Invoke-Db Patch "ops/$code/meta" $joiner @{ by = $joiner.Uid; offer = $null }) allow
    foreach ($who in @{ n = 'the op''s owner, who is no officer'; u = $joiner }, @{ n = 'an officer who no longer owns the op'; u = $officer }) {
        Assert-Case "org record: by $($who.n)" (Invoke-Db Patch $act $who.u @{ by = $who.u.Uid; t1 = $sv }) deny
        Assert-Case "people: by $($who.n)" (Invoke-Db Put $crowd $who.u @{ $member.Uid = $person }) deny
        Assert-Case "turnout: by $($who.n)" (Invoke-Db Put $count $who.u 92) deny
    }
    Assert-Case 'org record: the op is offered back' (Invoke-Db Put "ops/$code/meta/offer" $joiner $officer.Uid) allow
    Assert-Case 'org record: the officer takes it back' (Invoke-Db Patch "ops/$code/meta" $officer @{ by = $officer.Uid; offer = $null }) allow

    # An officer is made a member while they hold an op of the org
    Assert-Case 'org record: its writer is made a member' (Invoke-Db Put "$om/r" $owner 'member') allow
    Assert-Case 'org record: by the op''s owner, an officer no more' (Invoke-Db Patch $act $officer @{ c = 2; t1 = $sv }) deny
    Assert-Case 'people: by the op''s owner, an officer no more' (Invoke-Db Put $crowd $officer @{ $member.Uid = $person }) deny
    Assert-Case 'turnout: by the op''s owner, an officer no more' (Invoke-Db Put $count $officer 92) deny
    Assert-Case 'tasks: by the op''s owner, an officer no more' (Invoke-Db Put "$oa/tasks/$code" $officer @{ '0' = @{ u = 'A'; t = 'T'; n = 0 } }) deny
    Assert-Case 'invite key: read by the op''s owner, an officer no more' (Invoke-Db Get "orgkeys/$($a.Id)" $officer) deny
    Assert-Case 'org record: they are made an officer again' (Invoke-Db Put "$om/r" $owner 'officer') allow

    # Deleting a record is the org's owner's alone
    $kept = [ordered]@{ ops = $act; people = $crowd; turnout = $count }
    foreach ($k in $kept.Keys) {
        Assert-Case "org's $($k): deleted by an officer, the op's owner" (Invoke-Db Delete $kept[$k] $officer) deny
        Assert-Case "org's $($k): deleted by a member" (Invoke-Db Delete $kept[$k] $joiner) deny
        Assert-Case "org's $($k): the whole branch deleted by the owner" (Invoke-Db Delete "$oa/$k" $owner) deny
    }
    Assert-Case 'org op: ended by its owner' (Stop-Op $code $officer) allow
    Assert-Case 'org record: a write after the op ended' (Invoke-Db Patch $act $officer @{ c = 3; t1 = $sv }) deny
    Assert-Case 'people: a write after the op ended' (Invoke-Db Put $crowd $officer @{ $member.Uid = $person }) deny
    Assert-Case 'turnout: a write after the op ended' (Invoke-Db Put $count $officer 93) deny
    # A line that is there can still be written, as a usage record can
    Assert-Case 'own line: a last write after the op ended' (Invoke-Db Patch $own $joiner @{ t1 = $sv }) allow
    foreach ($k in $kept.Keys) { Assert-Case "org's $($k): deleted by the owner" (Invoke-Db Delete $kept[$k] $owner) allow }
    Assert-Case 'own line: removed by someone else' (Invoke-Db Delete $own $officer) deny
    Assert-Case 'own line: removed by its owner' (Invoke-Db Delete $own $joiner) allow
    # By the one whose page was in the op: the same write was accepted while the op was there.
    Assert-Case 'own line: a new one after the op ended' (Invoke-Db Put $own $joiner $line) deny

    # The end of the org, and of an account
    Assert-Case 'leave: an officer' (Invoke-Db Delete $om $officer) allow
    Assert-Case 'org: members read by one who left' (Invoke-Db Get "$oa/members" $officer) deny
    Assert-Case 'org: deleted by one who left' (Stop-Org $officer $a) deny
    Assert-Case 'org: deleted by its owner, with a member in it' (Stop-Org $owner $a) allow
    Test-Null 'org: nothing is left of its profile once a member was in it' "$oa/profile" $owner
    Assert-Case 'org: members of a deleted org' (Invoke-Db Get "$oa/members" $joiner) deny
    Assert-Case 'join: on the place of the deleted org' (Send-Join $joiner $b '0') allow
    $whole = @{ "accounts/$($joiner.Uid)/n" = $null; "accounts/$($joiner.Uid)/at" = $null; $seat = $null }
    Assert-Case 'account: its parts removed while in an org' (Invoke-Db Patch '' $joiner $whole) deny
    Assert-Case 'account: its parts removed in the write that leaves the org' (Invoke-Db Patch '' $joiner (With $whole @{ "orgs/$($b.Id)/members/$($joiner.Uid)" = $null })) allow
    Test-Null 'account: nothing is left of it' "accounts/$($joiner.Uid)" $joiner

    Invoke-DebriefCases
}

# A list of contracts under the keys "0" and up
function New-Tasks([int]$Count, $Task) { $list = @{}; for ($i = 0; $i -lt $Count; $i++) { $list["$i"] = $Task }; $list }
# The debrief in an org's record of an op, in orgs of its own: those of the org cases are gone or changed hands by now. Owner owns
# the org and one op for it, officer is an officer and owns the other two, joiner is a plain member who owns a second org.
function Invoke-DebriefCases {
    $pri = @{ '.priority' = 'any text' }
    $a = New-Org; $b = New-Org
    $oa = "orgs/$($a.Id)"
    Assert-Case 'debrief: an org for it' (Send-Org $owner $a '2') allow
    Assert-Case 'debrief: an officer to be joins it' (Send-Join $officer $a) allow
    Assert-Case 'debrief: the owner makes them officer' (Invoke-Db Put "$oa/members/$($officer.Uid)/r" $owner 'officer') allow
    Assert-Case 'debrief: an account for the member' (Invoke-Db Patch "accounts/$($joiner.Uid)" $joiner @{ n = 'SIM KESTREL'; at = $sv }) allow
    Assert-Case 'debrief: the member joins it' (Send-Join $joiner $a) allow
    Assert-Case 'debrief: an org of the member''s own' (Send-Org $joiner $b '0' '1') allow
    Invoke-InviteCases $a
    $names = @{ org = $a.Id; on = $a.Name; ot = $a.Tag }
    $code = New-Code; $second = New-Code; $third = New-Code; $plain = New-Code
    Test-OrgOp 'the officer''s, for the debrief' $officer $names allow $code
    Test-OrgOp 'the officer''s second, for the debrief' $officer $names allow $third
    Test-OrgOp 'the owner''s, for the debrief' $owner $names allow $second
    Test-OrgOp 'the owner''s, without an org' $owner @{} allow $plain
    $crowd = "$oa/people/$code"
    $list = "$oa/tasks/$code"
    $act = "$oa/ops/$code"

    # When the record begins. Its first write is refused with any time but the hub's and the op's own beginning.
    $rec = @{ s = 'squad'; by = $officer.Uid; t0 = $sv; t1 = $sv; c = 2; n = 'SIM OP' }
    $r = Invoke-Db Get "ops/$code/meta/created" $officer
    $made = if ($r.Status -eq 200) { $r.Content | ConvertFrom-Json }
    Write-Case ($made -gt 1700000000000) check 'debrief: the op''s beginning is read' "HTTP $($r.Status)"
    foreach ($v in @{ n = 'a millisecond before the op''s beginning'; v = $made - 1 }, @{ n = 'a millisecond after it'; v = $made + 1 }, @{ n = 'the op''s beginning as text'; v = "$made" }) {
        Assert-Case "org record: begins $($v.n)" (Invoke-Db Put $act $officer (With $rec @{ t0 = $v.v })) deny
    }
    Assert-Case 'org record: a priority on the op''s beginning' (Invoke-Db Put $act $officer (With $rec @{ t0 = (New-Marked $made) })) deny
    Assert-Case 'org record: begins at the op''s beginning' (Invoke-Db Put $act $officer (With $rec @{ t0 = $made })) allow
    Assert-Case 'org record: written whole again, with the beginning it has' (Invoke-Db Put $act $officer (With $rec @{ t0 = $made })) allow
    foreach ($v in @{ n = 'the hub''s time'; v = $sv }, @{ n = 'another time'; v = $made + 1 }) {
        Assert-Case "org record: its beginning changed to $($v.n)" (Invoke-Db Put $act $officer (With $rec @{ t0 = $v.v })) deny
    }
    $theirs = With $rec @{ by = $owner.Uid }
    Assert-Case 'org record: begins at the hub''s time' (Invoke-Db Put "$oa/ops/$second" $owner $theirs) allow
    $r = Invoke-Db Get "ops/$second/meta/created" $owner
    $began = if ($r.Status -eq 200) { $r.Content | ConvertFrom-Json }
    Write-Case ($began -gt 1700000000000) check 'debrief: the beginning of the owner''s op is read' "HTTP $($r.Status)"
    Assert-Case 'org record: its beginning changed to the op''s' (Invoke-Db Put "$oa/ops/$second" $owner (With $theirs @{ t0 = $began })) deny

    # A person's line
    $person = @{ n = 'SIM KESTREL'; t = 90; u = 'ALPHA'; r = 'pilot'; l = 'squad'; a = $joiner.Uid }
    $counts = @{ d = 4; k = 2; b = 3; s = 340 }
    $most = [ordered]@{ d = 9999; k = 9999; b = 9999; s = 360000 }
    $full = With $person $counts
    foreach ($f in $most.Keys) {
        foreach ($v in 1.5, -1, ($most[$f] + 1), "$($counts[$f])") {
            Assert-Case "people: $f of $v$(if ($v -is [string]) { ' as text' })" (Invoke-Db Put $crowd $officer @{ $member.Uid = (With $full @{ $f = $v }) }) deny
        }
        Assert-Case "people: a priority on $f" (Invoke-Db Put $crowd $officer @{ $member.Uid = (With $full @{ $f = (New-Marked $counts[$f]) }) }) deny
        Assert-Case "people: only $f, at its most" (Invoke-Db Put $crowd $officer @{ $member.Uid = (With $person @{ $f = $most[$f] }) }) allow
    }
    Assert-Case 'people: an unknown field beside the counts' (Invoke-Db Put $crowd $officer @{ $member.Uid = (With $full @{ hp = 76 }) }) deny
    Assert-Case 'people: counts by a member who does not own the op' (Invoke-Db Put $crowd $joiner @{ $member.Uid = $full }) deny
    Assert-Case 'people: no counts' (Invoke-Db Put $crowd $officer @{ $member.Uid = $person }) allow
    Assert-Case 'people: all four counts' (Invoke-Db Put $crowd $officer @{ $member.Uid = $full }) allow

    # The contracts
    $task = @{ u = 'ALPHA'; t = 'Clear the outpost'; n = 3; c = $true }
    $one = New-Tasks 1 $task
    foreach ($k in '60', '00', '07', '100', 'x') { Assert-Case "tasks: the key $k" (Invoke-Db Put $list $officer (With $one @{ $k = $task })) deny }
    foreach ($f in 'u', 't', 'n') { Assert-Case "tasks: without $f" (Invoke-Db Put $list $officer @{ '0' = (Without $task $f) }) deny }
    $bad = [ordered]@{
        'an empty squad' = @{ u = '' }; 'a squad of 25 characters' = @{ u = 'U' * 25 }; 'a squad that is a number' = @{ u = 5 }
        'an empty title' = @{ t = '' }; 'a title of 81 characters' = @{ t = 'T' * 81 }; 'a title that is a number' = @{ t = 5 }
        '100 objectives' = @{ n = 100 }; '-1 objectives' = @{ n = -1 }; '1.5 objectives' = @{ n = 1.5 }; 'objectives as text' = @{ n = '3' }
        'finished as false' = @{ c = $false }; 'finished as text' = @{ c = 'true' }
        'an empty end' = @{ e = '' }; 'an end that is not known' = @{ e = 'x' }; 'both ends' = @{ e = 'qf' }; 'an end that is no text' = @{ e = $true }
        'an unknown field' = @{ m = 5 }; 'a priority' = $pri
    }
    foreach ($k in $bad.Keys) { Assert-Case "tasks: with $k" (Invoke-Db Put $list $officer @{ '0' = (With $task $bad[$k]) }) deny }
    foreach ($f in @($task.Keys)) { Assert-Case "tasks: a priority on $f" (Invoke-Db Put $list $officer @{ '0' = (With $task @{ $f = (New-Marked $task[$f]) }) }) deny }
    Assert-Case 'tasks: a priority on e' (Invoke-Db Put $list $officer @{ '0' = (With (Without $task 'c') @{ e = (New-Marked 'q') }) }) deny
    foreach ($v in 'q', 'f') { Assert-Case "tasks: one that ended as $v" (Invoke-Db Put $list $officer (New-Tasks 1 (With (Without $task 'c') @{ e = $v }))) allow }
    Assert-Case 'tasks: a priority on all of them' (Invoke-Db Put $list $officer (With $one $pri)) deny
    Assert-Case 'tasks: a bare text instead of the list' (Invoke-Db Put $list $officer 'x') deny
    foreach ($who in @{ n = 'the org''s owner, who does not own the op'; u = $owner }, @{ n = 'a member who does not own it'; u = $joiner }, @{ n = 'an anonymous identity'; u = $creator }, @{ n = 'nobody'; u = $null }) {
        Assert-Case "tasks: by $($who.n)" (Invoke-Db Put $list $who.u $one) deny
    }
    Assert-Case 'tasks: through the branch' (Invoke-Db Put "$oa/tasks" $officer @{ $code = $one }) deny
    Assert-Case 'tasks: of an op without an org' (Invoke-Db Put "$oa/tasks/$plain" $owner $one) deny
    Assert-Case 'tasks: of an op that does not exist' (Invoke-Db Put "$oa/tasks/$(New-Code)" $officer $one) deny
    Assert-Case 'tasks: sixty of the longest' (Invoke-Db Put $list $officer (New-Tasks 60 @{ u = 'U' * 24; t = 'T' * 80; n = 99; c = $true })) allow
    # The site cuts a title at 80 as JavaScript counts: a sign outside the first 65536 is two. Read back, so that no sign was lost on the way.
    $title = ([string][char]0xE9 * 20) + ([string][char]0x661F * 20) + ([char]::ConvertFromUtf32(0x1F680) * 20)
    Assert-Case 'tasks: a title of 80 with accents, Chinese characters and emoji' (Invoke-Db Put $list $officer (New-Tasks 1 (With $task @{ t = $title }))) allow
    $r = Invoke-Db Get "$list/0/t" $officer
    Write-Case ($r.Status -eq 200 -and ($r.Content | ConvertFrom-Json) -ceq $title) check 'tasks: that title is read as it was written' "HTTP $($r.Status)"
    Assert-Case 'tasks: one that is not finished, with the shortest names' (Invoke-Db Put $list $officer (New-Tasks 1 @{ u = 'A'; t = 'T'; n = 0 })) allow
    Assert-Case 'tasks: one' (Invoke-Db Put $list $officer $one) allow
    Assert-Case 'tasks: by the org''s owner, for their own op' (Invoke-Db Put "$oa/tasks/$second" $owner $one) allow
    $r = Invoke-Db Get "$list/0" $joiner
    $got = if ($r.Status -eq 200) { $r.Content | ConvertFrom-Json }
    Write-Case ($got.u -ceq 'ALPHA' -and $got.t -ceq 'Clear the outpost' -and $got.n -eq 3 -and $got.c -eq $true) check 'tasks: a member reads them' "HTTP $($r.Status)"
    Assert-Case 'tasks: read by an anonymous identity' (Invoke-Db Get $list $stranger) deny
    Assert-Case 'tasks: read without signing in' (Invoke-Db Get $list $null) deny
    foreach ($who in @{ n = 'an officer who does not own the op'; u = $officer }, @{ n = 'a member who does not own it'; u = $joiner }) { Assert-Case "tasks: deleted by $($who.n)" (Invoke-Db Delete "$oa/tasks/$second" $who.u) deny }
    foreach ($n in 'the op''s owner', 'the op''s owner, when there are none') { Assert-Case "tasks: deleted by an officer, $n" (Invoke-Db Delete $list $officer) allow }
    Test-Null 'tasks: nothing is left of them' $list $officer
    Assert-Case 'tasks: written again after that' (Invoke-Db Put $list $officer $one) allow

    # The op goes to the plain member, who then leaves the org and still leads their own
    Assert-Case 'debrief: the op is offered to the member' (Invoke-Db Put "ops/$code/meta/offer" $officer $joiner.Uid) allow
    Assert-Case 'debrief: the member takes the op' (Invoke-Db Patch "ops/$code/meta" $joiner @{ by = $joiner.Uid; offer = $null }) allow
    foreach ($who in @{ n = 'the op''s owner, a plain member'; u = $joiner }, @{ n = 'an officer who no longer owns the op'; u = $officer }) {
        Assert-Case "tasks: by $($who.n)" (Invoke-Db Put $list $who.u $one) deny
        Assert-Case "tasks: deleted by $($who.n)" (Invoke-Db Delete $list $who.u) deny
        Assert-Case "people: counts by $($who.n)" (Invoke-Db Put $crowd $who.u @{ $member.Uid = $full }) deny
    }
    foreach ($p in 'tasks', 'people') {
        $body = if ($p -eq 'tasks') { $one } else { @{ $member.Uid = (With @{ n = 'X'; t = 1 } $counts) } }
        Assert-Case "$($p): in the org the op's owner leads, which the op is not run for" (Invoke-Db Put "orgs/$($b.Id)/$p/$code" $joiner $body) deny
    }
    Assert-Case 'debrief: the member leaves the org' (Invoke-Db Delete "$oa/members/$($joiner.Uid)" $joiner) allow
    Assert-Case 'tasks: by the op''s owner, who leads another org' (Invoke-Db Put $list $joiner $one) deny
    Assert-Case 'tasks: deleted by the op''s owner, who leads another org' (Invoke-Db Delete $list $joiner) deny
    Assert-Case 'tasks: read by the op''s owner, who leads another org' (Invoke-Db Get $list $joiner) deny
    Assert-Case 'debrief: the op is offered back' (Invoke-Db Put "ops/$code/meta/offer" $joiner $officer.Uid) allow
    Assert-Case 'debrief: the officer takes it back' (Invoke-Db Patch "ops/$code/meta" $officer @{ by = $officer.Uid; offer = $null }) allow

    # The write that ends the op carries the last record: one wrong part takes all of it
    $last = @{
        $act = (With $rec @{ t0 = $made }); $crowd = @{ $officer.Uid = (With @{ n = 'SIM HARRIER'; t = 90; a = $officer.Uid } $most); $member.Uid = @{ n = 'X'; t = 0 } }
        "$oa/turnout/$($officer.Uid)/$code" = 90; $list = (New-Tasks 60 $task); "ops/$code" = $null; "ended/$code" = $true
    }
    Assert-Case 'debrief: the op ended with sixty-one contracts' (Invoke-Db Patch '' $officer (With $last @{ $list = (New-Tasks 61 $task) })) deny
    # Its lines are those of the write that is taken, but for the count: $person names the account of the member, who has left the org.
    $wrong = With $last[$crowd] @{ $member.Uid = (With $last[$crowd][$member.Uid] @{ d = 10000 }) }
    Assert-Case 'debrief: the op ended with a count out of range and its contracts cleared' (Invoke-Db Patch '' $officer (With $last @{ $list = $null; $crowd = $wrong })) deny
    Assert-Case 'debrief: the op ended with the whole record' (Invoke-Db Patch '' $officer $last) allow
    Test-Null 'debrief: the op is gone' "ops/$code" $officer
    Assert-Case 'tasks: a write after the op ended' (Invoke-Db Put $list $officer $one) deny
    Assert-Case 'tasks: deleted after the op ended by an officer, who owned it' (Invoke-Db Delete $list $officer) deny
    # A board without contracts sends null for them, and the op ends all the same
    Assert-Case 'tasks: of the officer''s second op' (Invoke-Db Put "$oa/tasks/$third" $officer $one) allow
    Assert-Case 'debrief: an op ended with its people, and its contracts cleared' (Invoke-Db Patch '' $officer @{
        "$oa/ops/$third" = $rec; "$oa/people/$third" = @{ $member.Uid = (With @{ n = 'X'; t = 1 } $counts) }; "$oa/tasks/$third" = $null; "ops/$third" = $null; "ended/$third" = $true
    }) allow
    Test-Null 'debrief: that op is gone' "ops/$third" $officer
    Test-Null 'debrief: its contracts are gone' "$oa/tasks/$third" $officer

    # A record is dropped with its contracts, and nothing of the ops stays
    foreach ($c in $code, $second, $third) {
        Assert-Case 'debrief: a record deleted by the org''s owner' (Invoke-Db Patch $oa $owner @{ "ops/$c" = $null; "people/$c" = $null; "tasks/$c" = $null; "turnout/$($officer.Uid)/$c" = $null }) allow
    }
    foreach ($p in 'ops', 'people', 'tasks', 'turnout') { Test-Null "debrief: nothing is left of the org's $p" "$oa/$p" $owner }
}

$left = 0
try {
    Invoke-Cases
}
finally {
    $removed = 0
    foreach ($c in $script:codes) {
        # A dropped request must not leave an op behind, so each code gets three tries.
        $state = 'open'
        for ($try = 1; $try -le 3 -and $state -eq 'open'; $try++) {
            $r = Invoke-Db Get "ops/$c" $creator
            if ($r.Status -eq 200 -and $r.Content.Trim() -eq 'null') { $state = 'gone'; break }
            # An op of the org cases belongs to one of the signed-up identities
            $holder = if ($r.Status -eq 200) { Find-User ($r.Content | ConvertFrom-Json -AsHashtable).meta.by } else { $creator }
            $d = Stop-Op $c $holder
            if ($d.Status -eq 200) { $state = 'gone'; $removed++ } else { Start-Sleep -Seconds 1 }
        }
        if ($state -eq 'open') { $left++; "clean-up: op $c is still there or could not be checked (read HTTP $($r.Status), end HTTP $($d.Status))" }
    }
    # Read back rather than remembered, so a tombstone whose answer was lost is listed as well.
    $tombstones = @()
    foreach ($c in $script:codes) {
        $r = Invoke-Db Get "ended/$c" $creator
        if ($r.Status -ne 200) { $left++; "clean-up: could not check the tombstone of $c (HTTP $($r.Status))" }
        elseif ($r.Content.Trim() -ne 'null') { $tombstones += $c }
    }
    foreach ($x in $script:strays) {
        if ($x.Refused) { continue }
        $d = Invoke-Db Delete $x.Path $creator
        if ($d.Status -eq 200) { $removed++ } else { $left++; "clean-up: $($x.Path) may hold data and could not be deleted (HTTP $($d.Status))" }
    }
    # Read back one by one, so an org whose answer was lost is found as well
    $orgsGone = [System.Collections.Generic.HashSet[string]]::new()
    foreach ($o in $script:orgs) {
        if (Remove-Org $o.Id $o.Key) { [void]$orgsGone.Add($o.Id) } else { $left++; "clean-up: org $($o.Id) is still there or could not be checked" }
    }
    foreach ($who in $owner, $officer, $joiner) {
        if (-not (Remove-Account $who)) { $left++; 'clean-up: the account of a test identity is still there or could not be checked' }
    }
    "clean-up: $removed more ops ended by their owner, $left problems"
    "orgs: $($script:orgsMade.Count) made, $(@($script:orgsMade | Where-Object { $orgsGone.Contains($_) }).Count) removed"
    "marks this run leaves under /orggone: $($script:orgMarks -join ', ')"
    "usage records this run leaves under /log: $($script:records -join ', ')"
    "requests sent again after no answer: $($script:resent)"
    "tombstones this run leaves under /ended: $($tombstones -join ', ')"
}
"$($script:failed) failed of $($script:total)"
if ($script:failed -or $left) { exit 1 }
