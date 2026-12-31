use chrono::NaiveDate;
use vt_core::{ContractEnd, LogEvent, Severity};
use vt_gamelog::{line_timestamp, parse_line};

const JOIN: &str = r#"<2026-12-21T20:30:30.100Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have joined channel 'Aegis Sabre Firebird : WINGMATE'."#;
const LEFT: &str = r#"<2026-12-21T20:32:00.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have left the channel 'Aegis Sabre Firebird : WINGMATE'."#;
const REPEAT: &str = r#"<2026-12-21T20:30:30.103Z> [Notice] <UpdateNotificationItem> Notification "You have joined channel 'Aegis Sabre Firebird : WINGMATE'."#;
const INJURY: &str = r#"<2026-12-21T05:45:30.400Z> [Notice] <SHUDEvent_OnNotification> Added notification "Minor Injury Detected - Left arm - Tier 3 Treatment Required : " [45] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#;
const SHARD: &str = "<2026-12-21T19:58:30.500Z> [Notice] <Update Shard Id> New Shard Id: pub_use1b_12345678_100. Old Shard Id [Team_OnlineTech][Telemetry][Services]";
const LOGIN: &str = "<2026-12-21T19:58:05.250Z> [Notice] <CLoginSession> [CompleteAuthentication] {success} Fully authenticated : handle[TESTPILOT] hub[1] in 9.5s [Team_GameServices][Login]";

/// Unix milliseconds (UTC) for a 2026-12-21 timestamp, computed with chrono.
fn ms(h: u32, m: u32, s: u32, milli: u32) -> u64 {
    let t = NaiveDate::from_ymd_opt(2026, 12, 21)
        .unwrap()
        .and_hms_milli_opt(h, m, s, milli)
        .unwrap()
        .and_utc()
        .timestamp_millis();
    u64::try_from(t).unwrap()
}

fn channel() -> String {
    "Aegis Sabre Firebird : WINGMATE".to_string()
}

#[test]
fn join() {
    assert_eq!(ms(20, 30, 30, 100), 1_797_885_030_100);
    assert_eq!(
        parse_line(JOIN),
        Some((ms(20, 30, 30, 100), LogEvent::ChannelJoined(channel())))
    );
}

#[test]
fn left() {
    assert_eq!(
        parse_line(LEFT),
        Some((ms(20, 32, 0, 0), LogEvent::ChannelLeft(channel())))
    );
}

#[test]
fn repeated_notification_line_is_ignored() {
    assert_eq!(parse_line(REPEAT), None);
}

#[test]
fn injury() {
    assert_eq!(
        parse_line(INJURY),
        Some((
            ms(5, 45, 30, 400),
            LogEvent::Injury {
                severity: Severity::Minor,
                part: "Left arm".into(),
                tier: 3,
            }
        ))
    );
}

#[test]
fn shard() {
    assert_eq!(
        parse_line(SHARD),
        Some((
            ms(19, 58, 30, 500),
            LogEvent::Shard("pub_use1b_12345678_100".into())
        ))
    );
}

#[test]
fn login_handle() {
    assert_eq!(
        parse_line(LOGIN),
        Some((ms(19, 58, 5, 250), LogEvent::Handle("TESTPILOT".into())))
    );
}

#[test]
fn incapacitated_notice() {
    let line = r#"<2026-12-21T21:00:00.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Incapacitated : " [46] to queue. New queue size: 1"#;
    assert_eq!(
        parse_line(line),
        Some((ms(21, 0, 0, 0), LogEvent::Incapacitated))
    );
}

#[test]
fn channel_name_containing_an_apostrophe() {
    let line = r#"<2026-12-21T20:30:30.100Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have joined channel 'Origin 890 Jump : O'BRIEN'."#;
    assert_eq!(
        parse_line(line),
        Some((
            ms(20, 30, 30, 100),
            LogEvent::ChannelJoined("Origin 890 Jump : O'BRIEN".into())
        ))
    );
}

#[test]
fn trailing_carriage_return_and_spaces_are_tolerated() {
    let line = format!("{JOIN}  \r");
    assert_eq!(
        parse_line(&line),
        Some((ms(20, 30, 30, 100), LogEvent::ChannelJoined(channel())))
    );
}

#[test]
fn unrelated_and_malformed_lines_return_none() {
    let no_timestamp = r#"[Notice] <SHUDEvent_OnNotification> Added notification "You have joined channel 'Aegis Sabre Firebird : WINGMATE'."#;
    let bad_timestamp = r#"<2026-12-21 20:30:30> [Notice] <SHUDEvent_OnNotification> Added notification "You have joined channel 'Aegis Sabre Firebird : WINGMATE'."#;
    let vehicle = "<2026-12-21T20:40:00.000Z> [Notice] <Vehicle Destroyed> CVehicle::OnAdvanceDestroyLevel: Vehicle 'AEGS_Sabre_Firebird_123' [123] in zone 'OOC_Stanton' [Team_VehicleFeatures][Vehicle]";
    for line in ["", "garbage", no_timestamp, bad_timestamp, vehicle] {
        assert_eq!(parse_line(line), None, "line: {line:?}");
    }
}

#[test]
fn line_timestamp_reads_any_stamped_line() {
    assert_eq!(
        line_timestamp("<2026-12-21T20:30:30.100Z> [Notice] <Something Else> not an event"),
        Some(ms(20, 30, 30, 100))
    );
    assert_eq!(line_timestamp(SHARD), Some(ms(19, 58, 30, 500)));
    assert_eq!(line_timestamp(""), None);
    assert_eq!(line_timestamp("no stamp here"), None);
    assert_eq!(line_timestamp("<2026-12-21 20:30:30.100Z> x"), None);
    assert_eq!(line_timestamp("<2026-12-21T20:30:30.100Z"), None);
    assert_eq!(line_timestamp("<2026-13-21T20:30:30.100Z> month 13"), None);
}

