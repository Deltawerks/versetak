//! The warning lights of the controlled vehicle and how long they stay on.

use vt_core::reducer::ALARM_HOLD_MS;
use vt_core::{
    AlarmLevel, Alarms, CrewRole, Input, Locomotion, Reducer, TelemetryFrame, VehicleReport,
};

fn flying(alarms: Alarms) -> Input {
    Input::Telemetry(TelemetryFrame {
        in_game: true,
        locomotion: Locomotion::Seated,
        crew_role: Some(CrewRole::Pilot),
        controlled: Some(VehicleReport {
            name: "Test Cutter".into(),
            alarms,
            ..VehicleReport::default()
        }),
        ..TelemetryFrame::default()
    })
}

fn missile() -> Alarms {
    Alarms {
        missile: true,
        ..Alarms::default()
    }
}

fn shields(shields: AlarmLevel) -> Alarms {
    Alarms {
        shields,
        ..Alarms::default()
    }
}

fn shown(r: &Reducer) -> Alarms {
    let vehicle = r.status().vehicle.clone();
    vehicle.map(|v| v.alarms).unwrap_or_default()
}

#[test]
fn a_light_stays_on_for_three_seconds_after_the_game_clears_it() {
    assert_eq!(ALARM_HOLD_MS, 3_000);
    let mut r = Reducer::new();
    r.apply(1_000, flying(missile()));
    assert_eq!(shown(&r), missile());
    // However long it was on.
    r.apply(9_000, flying(missile()));
    r.apply(9_050, flying(Alarms::default()));
    for (at, on) in [(12_049, true), (12_050, false)] {
        let mut later = r.clone();
        later.tick(at);
        assert_eq!(shown(&later).missile, on, "a tick at {at}");
        let mut later = r.clone();
        later.apply(at, flying(Alarms::default()));
        assert_eq!(shown(&later).missile, on, "a frame at {at}");
    }
}

#[test]
fn a_flashing_light_is_one_change() {
    let mut r = Reducer::new();
    assert!(r.apply(0, flying(missile())).is_some());
    for step in 1..40 {
        let lit = if step % 2 == 0 {
            missile()
        } else {
            Alarms::default()
        };
        assert_eq!(r.apply(step * 500, flying(lit)), None, "{step}");
        assert_eq!(r.tick(step * 500 + 100), None, "{step}");
    }
}

#[test]
fn every_light_has_its_own_time() {
    let all = Alarms {
        missile: true,
        hit: true,
        proximity: true,
        power: AlarmLevel::Minor,
        weapons: AlarmLevel::Major,
        thrusters: AlarmLevel::Minor,
        shields: AlarmLevel::Major,
        cooling: AlarmLevel::Minor,
        quantum_drive: AlarmLevel::Major,
        radar: AlarmLevel::Minor,
    };
    let mut r = Reducer::new();
    r.apply(0, flying(all.clone()));
    assert_eq!(shown(&r), all);
    let hit = Alarms {
        hit: true,
        ..Alarms::default()
    };
    r.apply(100, flying(hit.clone()));
    assert_eq!(shown(&r), all);
    r.tick(3_100);
    assert_eq!(shown(&r), hit);
}

#[test]
fn a_worse_state_shows_at_once_and_a_better_one_after_the_hold() {
    let mut r = Reducer::new();
    r.apply(0, flying(shields(AlarmLevel::Minor)));
    assert_eq!(shown(&r).shields, AlarmLevel::Minor);
    r.apply(100, flying(shields(AlarmLevel::Major)));
    assert_eq!(shown(&r).shields, AlarmLevel::Major);
    r.apply(200, flying(shields(AlarmLevel::Minor)));
    assert_eq!(shown(&r).shields, AlarmLevel::Major);
    // Cleared just before the major state's own time is up: the minor one has its three seconds.
    r.apply(3_000, flying(Alarms::default()));
    for (at, level) in [
        (3_199, AlarmLevel::Major),
        (3_200, AlarmLevel::Minor),
        (5_999, AlarmLevel::Minor),
        (6_000, AlarmLevel::None),
    ] {
        r.tick(at);
        assert_eq!(shown(&r).shields, level, "{at}");
    }
}

#[test]
fn getting_out_ends_every_alarm_at_once_and_for_good() {
    let mut r = Reducer::new();
    r.apply(0, flying(missile()));
    r.apply(
        100,
        Input::Telemetry(TelemetryFrame {
            in_game: true,
            locomotion: Locomotion::OnFoot,
            ..TelemetryFrame::default()
        }),
    );
    assert_eq!(r.status().vehicle, None);
    r.apply(200, flying(Alarms::default()));
    assert_eq!(shown(&r), Alarms::default());
}

#[test]
fn a_clock_that_is_set_back_keeps_no_light_on() {
    let mut r = Reducer::new();
    r.apply(100_000, flying(missile()));
    r.apply(100_050, flying(Alarms::default()));
    r.tick(5_000);
    r.tick(8_000);
    assert_eq!(shown(&r), Alarms::default());
}

#[test]
fn a_light_does_not_go_along_to_another_vehicle() {
    let mut r = Reducer::new();
    r.apply(0, flying(missile()));
    let Input::Telemetry(mut other) = flying(shields(AlarmLevel::Minor)) else {
        panic!("a frame");
    };
    let report = other.controlled.as_mut().expect("in control");
    report.name = "Test Hauler".into();
    r.apply(50, Input::Telemetry(other));
    assert_eq!(shown(&r), shields(AlarmLevel::Minor));
}
