//! The seat, the surroundings, the warning lights and the game's own state, from built messages.

use sc_telemetry_proto::v1;
use sc_telemetry_proto::v1::countermeasures::CountermeasureType;
use sc_telemetry_proto::v1::vehicle_annunciator::AnnunciatorState;
use vt_core::{
    AlarmLevel, Alarms, Countermeasures, MasterMode, OperatorMode, OutOfGame, TelemetryFrame,
    VehicleReport,
};
use vt_telemetry::frame_from_proto;

fn with_actor(actor: v1::ActorFrame) -> TelemetryFrame {
    frame_from_proto(&v1::TelemetryStreamResponse {
        actor: Some(actor),
        ..Default::default()
    })
}

fn with_state(state: v1::ActorState) -> TelemetryFrame {
    with_actor(v1::ActorFrame {
        state: Some(state),
        ..Default::default()
    })
}

fn with_vehicle(state: v1::VehicleState) -> VehicleReport {
    let frame = frame_from_proto(&v1::TelemetryStreamResponse {
        vehicle: Some(v1::VehicleFrame { state: Some(state) }),
        ..Default::default()
    });
    frame.controlled.expect("in control")
}

#[test]
fn drop_readings_use_terrain_not_sea_level_and_only_confirmed_touchdown() {
    use v1::VehicleComponentDeploymentState as Part;
    use v1::vehicle_door_state::DoorOpenState as Door;
    let mut ship = v1::VehicleState {
        r#type: v1::VehicleType::Spaceship as i32,
        flight: Some(v1::VehicleFlight {
            state: Some(v1::VehicleFlightState {
                gear: Some(Part::Deploying as i32),
                ..Default::default()
            }),
            instruments: Some(v1::VehicleFlightInstruments {
                altitude: Some(3800.0),
                radar_altitude: 125.3,
                speed: 51.9,
                vertical_speed_indicator: -12.2,
                ..Default::default()
            }),
            ..Default::default()
        }),
        doors: Some(v1::VehicleDoorState {
            open_state: Door::Closed as i32,
            ..Default::default()
        }),
        ..Default::default()
    };
    assert_eq!(
        with_vehicle(ship.clone()).drop,
        Some(vt_core::DropReadings {
            landed: false,
            alt: Some(125),
            speed: Some(52),
            vsi: Some(-12),
            gear: Some(vt_core::Gear::Lowering),
            open: Some(false),
        })
    );
    let flight = ship.flight.as_mut().unwrap();
    flight.instruments = Some(v1::VehicleFlightInstruments {
        speed: f32::NAN,
        vertical_speed_indicator: f32::INFINITY,
        ..Default::default()
    });
    flight.state.as_mut().unwrap().gear = Some(Part::Deployed as i32);
    ship.doors = None;
    let hover = with_vehicle(ship.clone()).drop.unwrap();
    assert!(!hover.landed);
    assert_eq!(
        (hover.alt, hover.speed, hover.vsi, hover.open),
        (None, None, None, None)
    );
    ship.flight.as_mut().unwrap().state.as_mut().unwrap().gear = Some(Part::Retracted as i32);
    assert!(with_vehicle(ship.clone()).drop.is_none());
    ship.flight
        .as_mut()
        .unwrap()
        .state
        .as_mut()
        .unwrap()
        .is_landed = true;
    ship.doors = Some(v1::VehicleDoorState {
        open_state: Door::Opened as i32,
        ..Default::default()
    });
    let landed = with_vehicle(ship.clone()).drop.unwrap();
    assert!(landed.landed);
    assert_eq!(landed.open, Some(true));
    ship.r#type = v1::VehicleType::Ground as i32;
    assert!(with_vehicle(ship).drop.is_none());
}

fn with_game(game: v1::GameFrame) -> TelemetryFrame {
    frame_from_proto(&v1::TelemetryStreamResponse {
        game: Some(game),
        ..Default::default()
    })
}

#[test]
fn operator_modes_map_and_the_rest_is_dropped() {
    use v1::ActorOperatorMode as Proto;
    for (raw, mode) in [
        (Some(Proto::Flight as i32), Some(OperatorMode::Flight)),
        (Some(Proto::Combat as i32), Some(OperatorMode::Combat)),
        (Some(Proto::Turret as i32), Some(OperatorMode::Turret)),
        (Some(Proto::Missile as i32), Some(OperatorMode::Missile)),
        (Some(Proto::Scanning as i32), Some(OperatorMode::Scan)),
        (Some(Proto::Mining as i32), Some(OperatorMode::Mining)),
        (
            Some(Proto::QuantumNavigation as i32),
            Some(OperatorMode::QuantumNavigation),
        ),
        (Some(Proto::Refuel as i32), Some(OperatorMode::Refuel)),
        (Some(Proto::Salvage as i32), Some(OperatorMode::Salvage)),
        (Some(Proto::Inactive as i32), None),
        (Some(Proto::Unspecified as i32), None),
        (Some(10), None),
        (None, None),
    ] {
        let frame = with_state(v1::ActorState {
            operator_mode: raw,
            ..Default::default()
        });
        assert_eq!(frame.operator, mode, "{raw:?}");
    }
}