const MISSION: &str = "00000000-0000-4000-8000-000000000001";

/// A contract notice as the game writes it; `text` is what stands before the closing `: "`.
fn contract_notice(text: &str, mission: &str) -> String {
    format!(
        r#"<2026-12-21T20:30:30.100Z> [Notice] <SHUDEvent_OnNotification> Added notification "{text}: " [42] to queue. New queue size: 1, MissionId: [{mission}], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#
    )
}

#[test]
fn an_accepted_or_shared_contract_tells_its_title() {
    for (text, title) in [
        (
            "Contract Accepted:  Vanduul-Tech Smugglers <EM4>[100 Rep]</EM4>",
            "Vanduul-Tech Smugglers [100 Rep]",
        ),
        (
            "Contract Shared: Hunt Down ~mission(TargetName) <EM4>[175 Rep]</EM4>",
            "Hunt Down ~mission(TargetName) [175 Rep]",
        ),
        (
            "Contract Accepted: RSI Disc. Month: Constellation Rental Offer",
            "RSI Disc. Month: Constellation Rental Offer",
        ),
        (
            r#"Contract Accepted: Bring it: " [1] to queue"#,
            r#"Bring it: " [1] to queue"#,
        ),
        ("Contract Accepted: Fewer < <EM4>5</EM4>", "Fewer < 5"),
        (
            "Contract Accepted: Minor Injury Detected - Help",
            "Minor Injury Detected - Help",
        ),
        (
            "Contract Accepted: Récupérer la cargaison <EM4>[收集]</EM4>",
            "Récupérer la cargaison [收集]",
        ),
        (
            "Contract Accepted: Find MissionId: [7]",
            "Find MissionId: [7]",
        ),
    ] {
        let event = LogEvent::ContractTitle {
            id: MISSION.into(),
            title: title.into(),
        };
        assert_eq!(
            parse_line(&contract_notice(text, MISSION)),
            Some((ms(20, 30, 30, 100), event)),
            "{text}"
        );
    }
}

#[test]
fn other_contract_notices_and_those_without_a_title_or_a_mission_tell_none() {
    for text in [
        "Contract Failed: Handle Vanduul Attack on Ship <EM4>[300 Rep] [BP]*</EM4>",
        "Contract Complete: Test Haul",
        "Contract Withdrawn: Test Haul",
        "Contract Available: Test Haul",
        "Contract Accepted: ",
        "Contract Accepted: <EM4></EM4> ",
    ] {
        assert_eq!(parse_line(&contract_notice(text, MISSION)), None, "{text}");
    }
    let accepted = contract_notice("Contract Accepted: Test Haul", "");
    assert_eq!(parse_line(&accepted), None);
    let whole = contract_notice("Contract Accepted: Test Haul", MISSION);
    for last in [" to queue", "MissionId", "MissionId: [", "MissionId: [0000"] {
        let cut_off = &whole[..whole.find(last).unwrap() + last.len()];
        assert_eq!(parse_line(cut_off), None, "cut after {last}");
    }
}

#[test]
fn a_title_is_at_most_a_thousand_bytes_long() {
    let titled = |title: &str| {
        let notice = contract_notice(&format!("Contract Accepted: {title}"), MISSION);
        parse_line(&notice).is_some()
    };
    assert!(titled(&"x".repeat(1_000)));
    assert!(!titled(&"x".repeat(1_001)));
    assert!(!titled(&"\u{e9}".repeat(501)), "two bytes each");
}

fn mission_end(completion: &str) -> String {
    format!(
        "<2026-12-21T20:32:00.000Z> [Notice] <EndMission> Ending mission for player. MissionId[{MISSION}] Player[TESTPILOT] PlayerId[200000000001] CompletionType[{completion}] Reason[Player left] [Team_MissionFeatures][Missions]"
    )
}

#[test]
fn a_mission_that_ends_by_abandon_or_fail_is_quit_or_failed() {
    for (completion, how) in [
        ("Abandon", ContractEnd::Quit),
        ("Fail", ContractEnd::Failed),
    ] {
        let event = LogEvent::ContractEnded {
            id: MISSION.into(),
            player: "TESTPILOT".into(),
            how,
        };
        assert_eq!(
            parse_line(&mission_end(completion)),
            Some((ms(20, 32, 0, 0), event))
        );
    }
}

#[test]
fn any_other_end_of_a_mission_is_no_event() {
    for completion in ["Complete", "Deactivate", ""] {
        assert_eq!(parse_line(&mission_end(completion)), None, "{completion}");
    }
    let error = format!(
        "<2026-12-21T20:32:00.000Z> [Error] <EndMission> Couldn't find active mission for player. MissionId[{MISSION}] Player[TESTPILOT] PlayerId[200000000001] [Team_MissionFeatures][Missions]"
    );
    assert_eq!(parse_line(&error), None);
    let quit = mission_end("Abandon");
    for (part, empty) in [(MISSION, ""), ("TESTPILOT", "")] {
        assert_eq!(parse_line(&quit.replace(part, empty)), None, "no {part}");
    }
}

#[test]
fn an_event_without_a_valid_stamp_is_not_parsed() {
    let unstamped = SHARD.replacen("<2026-12-21T19:58:30.500Z>", "<garbage>", 1);
    assert_eq!(parse_line(&unstamped), None);
}
