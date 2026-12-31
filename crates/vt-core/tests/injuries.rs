//! The injuries that the game's log tells.

use vt_core::reducer::{INJURY_MS, INJURY_REPEAT_MS};
use vt_core::{GameEvent, Injury, Input, LogEvent, Reducer, Severity, TelemetryFrame};

const MINUTE: u64 = 60_000;

fn hurt(part: &str, severity: Severity, tier: u8) -> Input {
    Input::Log(LogEvent::Injury {
        severity,
        part: part.into(),
        tier,
    })
}

fn minor(part: &str) -> Input {
    hurt(part, Severity::Minor, 3)
}

fn parts(r: &Reducer) -> Vec<(&str, u64)> {
    let injuries = r.status().injuries.iter();
    injuries.map(|i| (i.part.as_str(), i.at_ms)).collect()
}

#[test]
fn an_injury_is_kept_with_its_time() {
    let mut r = Reducer::new();
    r.apply(5_000, hurt("Left arm", Severity::Severe, 1));
    assert_eq!(
        r.status().injuries,
        [Injury {
            part: "Left arm".into(),
            severity: Severity::Severe,
            tier: 1,
            at_ms: 5_000,
        }]
    );
}

#[test]
fn the_newest_four_are_kept_newest_first() {
    let mut r = Reducer::new();
    for (at, part) in (1..).zip(["Head", "Torso", "Left arm", "Right arm", "Left leg"]) {
        r.apply(at, minor(part));
    }
    assert_eq!(
        parts(&r),
        [
            ("Left leg", 5),
            ("Right arm", 4),
            ("Left arm", 3),
            ("Torso", 2)
        ]
    );
}

#[test]
fn a_tier_that_does_not_exist_and_a_part_without_a_name_are_no_injuries() {
    let mut r = Reducer::new();
    for (part, tier) in [("Head", 0), ("Head", 4), (" ", 1)] {
        assert_eq!(r.apply(0, hurt(part, Severity::Minor, tier)), None);
    }
}

#[test]
fn an_injury_is_forgotten_after_thirty_minutes() {
    assert_eq!(INJURY_MS, 30 * MINUTE);
    let mut r = Reducer::new();
    r.apply(1_000, minor("Head"));
    r.apply(MINUTE, minor("Torso"));
    assert_eq!(r.tick(1_000 + 30 * MINUTE - 1), None);
    assert!(r.tick(1_000 + 30 * MINUTE).is_some());
    assert_eq!(parts(&r), [("Torso", MINUTE)]);
}

#[test]
fn the_same_part_and_tier_within_ten_seconds_is_the_same_notice() {
    assert_eq!(INJURY_REPEAT_MS, 10_000);
    let mut r = Reducer::new();
    r.apply(1_000, minor("Head"));
    r.apply(2_000, minor("Torso"));
    assert_eq!(r.apply(11_000, minor("Head")), None, "ten seconds later");
    assert!(
        r.apply(11_000, hurt("Head", Severity::Moderate, 2))
            .is_some()
    );
    assert!(r.apply(11_001, minor("Head")).is_some());
    assert_eq!(
        parts(&r),
        [
            ("Head", 11_001),
            ("Head", 11_000),
            ("Torso", 2_000),
            ("Head", 1_000)
        ]
    );
}

#[test]
fn a_new_body_and_a_restarted_game_have_no_injuries() {
    let event = |event, in_game| {
        Input::Telemetry(TelemetryFrame {
            in_game,
            events: vec![event],
            ..TelemetryFrame::default()
        })
    };
    for healed in [
        event(GameEvent::Respawn, true),
        event(GameEvent::Spawn, true),
        event(GameEvent::Spawn, false),
        Input::LogReset,
    ] {
        let mut r = Reducer::new();
        r.apply(0, minor("Head"));
        r.apply(1, healed);
        assert!(r.status().injuries.is_empty());
    }
    for other in [
        event(GameEvent::Downed, true),
        event(GameEvent::Dead, true),
        event(GameEvent::EnterSeat, true),
        Input::TelemetryLost,
    ] {
        let mut r = Reducer::new();
        r.apply(0, minor("Head"));
        r.apply(1, other);
        assert_eq!(parts(&r), [("Head", 0)]);
    }
}
