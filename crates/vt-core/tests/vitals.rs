use vt_core::input::{Gauge, Input, TelemetryFrame};
use vt_core::model::Locomotion;
use vt_core::reducer::Reducer;

fn frame() -> TelemetryFrame {
    TelemetryFrame {
        in_game: true,
        handle: None,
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

fn health(current: f32, max: f32) -> TelemetryFrame {
    TelemetryFrame {
        health: Some(Gauge { current, max }),
        ..frame()
    }
}

#[test]
fn health_rounds_to_whole_percent() {
    let mut r = Reducer::new();
    let s = r.apply(0, Input::Telemetry(health(75.6, 100.0))).unwrap();
    assert_eq!(s.health_pct, Some(76));
}

#[test]
fn health_scales_by_max() {
    let mut r = Reducer::new();
    let s = r.apply(0, Input::Telemetry(health(30.0, 60.0))).unwrap();
    assert_eq!(s.health_pct, Some(50));
}

#[test]
fn zero_max_is_unknown_not_zero() {
    let mut r = Reducer::new();
    r.apply(0, Input::Telemetry(health(0.0, 0.0)));
    assert_eq!(r.status().health_pct, None);
}

#[test]
fn missing_vitals_keep_health_unknown() {
    let mut r = Reducer::new();
    r.apply(0, Input::Telemetry(frame()));
    assert_eq!(r.status().health_pct, None);
}

#[test]
fn out_of_range_is_clamped() {
    let mut r = Reducer::new();
    let s = r.apply(0, Input::Telemetry(health(150.0, 100.0))).unwrap();
    assert_eq!(s.health_pct, Some(100));
    let s = r.apply(1, Input::Telemetry(health(-5.0, 100.0))).unwrap();
    assert_eq!(s.health_pct, Some(0));
    // A ratio too large to hold is still full.
    let s = r
        .apply(2, Input::Telemetry(health(f32::MAX, f32::MIN_POSITIVE)))
        .unwrap();
    assert_eq!(s.health_pct, Some(100));
}

#[test]
fn oxygen_follows_the_same_rule() {
    let mut r = Reducer::new();
    let f = TelemetryFrame {
        oxygen: Some(Gauge {
            current: 0.83,
            max: 1.0,
        }),
        ..frame()
    };
    let s = r.apply(0, Input::Telemetry(f)).unwrap();
    assert_eq!(s.oxygen_pct, Some(83));
}

/// A frame as the game sends it: health and heart rate together.
fn vitals(bpm: u16) -> TelemetryFrame {
    TelemetryFrame {
        heart_rate_bpm: Some(bpm),
        ..health(80.0, 100.0)
    }
}

#[test]
fn heart_rate_follows_the_frames() {
    let mut r = Reducer::new();
    assert_eq!(r.status().heart_rate_bpm, None);
    for bpm in [62, 145, 0] {
        let s = r.apply(0, Input::Telemetry(vitals(bpm))).unwrap();
        assert_eq!(s.heart_rate_bpm, Some(bpm));
    }
    assert_eq!(r.apply(1, Input::Telemetry(vitals(0))), None);
}

#[test]
fn heart_rate_is_unknown_whenever_health_is() {
    let no_health = TelemetryFrame {
        health: None,
        ..vitals(62)
    };
    let unusable_health = TelemetryFrame {
        health: Some(Gauge {
            current: 0.0,
            max: 0.0,
        }),
        ..vitals(0)
    };
    for input in [
        Input::Telemetry(frame()),
        Input::Telemetry(no_health),
        Input::Telemetry(unusable_health),
        Input::TelemetryLost,
    ] {
        let mut r = Reducer::new();
        r.apply(0, Input::Telemetry(vitals(62)));
        let s = r.apply(1, input).unwrap();
        assert_eq!((s.health_pct, s.heart_rate_bpm), (None, None));
    }
}

#[test]
fn a_restarted_log_keeps_the_heart_rate_as_it_keeps_health() {
    let mut r = Reducer::new();
    r.apply(0, Input::Telemetry(vitals(62)));
    r.apply(1, Input::LogReset);
    assert_eq!(r.status().health_pct, Some(80));
    assert_eq!(r.status().heart_rate_bpm, Some(62));
}

#[test]
fn unchanged_frame_returns_none() {
    let mut r = Reducer::new();
    assert!(r.apply(0, Input::Telemetry(health(80.0, 100.0))).is_some());
    assert_eq!(r.apply(1, Input::Telemetry(health(80.0, 100.0))), None);
}

#[test]
fn handle_place_and_in_game_are_copied() {
    let mut r = Reducer::new();
    let place: Vec<String> = ["Stanton", "Daymar", "Shubin SAL-2"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let f = TelemetryFrame {
        handle: Some("TESTPILOT".to_string()),
        place: place.clone(),
        ..frame()
    };
    let s = r.apply(0, Input::Telemetry(f)).unwrap();
    assert_eq!(s.handle.as_deref(), Some("TESTPILOT"));
    assert_eq!(s.place, place);
    assert!(s.in_game);
}

#[test]
fn empty_handle_does_not_clear_known_handle() {
    let mut r = Reducer::new();
    r.apply(
        0,
        Input::Telemetry(TelemetryFrame {
            handle: Some("TESTPILOT".to_string()),
            ..frame()
        }),
    );
    r.apply(1, Input::Telemetry(health(50.0, 100.0)));
    assert_eq!(r.status().handle.as_deref(), Some("TESTPILOT"));
}

#[test]
fn telemetry_lost_clears_in_game_and_vitals() {
    let mut r = Reducer::new();
    let f = TelemetryFrame {
        handle: Some("TESTPILOT".to_string()),
        health: Some(Gauge {
            current: 90.0,
            max: 100.0,
        }),
        oxygen: Some(Gauge {
            current: 1.0,
            max: 1.0,
        }),
        ..frame()
    };
    r.apply(0, Input::Telemetry(f));
    let s = r.apply(1, Input::TelemetryLost).unwrap();
    assert!(!s.in_game);
    assert_eq!(s.health_pct, None);
    assert_eq!(s.oxygen_pct, None);
    assert_eq!(s.handle.as_deref(), Some("TESTPILOT"));
}

#[test]
fn default_status_is_empty() {
    let mut r = Reducer::new();
    assert_eq!(r.status(), &vt_core::model::Status::default());
    assert_eq!(r.tick(0), None);
}