#[test]
fn the_seat_and_the_armistice_zone_are_mapped() {
    let frame = with_state(v1::ActorState {
        seat_name: "Test Seat".into(),
        location: Some(v1::ActorLocation {
            armistice_zone: true,
            ..Default::default()
        }),
        ..Default::default()
    });
    assert_eq!(frame.seat_name.as_deref(), Some("Test Seat"));
    assert!(frame.armistice);
    let frame = with_state(v1::ActorState::default());
    assert_eq!((frame.seat_name, frame.armistice), (None, false));
}

#[test]
fn surroundings_are_mapped_and_absent_without_their_message() {
    let frame = with_actor(v1::ActorFrame {
        vitals: Some(v1::ActorVitals {
            pressure: 0.5,
            gravity: 0.2,
            ..Default::default()
        }),
        environment: Some(v1::ActorEnvironment {
            external_temperature: -48.0,
            breathable_atmosphere: false,
            ..Default::default()
        }),
        ..Default::default()
    });
    assert_eq!((frame.pressure, frame.gravity), (Some(0.5), Some(0.2)));
    assert_eq!(frame.outside_temperature, Some(-48.0));
    assert_eq!(frame.breathable, Some(false));
    let frame = with_actor(v1::ActorFrame::default());
    assert_eq!((frame.pressure, frame.gravity), (None, None));
    assert_eq!((frame.outside_temperature, frame.breathable), (None, None));
}

#[test]
fn the_front_end_and_loading_are_told_apart() {
    for (raw, in_game, out_of_game) in [
        (v1::GameState::FrontEnd as i32, false, Some(OutOfGame::Menu)),
        (
            v1::GameState::Loading as i32,
            false,
            Some(OutOfGame::Loading),
        ),
        (v1::GameState::InGame as i32, true, None),
        (v1::GameState::Unspecified as i32, false, None),
        (99, false, None),
    ] {
        let frame = with_game(v1::GameFrame {
            state: raw,
            ..Default::default()
        });
        assert_eq!(
            (frame.in_game, frame.out_of_game),
            (in_game, out_of_game),
            "{raw}"
        );
    }
}

#[test]
fn of_the_debug_block_only_the_server_s_rate_and_the_ping_are_read() {
    let debug = v1::GameDebugInfo {
        fps: 91.0,
        network: Some(v1::NetworkStats {
            ping_ms: 44.0,
            ..Default::default()
        }),
        server: Some(v1::ServerPerformance {
            fps: 28.0,
            ..Default::default()
        }),
        shard_id: Some("test-shard".into()),
        ..Default::default()
    };
    let frame = with_game(v1::GameFrame {
        debug: Some(debug),
        ..Default::default()
    });
    assert_eq!(
        frame,
        TelemetryFrame {
            server_fps: Some(28.0),
            ping_ms: Some(44.0),
            ..TelemetryFrame::default()
        }
    );
    let without = with_game(v1::GameFrame {
        debug: Some(v1::GameDebugInfo::default()),
        ..Default::default()
    });
    assert_eq!((without.server_fps, without.ping_ms), (None, None));
}

#[test]
fn countermeasures_are_summed_by_type() {
    let pod = |r#type: i32, amount| v1::Countermeasures { r#type, amount };
    let of = |countermeasures| {
        let weapons = v1::WeaponsFrame {
            countermeasures,
            ..Default::default()
        };
        frame_from_proto(&v1::TelemetryStreamResponse {
            weapons: Some(weapons),
            ..Default::default()
        })
        .countermeasures
    };
    let (decoy, noise) = (
        CountermeasureType::Decoy as i32,
        CountermeasureType::Noise as i32,
    );
    assert_eq!(
        of(vec![
            pod(decoy, 12),
            pod(noise, 6),
            pod(decoy, 10),
            pod(99, 5)
        ]),
        Some(Countermeasures {
            decoys: 22,
            noise: 6
        })
    );
    assert_eq!(
        of(vec![pod(noise, u32::MAX), pod(noise, 2)]),
        Some(Countermeasures {
            decoys: 0,
            noise: u32::MAX
        })
    );
    assert_eq!(of(vec![pod(0, 5)]), None);
    assert_eq!(of(vec![]), None);
}

