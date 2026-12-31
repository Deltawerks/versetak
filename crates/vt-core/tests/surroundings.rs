//! What is around the player, where they sit, and how the game and its server are.

use vt_core::{
    Countermeasures, CrewRole, Gauge, Input, Locomotion, MasterMode, OperatorMode, OutOfGame,
    Reducer, Status, TelemetryFrame, VehicleReport,
};

fn frame() -> TelemetryFrame {
    TelemetryFrame {
        in_game: true,
        health: Some(Gauge {
            current: 80.0,
            max: 100.0,
        }),
        locomotion: Locomotion::OnFoot,
        ..TelemetryFrame::default()
    }
}

fn flying(controlled: VehicleReport) -> TelemetryFrame {
    TelemetryFrame {
        locomotion: Locomotion::Seated,
        crew_role: Some(CrewRole::Pilot),
        controlled: Some(VehicleReport {
            name: "Test Cutter".into(),
            ..controlled
        }),
        ..frame()
    }
}

/// The status after one frame on a fresh reducer.
fn once(frame: TelemetryFrame) -> Status {
    let mut r = Reducer::new();
    r.apply(0, Input::Telemetry(frame));
    r.status().clone()
}

#[test]
fn outside_temperature_is_whole_and_clamped() {
    let of = |raw| {
        once(TelemetryFrame {
            outside_temperature: raw,
            ..frame()
        })
        .outside_temp_c
    };
    for (raw, shown) in [
        (21.4, 21),
        (21.6, 22),
        (-48.6, -49),
        (-0.4, 0),
        (-301.0, -300),
        (-9e9, -300),
        (2000.4, 2000),
        (5000.0, 2000),
    ] {
        assert_eq!(of(Some(raw)), Some(shown), "{raw}");
    }
    for unknown in [None, Some(f32::NAN), Some(f32::INFINITY)] {
        assert_eq!(of(unknown), None);
    }
}

#[test]
fn pressure_and_gravity_have_one_decimal_and_are_clamped() {
    let of = |raw| {
        let s = once(TelemetryFrame {
            pressure: raw,
            gravity: raw,
            ..frame()
        });
        (s.pressure_atm, s.gravity_g)
    };
    for (raw, pressure, gravity) in [
        (0.0, 0.0, 0.0),
        (1.04, 1.0, 1.0),
        (1.06, 1.1, 1.1),
        (25.0, 25.0, 20.0),
        (300.0, 100.0, 20.0),
        (-3.0, 0.0, 0.0),
    ] {
        assert_eq!(of(Some(raw)), (Some(pressure), Some(gravity)), "{raw}");
    }
    assert_eq!(of(Some(f32::NAN)), (None, None));
    assert_eq!(of(None), (None, None));
    let (zero, _) = of(Some(-0.01));
    assert!(zero.is_some_and(|zero| zero.is_sign_positive()), "never -0");
}

#[test]
fn air_is_missing_only_when_the_game_says_so() {
    let of = |breathable| {
        once(TelemetryFrame {
            breathable,
            ..frame()
        })
        .no_air
    };
    assert_eq!(
        [of(Some(false)), of(Some(true)), of(None)],
        [true, false, false]
    );
}

#[test]
fn surroundings_beside_vitals_that_are_not_filled_in_mean_nothing() {
    let s = once(TelemetryFrame {
        health: Some(Gauge {
            current: 0.0,
            max: 0.0,
        }),
        outside_temperature: Some(0.0),
        breathable: Some(false),
        pressure: Some(0.0),
        gravity: Some(0.0),
        ..frame()
    });
    assert_eq!(s.outside_temp_c, None);
    assert_eq!((s.pressure_atm, s.gravity_g), (None, None));
    assert!(!s.no_air);
}

#[test]
fn a_change_that_rounding_hides_is_no_news() {
    let at = |t: f32, rest: f32| TelemetryFrame {
        outside_temperature: Some(t),
        pressure: Some(rest),
        gravity: Some(rest),
        server_fps: Some(28.0 + rest / 10.0),
        ping_ms: Some(40.0 + rest),
        ..frame()
    };
    let mut r = Reducer::new();
    assert!(r.apply(0, Input::Telemetry(at(21.0, 1.0))).is_some());
    assert_eq!(r.apply(1, Input::Telemetry(at(21.3, 1.03))), None);
}

#[test]
fn the_seat_and_its_mode_are_known_only_while_seated() {
    let seated = TelemetryFrame {
        locomotion: Locomotion::Seated,
        operator: Some(OperatorMode::Mining),
        seat_name: Some(" Test Seat ".into()),
        ..frame()
    };
    let s = once(seated.clone());
    assert_eq!(s.operator, Some(OperatorMode::Mining));
    assert_eq!(s.seat.as_deref(), Some("Test Seat"));
    let blank = once(TelemetryFrame {
        seat_name: Some("  ".into()),
        ..seated.clone()
    });
    assert_eq!(blank.seat, None);
    for locomotion in [Locomotion::OnFoot, Locomotion::Eva, Locomotion::Unknown] {
        let mut r = Reducer::new();
        r.apply(0, Input::Telemetry(seated.clone()));
        let standing = TelemetryFrame {
            locomotion,
            ..seated.clone()
        };
        r.apply(1, Input::Telemetry(standing));
        assert_eq!(
            (r.status().operator.clone(), r.status().seat.clone()),
            (None, None)
        );
    }
}

