use vt_core::input::{GameEvent, Gauge, Input, LogEvent, TelemetryFrame};
use vt_core::model::{Locomotion, PlayerState};
use vt_core::reducer::Reducer;

fn frame() -> TelemetryFrame {
    TelemetryFrame {
        in_game: true,
        handle: Some("TESTPILOT".to_string()),
        health: None,
        oxygen: None,
        heart_rate_bpm: None,
        locomotion: Locomotion::Unknown,
        place: Vec::new(),
        vehicle: None,
        events: Vec::new(),
        ..TelemetryFrame::default()
    }
}

fn health(pct: f32) -> TelemetryFrame {
    TelemetryFrame {
        health: Some(Gauge {
            current: pct,
            max: 100.0,
        }),
        ..frame()
    }
}

fn with_events(mut f: TelemetryFrame, events: Vec<GameEvent>) -> TelemetryFrame {
    f.events = events;
    f
}

fn state(r: &Reducer) -> PlayerState {
    r.status().state.clone()
}

#[test]
fn starts_unknown() {
    let mut r = Reducer::new();
    r.apply(0, Input::Telemetry(frame()));
    assert_eq!(state(&r), PlayerState::Unknown);
}

#[test]
fn first_positive_health_means_up() {
    let mut r = Reducer::new();
    r.apply(0, Input::Telemetry(health(80.0)));
    assert_eq!(state(&r), PlayerState::Up);
}

#[test]
fn downed_event_means_down() {
    let mut r = Reducer::new();
    r.apply(0, Input::Telemetry(health(80.0)));
    r.apply(
        1,
        Input::Telemetry(with_events(health(12.0), vec![GameEvent::Downed])),
    );
    assert_eq!(state(&r), PlayerState::Down);
}

#[test]
fn incapacitated_notice_means_down() {
    let mut r = Reducer::new();
    r.apply(0, Input::Telemetry(health(80.0)));
    let s = r.apply(1, Input::Log(LogEvent::Incapacitated)).unwrap();
    assert_eq!(s.state, PlayerState::Down);
}

#[test]
fn zero_health_means_down_without_event() {
    let mut r = Reducer::new();
    r.apply(0, Input::Telemetry(health(80.0)));
    r.apply(1, Input::Telemetry(health(0.0)));
    assert_eq!(state(&r), PlayerState::Down);
}

#[test]
fn dead_event_wins_over_downed_in_same_frame() {
    let mut r = Reducer::new();
    r.apply(0, Input::Telemetry(health(80.0)));
    r.apply(
        1,
        Input::Telemetry(with_events(
            health(0.0),
            vec![GameEvent::Downed, GameEvent::Dead],
        )),
    );
    assert_eq!(state(&r), PlayerState::Dead);
}

#[test]
fn late_downed_or_incapacitated_after_death_cannot_restart_the_timer() {
    let mut r = Reducer::new();
    let event = |e| Input::Telemetry(with_events(health(0.0), vec![e]));
    r.apply(0, event(GameEvent::Downed));
    r.apply(100, event(GameEvent::Dead));
    r.apply(200, Input::Log(LogEvent::Incapacitated));
    assert_eq!(state(&r), PlayerState::Dead);
    r.apply(300, event(GameEvent::Downed));
    assert_eq!(state(&r), PlayerState::Dead);
    r.apply(
        400,
        Input::Telemetry(with_events(health(100.0), vec![GameEvent::Respawn])),
    );
    assert_eq!(state(&r), PlayerState::Up);
    r.apply(500, event(GameEvent::Downed));
    assert_eq!(state(&r), PlayerState::Down);
}

#[test]
fn respawn_after_dead_means_up() {
    let mut r = Reducer::new();
    r.apply(
        0,
        Input::Telemetry(with_events(health(0.0), vec![GameEvent::Dead])),
    );
    assert_eq!(state(&r), PlayerState::Dead);
    r.apply(
        1,
        Input::Telemetry(with_events(health(100.0), vec![GameEvent::Respawn])),
    );
    assert_eq!(state(&r), PlayerState::Up);
}

#[test]
fn health_rising_after_down_means_revived() {
    let mut r = Reducer::new();
    r.apply(0, Input::Telemetry(health(80.0)));
    r.apply(
        1,
        Input::Telemetry(with_events(health(12.0), vec![GameEvent::Downed])),
    );
    assert_eq!(state(&r), PlayerState::Down);
    r.apply(2, Input::Telemetry(health(30.0)));
    assert_eq!(state(&r), PlayerState::Up);
}

#[test]
fn health_falling_while_down_stays_down() {
    let mut r = Reducer::new();
    r.apply(0, Input::Telemetry(health(80.0)));
    r.apply(
        1,
        Input::Telemetry(with_events(health(12.0), vec![GameEvent::Downed])),
    );
    r.apply(2, Input::Telemetry(health(8.0)));
    assert_eq!(state(&r), PlayerState::Down);
}

#[test]
fn positive_health_alone_does_not_undo_death() {
    let mut r = Reducer::new();
    r.apply(0, Input::Telemetry(health(80.0)));
    r.apply(
        1,
        Input::Telemetry(with_events(health(0.0), vec![GameEvent::Dead])),
    );
    r.apply(2, Input::Telemetry(health(50.0)));
    assert_eq!(state(&r), PlayerState::Dead);
    r.apply(
        3,
        Input::Telemetry(with_events(health(100.0), vec![GameEvent::Spawn])),
    );
    assert_eq!(state(&r), PlayerState::Up);
}