#[test]
fn the_vehicle_s_state_mode_and_faces_are_mapped() {
    let report = with_vehicle(v1::VehicleState {
        shields: Some(v1::VehicleShields {
            level: 0.8,
            faces: vec![0.1, 0.2],
        }),
        flight: Some(v1::VehicleFlight {
            state: Some(v1::VehicleFlightState {
                is_landed: true,
                ..Default::default()
            }),
            ..Default::default()
        }),
        ..Default::default()
    });
    assert!(report.landed);
    assert_eq!(report.shield_faces, [0.1, 0.2]);
    for (raw, mode) in [
        (
            v1::VehicleMasterMode::Navigation as i32,
            Some(MasterMode::Nav),
        ),
        (v1::VehicleMasterMode::Scm as i32, Some(MasterMode::Scm)),
        (
            v1::VehicleMasterMode::Stealth as i32,
            Some(MasterMode::Stealth),
        ),
        (v1::VehicleMasterMode::Unspecified as i32, None),
        (99, None),
    ] {
        let report = with_vehicle(v1::VehicleState {
            master_mode: Some(v1::VehicleMasterModeState {
                mode: raw,
                spooled: false,
            }),
            ..Default::default()
        });
        assert_eq!(report.master_mode, mode, "{raw}");
        assert!(!report.landed);
    }
}

#[test]
fn warning_lights_have_two_levels() {
    let all = |raw: i32| {
        with_vehicle(v1::VehicleState {
            annunciators: Some(v1::VehicleAnnunciator {
                pwr: raw,
                wpn: raw,
                thr: raw,
                shld: raw,
                cool: raw,
                qdrv: raw,
                radr: raw,
                prox: raw,
                hit: raw,
                misl: raw,
            }),
            ..Default::default()
        })
        .alarms
    };
    let every = |on, level: AlarmLevel| Alarms {
        missile: on,
        hit: on,
        proximity: on,
        power: level,
        weapons: level,
        thrusters: level,
        shields: level,
        cooling: level,
        quantum_drive: level,
        radar: level,
    };
    use AnnunciatorState as State;
    for (raw, alarms) in [
        (State::Unspecified as i32, Alarms::default()),
        (State::Nominal as i32, Alarms::default()),
        (State::Off as i32, Alarms::default()),
        (State::MinorFlashing as i32, every(true, AlarmLevel::Minor)),
        (State::MinorOn as i32, every(true, AlarmLevel::Minor)),
        (State::MajorFlashing as i32, every(true, AlarmLevel::Major)),
        (State::MajorOn as i32, every(true, AlarmLevel::Major)),
        (99, Alarms::default()),
    ] {
        assert_eq!(all(raw), alarms, "{raw}");
    }
}

#[test]
fn each_warning_light_is_its_own() {
    let on = AnnunciatorState::MinorOn as i32;
    let minor = AlarmLevel::Minor;
    let none = v1::VehicleAnnunciator::default;
    let clear = Alarms::default;
    #[rustfmt::skip]
    let cases = [
        (v1::VehicleAnnunciator { pwr: on, ..none() }, Alarms { power: minor, ..clear() }),
        (v1::VehicleAnnunciator { wpn: on, ..none() }, Alarms { weapons: minor, ..clear() }),
        (v1::VehicleAnnunciator { thr: on, ..none() }, Alarms { thrusters: minor, ..clear() }),
        (v1::VehicleAnnunciator { shld: on, ..none() }, Alarms { shields: minor, ..clear() }),
        (v1::VehicleAnnunciator { cool: on, ..none() }, Alarms { cooling: minor, ..clear() }),
        (v1::VehicleAnnunciator { qdrv: on, ..none() }, Alarms { quantum_drive: minor, ..clear() }),
        (v1::VehicleAnnunciator { radr: on, ..none() }, Alarms { radar: minor, ..clear() }),
        (v1::VehicleAnnunciator { prox: on, ..none() }, Alarms { proximity: true, ..clear() }),
        (v1::VehicleAnnunciator { hit: on, ..none() }, Alarms { hit: true, ..clear() }),
        (v1::VehicleAnnunciator { misl: on, ..none() }, Alarms { missile: true, ..clear() }),
    ];
    for (annunciators, alarms) in cases {
        let report = with_vehicle(v1::VehicleState {
            annunciators: Some(annunciators),
            ..Default::default()
        });
        assert_eq!(report.alarms, alarms);
    }
}

#[test]
fn money_and_crime_change_nothing() {
    let frame = with_state(v1::ActorState {
        uec_balance: 987_654_321,
        crime_stat: 5,
        ..Default::default()
    });
    assert_eq!(frame, with_state(v1::ActorState::default()));
}