#[test]
fn the_vehicle_says_whether_it_is_landed_its_mode_and_its_faces() {
    let report = VehicleReport {
        landed: true,
        master_mode: Some(MasterMode::Scm),
        shield_faces: vec![1.0, 0.456, 0.0, 1.7],
        ..VehicleReport::default()
    };
    let v = once(flying(report)).vehicle.expect("flying");
    assert!(v.landed);
    assert_eq!(v.master_mode, Some(MasterMode::Scm));
    assert_eq!(v.shield_faces, [100, 46, 0, 100]);
}

#[test]
fn only_one_two_or_four_shield_faces_make_sense() {
    let of = |faces: &[f32]| {
        once(flying(VehicleReport {
            shield_faces: faces.to_vec(),
            ..VehicleReport::default()
        }))
        .vehicle
        .expect("flying")
        .shield_faces
    };
    assert_eq!(of(&[0.5]), [50]);
    assert_eq!(of(&[0.5, 0.25]), [50, 25]);
    for senseless in [&[][..], &[1.0; 3], &[1.0; 5], &[1.0, f32::NAN]] {
        assert!(of(senseless).is_empty(), "{senseless:?}");
    }
}

#[test]
fn countermeasures_belong_to_the_controlled_vehicle() {
    let pods = |decoys, noise| Some(Countermeasures { decoys, noise });
    let with = |countermeasures| TelemetryFrame {
        countermeasures,
        ..flying(VehicleReport::default())
    };
    let of = |frame| once(frame).vehicle.and_then(|v| v.countermeasures);
    assert_eq!(of(with(pods(24, 6))), pods(24, 6));
    assert_eq!(of(with(pods(0, 1000))), pods(0, 999));
    assert_eq!(of(with(None)), None);
    let gunner = TelemetryFrame {
        controlled: None,
        ..with(pods(24, 6))
    };
    assert_eq!(once(gunner).vehicle, None);
}

#[test]
fn an_armistice_zone_is_known_only_in_the_game() {
    let inside = TelemetryFrame {
        armistice: true,
        ..frame()
    };
    assert!(once(inside.clone()).armistice);
    assert!(!once(frame()).armistice);
    let loading = TelemetryFrame {
        in_game: false,
        ..inside
    };
    assert!(!once(loading).armistice);
}

#[test]
fn the_menu_and_the_loading_screen_end_with_the_game() {
    let mut r = Reducer::new();
    for out_of_game in [Some(OutOfGame::Menu), Some(OutOfGame::Loading), None] {
        let frame = TelemetryFrame {
            in_game: out_of_game.is_none(),
            out_of_game: out_of_game.clone(),
            ..frame()
        };
        r.apply(0, Input::Telemetry(frame));
        assert_eq!(r.status().out_of_game, out_of_game);
    }
    let menu = TelemetryFrame {
        in_game: false,
        out_of_game: Some(OutOfGame::Menu),
        ..frame()
    };
    r.apply(1, Input::Telemetry(menu));
    r.apply(2, Input::TelemetryLost);
    assert_eq!(r.status().out_of_game, None);
}

#[test]
fn server_statistics_are_rounded_clamped_and_go_with_their_block() {
    let with = |server_fps, ping_ms| TelemetryFrame {
        server_fps,
        ping_ms,
        ..frame()
    };
    let of = |fps, ping| {
        let s = once(with(fps, ping));
        (s.server_fps, s.ping_ms)
    };
    assert_eq!(of(Some(28.4), Some(44.9)), (Some(28), Some(40)));
    assert_eq!(of(Some(28.6), Some(45.0)), (Some(29), Some(50)));
    assert_eq!(of(Some(900.0), Some(9000.0)), (Some(500), Some(5000)));
    assert_eq!(of(Some(-1.0), Some(-20.0)), (Some(0), Some(0)));
    assert_eq!(of(Some(f32::NAN), Some(f32::NAN)), (None, None));

    for after in [Input::Telemetry(with(None, None)), Input::TelemetryLost] {
        let mut r = Reducer::new();
        r.apply(0, Input::Telemetry(with(Some(28.0), Some(40.0))));
        r.apply(1, after);
        assert_eq!((r.status().server_fps, r.status().ping_ms), (None, None));
    }
}

#[test]
fn surroundings_are_cleared_when_telemetry_is_lost_or_the_player_is_not_in_game() {
    let full = || TelemetryFrame {
        armistice: true,
        operator: Some(OperatorMode::Flight),
        seat_name: Some("Test Seat".into()),
        outside_temperature: Some(5.0),
        breathable: Some(false),
        pressure: Some(1.0),
        gravity: Some(1.0),
        ..flying(VehicleReport::default())
    };
    let outside = TelemetryFrame {
        in_game: false,
        ..full()
    };
    for input in [Input::TelemetryLost, Input::Telemetry(outside)] {
        let mut r = Reducer::new();
        r.apply(0, Input::Telemetry(full()));
        assert!(r.status().armistice && r.status().no_air);
        r.apply(1, input);
        let s = r.status();
        assert!(!s.armistice && !s.no_air);
        assert_eq!((s.operator.clone(), s.seat.clone()), (None, None));
        assert_eq!(
            (s.outside_temp_c, s.pressure_atm, s.gravity_g),
            (None, None, None)
        );
        assert_eq!(s.vehicle, None);
    }
}