#[test]
fn respawn_without_event_recovers_only_after_sustained_live_vitals() {
    let mut r = Reducer::new();
    r.apply(
        0,
        Input::Log(LogEvent::Injury {
            severity: vt_core::Severity::Minor,
            part: "Left arm".into(),
            tier: 3,
        }),
    );
    r.apply(
        1,
        Input::Telemetry(with_events(health(0.0), vec![GameEvent::Dead])),
    );
    for t in (100..2100).step_by(100) {
        r.apply(t, Input::Telemetry(levski()));
        assert_eq!(state(&r), PlayerState::Dead);
    }
    let up = r.apply(2100, Input::Telemetry(levski())).unwrap();
    assert_eq!(up.state, PlayerState::Up);
    assert!(up.injuries.is_empty());
    assert_eq!(up.heart_rate_bpm, Some(61));
}

fn levski() -> TelemetryFrame {
    TelemetryFrame {
        heart_rate_bpm: Some(61),
        oxygen: health(100.0).health,
        locomotion: Locomotion::OnFoot,
        place: vec!["Nyx".into(), "Levski".into()],
        ..health(100.0)
    }
}

#[test]
fn frozen_death_frame_is_not_a_respawn_but_a_new_place_can_confirm_one() {
    let mut r = Reducer::new();
    let before = || TelemetryFrame {
        place: vec!["Nyx".into()],
        ..levski()
    };
    r.apply(
        0,
        Input::Telemetry(with_events(before(), vec![GameEvent::Dead])),
    );
    for t in (100..=3000).step_by(100) {
        r.apply(t, Input::Telemetry(before()));
    }
    assert_eq!(state(&r), PlayerState::Dead);
    for t in (3100..=5100).step_by(100) {
        r.apply(t, Input::Telemetry(levski()));
    }
    assert_eq!(state(&r), PlayerState::Up);
}

#[test]
fn interrupted_or_incomplete_vitals_never_revive_the_dead() {
    for interruption in [
        Input::TelemetryLost,
        Input::Telemetry(TelemetryFrame {
            heart_rate_bpm: Some(0),
            ..levski()
        }),
        Input::Telemetry(TelemetryFrame {
            in_game: false,
            ..levski()
        }),
        Input::Telemetry(TelemetryFrame {
            oxygen: None,
            ..levski()
        }),
        Input::Telemetry(TelemetryFrame {
            health: health(50.0).health,
            ..levski()
        }),
        Input::Telemetry(with_events(levski(), vec![GameEvent::Dead])),
    ] {
        let mut r = Reducer::new();
        r.apply(
            0,
            Input::Telemetry(with_events(health(0.0), vec![GameEvent::Dead])),
        );
        for t in (100..=2000).step_by(100) {
            r.apply(t, Input::Telemetry(levski()));
        }
        r.apply(2050, interruption);
        for t in (2100..=4000).step_by(100) {
            r.apply(t, Input::Telemetry(levski()));
        }
        r.tick(5000);
        r.apply(6000, Input::Telemetry(levski()));
        assert_eq!(state(&r), PlayerState::Dead);
        r.apply(
            6100,
            Input::Telemetry(with_events(levski(), vec![GameEvent::Downed])),
        );
        assert_eq!(state(&r), PlayerState::Dead);
    }
}

#[test]
fn unknown_health_at_down_takes_first_reading_as_baseline() {
    let mut r = Reducer::new();
    r.apply(0, Input::Telemetry(health(80.0)));
    r.apply(1, Input::TelemetryLost);
    assert_eq!(state(&r), PlayerState::Up);
    r.apply(2, Input::Log(LogEvent::Incapacitated));
    assert_eq!(state(&r), PlayerState::Down);
    // First known reading while down is the baseline, not a revive.
    r.apply(3, Input::Telemetry(health(10.0)));
    assert_eq!(state(&r), PlayerState::Down);
    r.apply(4, Input::Telemetry(health(25.0)));
    assert_eq!(state(&r), PlayerState::Up);
}

#[test]
fn log_reset_forgets_the_old_game_process_state() {
    let mut r = Reducer::new();
    r.apply(0, Input::Telemetry(health(80.0)));
    r.apply(1, Input::Telemetry(health(0.0)));
    assert_eq!(state(&r), PlayerState::Down);
    r.apply(2, Input::LogReset);
    assert_eq!(state(&r), PlayerState::Unknown);
    // The old down-baseline is gone too: the new process's first health reading decides.
    r.apply(3, Input::Telemetry(health(0.0)));
    assert_eq!(state(&r), PlayerState::Down);
    r.apply(4, Input::Telemetry(health(30.0)));
    assert_eq!(state(&r), PlayerState::Up);
}

#[test]
fn log_reset_clears_a_down_baseline() {
    let mut r = Reducer::new();
    // Down at 50 % (an incapacitated notice), so 40 % would not count as a revive.
    r.apply(0, Input::Telemetry(health(50.0)));
    r.apply(1, Input::Log(LogEvent::Incapacitated));
    assert_eq!(state(&r), PlayerState::Down);
    r.apply(2, Input::LogReset);
    r.apply(3, Input::Telemetry(health(40.0)));
    assert_eq!(
        state(&r),
        PlayerState::Up,
        "a reset game starts from Unknown"
    );
}
