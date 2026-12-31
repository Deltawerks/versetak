//! One `Game.log` line in, at most one event out. Pure: no I/O, no clock.
//!
//! A line is matched against the rules with cheap substring checks before its
//! timestamp is parsed; a session log runs to hundreds of megabytes and nearly
//! every line matches nothing, so those lines never reach the date parser.

use chrono::NaiveDateTime;
use vt_core::{ContractEnd, LogEvent, Severity};

/// Only this form of a notification is read. The game repeats each one on
/// `<UpdateNotificationItem>` lines, which must not fire the event again.
const NOTIFICATION: &str = "<SHUDEvent_OnNotification> Added notification \"";
const JOINED: &str = "You have joined channel '";
const LEFT: &str = "You have left the channel '";
const CHANNEL_END: &str = "'.";
const INJURY: &str = " Injury Detected - ";
const SEPARATOR: &str = " - ";
const TIER: &str = "Tier ";
const INCAPACITATED: &str = "Incapacitated";
const SHARD: &str = "<Update Shard Id> New Shard Id: ";
const SHARD_END: &str = ". Old Shard Id";
const LOGIN: &str = "<CLoginSession>";
const HANDLE: &str = "handle[";
const ACCEPTED: &str = "Contract Accepted:";
const SHARED: &str = "Contract Shared:";
const QUEUED: &str = " to queue";
const TITLE_END: &str = ": \" [";
/// No contract has a longer title, in bytes.
const LONGEST_TITLE: usize = 1_000;
const NOTICE_MISSION: &str = "MissionId: [";
/// The game writes `<EndMission>` errors too; those end nothing.
const MISSION_ENDED: &str = "<EndMission> Ending mission for player. MissionId[";
const PLAYER: &str = " Player[";
const COMPLETION: &str = " CompletionType[";

/// Parses one log line into its timestamp (Unix milliseconds, UTC) and event.
/// Returns `None` for lines without a leading `<YYYY-MM-DDTHH:MM:SS.mmmZ>`
/// timestamp and for lines that carry no event VerseTAK reads.
pub fn parse_line(line: &str) -> Option<(u64, LogEvent)> {
    // The rules first: the markers never occur inside the leading timestamp.
    let rest = line.get(STAMP_LEN..)?.trim_end();
    let event = if let Some(i) = rest.find(NOTIFICATION) {
        notification(&rest[i + NOTIFICATION.len()..])?
    } else if let Some(i) = rest.find(SHARD) {
        shard(&rest[i + SHARD.len()..])?
    } else if rest.contains(LOGIN) {
        handle(rest)?
    } else {
        let i = rest.find(MISSION_ENDED)?;
        mission_ended(&rest[i + MISSION_ENDED.len()..])?
    };
    Some((line_timestamp(line)?, event))
}

/// The length of `<2026-12-21T20:30:30.100Z>`.
const STAMP_LEN: usize = 26;

/// The time of a log line: its leading `<YYYY-MM-DDTHH:MM:SS.mmmZ>` stamp in Unix
/// milliseconds (UTC), whatever the rest of the line says. `None` when the line
/// does not start with a valid stamp.
pub fn line_timestamp(line: &str) -> Option<u64> {
    let inner = line.strip_prefix('<')?.get(..24)?;
    line.get(25..)?.strip_prefix('>')?;
    let b = inner.as_bytes();
    if b[10] != b'T' || b[19] != b'.' || b[23] != b'Z' || !b[20..23].iter().all(u8::is_ascii_digit)
    {
        return None;
    }
    let dt = NaiveDateTime::parse_from_str(&inner[..19], "%Y-%m-%dT%H:%M:%S").ok()?;
    let millis: u64 = inner[20..23].parse().ok()?;
    let secs = u64::try_from(dt.and_utc().timestamp()).ok()?;
    Some(secs * 1000 + millis)
}

/// `text` is everything after `Added notification "`.
fn notification(text: &str) -> Option<LogEvent> {
    if let Some(name) = text.strip_prefix(JOINED) {
        return channel(name).map(LogEvent::ChannelJoined);
    }
    if let Some(name) = text.strip_prefix(LEFT) {
        return channel(name).map(LogEvent::ChannelLeft);
    }
    if let Some(text) = text
        .strip_prefix(ACCEPTED)
        .or_else(|| text.strip_prefix(SHARED))
    {
        return contract_title(text);
    }
    if text.starts_with(INCAPACITATED) {
        return Some(LogEvent::Incapacitated);
    }
    if text.contains(INJURY) {
        return injury(text);
    }
    None
}

/// The channel text runs to the `'.` that ends the line, so a name may itself
/// contain apostrophes. Kept as one opaque string.
fn channel(name: &str) -> Option<String> {
    let name = name.strip_suffix(CHANNEL_END)?;
    (!name.is_empty()).then(|| name.to_string())
}

/// `Minor Injury Detected - Left arm - Tier 3 Treatment Required : ...`
fn injury(text: &str) -> Option<LogEvent> {
    let (severity, rest) = text.split_once(INJURY)?;
    let severity = match severity {
        "Minor" => Severity::Minor,
        "Moderate" => Severity::Moderate,
        "Severe" => Severity::Severe,
        _ => return None,
    };
    let (part, rest) = rest.split_once(SEPARATOR)?;
    let digit = rest.strip_prefix(TIER)?.chars().next()?.to_digit(10)?;
    if part.is_empty() {
        return None;
    }
    Some(LogEvent::Injury {
        severity,
        part: part.to_string(),
        tier: u8::try_from(digit).ok()?,
    })
}

/// ` Test Haul <EM4>[100 Rep]</EM4>: " [42] to queue. New queue size: 1, MissionId: [...], ...`
fn contract_title(text: &str) -> Option<LogEvent> {
    // From the end, because the title is free text that may hold colons.
    let (notice, rest) = text.rsplit_once(QUEUED)?;
    let (title, _) = notice.rsplit_once(TITLE_END)?;
    let (_, id) = rest.split_once(NOTICE_MISSION)?;
    let (id, _) = id.split_once(']')?;
    let title = without_markup(title).trim().to_string();
    let fits = (1..=LONGEST_TITLE).contains(&title.len());
    (!id.is_empty() && fits).then(|| LogEvent::ContractTitle {
        id: id.to_string(),
        title,
    })
}

/// The text without its `<...>` tags. A `<` that no `>` closes stays.
fn without_markup(text: &str) -> String {
    let mut left = String::with_capacity(text.len());
    // Where in `left` the tag began that the next `>` closes.
    let mut tag = None;
    for c in text.chars() {
        match (c, tag) {
            ('>', Some(start)) => {
                left.truncate(start);
                tag = None;
                continue;
            }
            ('<', _) => tag = Some(left.len()),
            _ => {}
        }
        left.push(c);
    }
    left
}

/// `<uuid>] Player[TESTPILOT] PlayerId[1] CompletionType[Abandon] Reason[Player left] ...`
fn mission_ended(text: &str) -> Option<LogEvent> {
    let (id, rest) = text.split_once(']')?;
    let (_, rest) = rest.split_once(PLAYER)?;
    let (player, rest) = rest.split_once(']')?;
    let (_, rest) = rest.split_once(COMPLETION)?;
    let how = match rest.split_once(']')?.0 {
        "Abandon" => ContractEnd::Quit,
        "Fail" => ContractEnd::Failed,
        _ => return None,
    };
    (!id.is_empty() && !player.is_empty()).then(|| LogEvent::ContractEnded {
        id: id.to_string(),
        player: player.to_string(),
        how,
    })
}

/// `pub_use1b_12345678_100. Old Shard Id ...`
fn shard(text: &str) -> Option<LogEvent> {
    let (id, _) = text.split_once(SHARD_END)?;
    (!id.is_empty()).then(|| LogEvent::Shard(id.to_string()))
}

/// `... handle[TESTPILOT] hub[1] ...`
fn handle(rest: &str) -> Option<LogEvent> {
    let (_, after) = rest.split_once(HANDLE)?;
    let (name, _) = after.split_once(']')?;
    (!name.is_empty()).then(|| LogEvent::Handle(name.to_string()))
}

#[cfg(test)]
mod tests {
    use super::without_markup;

    #[test]
    fn a_long_run_of_open_tags_stays_and_takes_no_time() {
        // A scan of the rest for each `<` would take minutes for the longer one.
        for length in [5_000, 1_000_000] {
            let open = "<".repeat(length);
            assert!(without_markup(&open) == open, "{length}");
            let closed = without_markup(&format!("{open}EM4>Test Haul"));
            assert!(closed == format!("{}Test Haul", &open[1..]), "{length}");
        }
        assert_eq!(without_markup("a > b <EM4>c</EM4> < d"), "a > b c < d");
    }
}
