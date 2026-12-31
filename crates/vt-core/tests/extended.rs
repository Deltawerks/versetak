//! The contract, the hazards, the crew role and the controlled vehicle.

use vt_core::{
    Contract, ContractDetails, ContractReport, ControlledVehicle, CrewRole, Gauge, Input,
    Locomotion, QuantumReport, QuantumState, Reducer, Status, TelemetryFrame, VehicleReport,
};

fn frame() -> TelemetryFrame {
    TelemetryFrame {
        in_game: true,
        locomotion: Locomotion::OnFoot,
        ..TelemetryFrame::default()
    }
}

fn gauge(current: f32, max: f32) -> Option<Gauge> {
    Some(Gauge { current, max })
}

fn feed(r: &mut Reducer, at_ms: u64, frame: TelemetryFrame) -> Status {
    r.apply(at_ms, Input::Telemetry(frame));
    r.status().clone()
}

/// The status after one frame on a fresh reducer.
fn once(frame: TelemetryFrame) -> Status {
    feed(&mut Reducer::new(), 0, frame)
}

/// Whether every value this file is about is unknown.
fn all_unknown(s: &Status) -> bool {
    *s == Status {
        crew_role: None,
        contract: None,
        body_temp_c: None,
        radiation_rate: None,
        food_pct: None,
        water_pct: None,
        intoxication: None,
        vehicle: None,
        ..s.clone()
    }
}

/// Seated as pilot with every value known.
fn full() -> TelemetryFrame {
    TelemetryFrame {
        locomotion: Locomotion::Seated,
        crew_role: Some(CrewRole::Pilot),
        contract: tracked(3, Some(haul())),
        body_temperature: gauge(36.5, 100.0),
        radiation_rate: Some(0.4),
        food: gauge(72.0, 100.0),
        water: gauge(61.0, 100.0),
        intoxication: 1,
        controlled: Some(ship()),
        ..frame()
    }
}

// Contract

fn haul() -> ContractDetails {
    ContractDetails {
        id: "test-haul".into(),
        title: "Test Haul".into(),
        giver: "Test Freight".into(),
        objective: "Deliver 1/5 boxes".into(),
        objectives_done: 1,
        objectives_total: 5,
        ends_at_ms: Some(9_000_000),
    }
}

fn tracked(revision: u32, details: Option<ContractDetails>) -> Option<ContractReport> {
    Some(ContractReport { revision, details })
}

fn with_contract(contract: Option<ContractReport>) -> TelemetryFrame {
    TelemetryFrame {
        contract,
        ..frame()
    }
}

fn title(s: &Status) -> Option<&str> {
    s.contract.as_ref().map(|c| c.title.as_str())
}

#[test]
fn a_tracked_contract_is_carried_whole() {
    assert_eq!(
        once(with_contract(tracked(1, Some(haul())))).contract,
        Some(Contract {
            id: Some("test-haul".into()),
            title: "Test Haul".into(),
            giver: Some("Test Freight".into()),
            objective: Some("Deliver 1/5 boxes".into()),
            objectives_done: 1,
            objectives_total: 5,
            ends_at_ms: Some(9_000_000),
        })
    );
}

#[test]
fn contract_text_is_trimmed_empty_is_unknown_and_counts_are_clamped() {
    let details = ContractDetails {
        id: " ".into(),
        title: "  Test Haul ".into(),
        giver: String::new(),
        objective: "\t".into(),
        objectives_done: 100,
        objectives_total: u32::MAX,
        ends_at_ms: None,
    };
    assert_eq!(
        once(with_contract(tracked(1, Some(details)))).contract,
        Some(Contract {
            id: None,
            title: "Test Haul".into(),
            giver: None,
            objective: None,
            objectives_done: 99,
            objectives_total: 99,
            ends_at_ms: None,
        })
    );
}

#[test]
fn a_contract_without_a_title_is_not_shown() {
    let untitled = ContractDetails {
        title: "  ".into(),
        ..haul()
    };
    assert_eq!(
        once(with_contract(tracked(1, Some(untitled)))).contract,
        None
    );
}

#[test]
fn contract_details_are_kept_while_only_the_revision_comes() {
    let mut r = Reducer::new();
    feed(&mut r, 0, with_contract(tracked(3, Some(haul()))));
    assert_eq!(
        r.apply(1, Input::Telemetry(with_contract(tracked(3, None)))),
        None
    );
    // A new revision keeps the old details until its own arrive.
    let s = feed(&mut r, 2, with_contract(tracked(4, None)));
    assert_eq!(title(&s), Some("Test Haul"));
    let next = ContractDetails {
        title: "Test Haul II".into(),
        ..haul()
    };
    let s = feed(&mut r, 3, with_contract(tracked(4, Some(next))));
    assert_eq!(title(&s), Some("Test Haul II"));
    assert_eq!(feed(&mut r, 4, with_contract(None)).contract, None);
}

#[test]
fn a_contract_whose_details_never_came_is_unknown() {
    assert_eq!(once(with_contract(tracked(7, None))).contract, None);
}

#[test]
fn a_contract_comes_back_after_a_gap_only_for_its_own_revision() {
    let mut r = Reducer::new();
    feed(&mut r, 0, with_contract(tracked(3, Some(haul()))));
    // A loading screen on the same connection: the game does not send the details again.
    let loading = TelemetryFrame {
        in_game: false,
        ..with_contract(tracked(3, None))
    };
    assert_eq!(feed(&mut r, 1, loading).contract, None);
    let s = feed(&mut r, 2, with_contract(tracked(3, None)));
    assert_eq!(title(&s), Some("Test Haul"));
    // Another contract was tracked in the meantime: the old details are not its own.
    feed(&mut r, 3, with_contract(None));
    let s = feed(&mut r, 4, with_contract(tracked(5, None)));
    assert_eq!(s.contract, None);
}

#[test]
fn details_that_arrive_outside_the_game_are_shown_once_in_it() {
    let mut r = Reducer::new();
    let loading = TelemetryFrame {
        in_game: false,
        ..with_contract(tracked(3, Some(haul())))
    };
    assert_eq!(feed(&mut r, 0, loading).contract, None);
    let s = feed(&mut r, 1, with_contract(tracked(3, None)));
    assert_eq!(title(&s), Some("Test Haul"));
}

#[test]
fn a_new_connection_does_not_reuse_old_contract_details() {
    // A restarted game counts its revisions afresh.
    let mut r = Reducer::new();
    feed(&mut r, 0, with_contract(tracked(3, Some(haul()))));
    r.apply(1, Input::TelemetryLost);
    assert_eq!(r.status().contract, None);
    let s = feed(&mut r, 2, with_contract(tracked(3, None)));
    assert_eq!(s.contract, None);
}

// Hazards

#[test]
fn body_temperature_rounds_to_the_nearest_half_degree() {
    let of = |g| {
        once(TelemetryFrame {
            body_temperature: g,
            ..frame()
        })
        .body_temp_c
    };
    for (raw, shown) in [
        (36.5, 36.5),
        (37.24, 37.0),
        (37.26, 37.5),
        (37.74, 37.5),
        (37.76, 38.0),
        (-4.0, 0.0),
        (140.0, 100.0),
    ] {
        assert_eq!(of(gauge(raw, 100.0)), Some(shown), "{raw}");
    }
    assert_eq!(of(None), None);
    assert_eq!(of(gauge(f32::NAN, 100.0)), None);
    assert_eq!(of(gauge(0.0, 0.0)), None, "vitals that are not filled in");
}

#[test]
fn radiation_keeps_two_significant_digits_and_is_unknown_at_zero() {
    let of = |radiation_rate| {
        once(TelemetryFrame {
            radiation_rate,
            ..frame()
        })
        .radiation_rate
    };
    for (raw, shown) in [
        (0.01234, 0.012),
        (0.0996, 0.1),
        (1.26, 1.3),
        (123.0, 120.0),
        (999_999.0, 1_000_000.0),
        (5_000_000.0, 1_000_000.0),
    ] {
        assert_eq!(of(Some(raw)), Some(shown), "{raw}");
    }
    for nothing in [0.0, -0.0, -1.0, f32::NAN, f32::INFINITY] {
        assert_eq!(of(Some(nothing)), None, "{nothing}");
    }
    assert_eq!(of(None), None);
}

#[test]
fn food_and_water_are_steps_of_five_rounded_down() {
    let of = |food, water| {
        let s = once(TelemetryFrame {
            food,
            water,
            ..frame()
        });
        (s.food_pct, s.water_pct)
    };
    assert_eq!(
        of(gauge(19.0, 100.0), gauge(100.0, 100.0)),
        (Some(15), Some(100))
    );
    assert_eq!(
        of(gauge(20.0, 100.0), gauge(4.9, 100.0)),
        (Some(20), Some(0))
    );
    assert_eq!(
        of(gauge(30.0, 60.0), gauge(120.0, 100.0)),
        (Some(50), Some(100))
    );
    assert_eq!(of(None, gauge(0.0, 0.0)), (None, None));
}

#[test]
fn intoxication_is_one_to_three_and_unknown_at_zero() {
    for (raw, shown) in [
        (-1, None),
        (0, None),
        (1, Some(1)),
        (3, Some(3)),
        (9, Some(3)),
    ] {
        let s = once(TelemetryFrame {
            intoxication: raw,
            ..frame()
        });
        assert_eq!(s.intoxication, shown, "{raw}");
    }
}

#[test]
fn hazards_follow_the_frames() {
    let mut r = Reducer::new();
    let s = feed(&mut r, 0, full());
    assert_eq!(
        (s.body_temp_c, s.radiation_rate, s.food_pct, s.water_pct),
        (Some(36.5), Some(0.4), Some(70), Some(60))
    );
    assert_eq!(s.intoxication, Some(1));
    // Changes nobody would see change nothing.
    let same = TelemetryFrame {
        body_temperature: gauge(36.6, 100.0),
        radiation_rate: Some(0.401),
        food: gauge(71.9, 100.0),
        water: gauge(60.9, 100.0),
        ..full()
    };
    assert_eq!(r.apply(1, Input::Telemetry(same)), None);
    let worse = TelemetryFrame {
        body_temperature: gauge(34.0, 100.0),
        radiation_rate: Some(2.0),
        food: gauge(9.0, 100.0),
        water: gauge(8.0, 100.0),
        intoxication: 2,
        ..full()
    };
    let s = feed(&mut r, 2, worse);
    assert_eq!(
        (s.body_temp_c, s.radiation_rate, s.food_pct, s.water_pct),
        (Some(34.0), Some(2.0), Some(5), Some(5))
    );
    assert_eq!(s.intoxication, Some(2));
}

// Seat and vehicle

fn ship() -> VehicleReport {
    VehicleReport {
        name: "Test Cutter".into(),
        hull: Some(0.918),
        shields: Some(0.99),
        hydrogen: Some(0.5),
        quantum_fuel: Some(0.249),
        ..VehicleReport::default()
    }
}

fn drive(state: QuantumState, destination: &str, eta_seconds: Option<f32>) -> QuantumReport {
    QuantumReport {
        state,
        destination: destination.into(),
        eta_seconds,
    }
}

fn flying(controlled: VehicleReport) -> TelemetryFrame {
    TelemetryFrame {
        locomotion: Locomotion::Seated,
        crew_role: Some(CrewRole::Pilot),
        controlled: Some(controlled),
        ..frame()
    }
}

fn with_drive(quantum: QuantumReport) -> TelemetryFrame {
    flying(VehicleReport {
        quantum: Some(quantum),
        ..ship()
    })
}

#[test]
fn the_controlled_vehicle_is_carried_with_its_rounding() {
    assert_eq!(
        once(flying(ship())).vehicle,
        Some(ControlledVehicle {
            name: "Test Cutter".into(),
            hull_pct: Some(92),
            shields_pct: Some(95),
            hydrogen_pct: Some(50),
            quantum_fuel_pct: Some(20),
            quantum: QuantumState::Off,
            ..ControlledVehicle::default()
        })
    );
}

#[test]
fn every_step_of_five_survives_the_rounding_down() {
    for step in 0..=20u8 {
        let s = once(flying(VehicleReport {
            shields: Some(f32::from(step) / 20.0),
            hydrogen: Some(f32::from(step) * 0.05),
            ..ship()
        }));
        let vehicle = s.vehicle.expect("flying");
        assert_eq!(vehicle.shields_pct, Some(step * 5));
        assert_eq!(vehicle.hydrogen_pct, Some(step * 5));
    }
}

#[test]
fn parts_a_vehicle_does_not_have_are_unknown() {
    let bare = VehicleReport {
        hull: None,
        shields: None,
        hydrogen: Some(f32::NAN),
        quantum_fuel: None,
        ..ship()
    };
    let v = once(flying(bare)).vehicle.expect("flying");
    assert_eq!(
        (
            v.hull_pct,
            v.shields_pct,
            v.hydrogen_pct,
            v.quantum_fuel_pct
        ),
        (None, None, None, None)
    );
}

#[test]
fn a_vehicle_name_is_trimmed_and_required() {
    let named = |name: &str| {
        once(flying(VehicleReport {
            name: name.into(),
            ..ship()
        }))
        .vehicle
        .map(|v| v.name)
    };
    assert_eq!(named(" Test Cutter "), Some("Test Cutter".into()));
    assert_eq!(named("  "), None);
}

#[test]
fn the_vehicle_follows_the_frames() {
    let mut r = Reducer::new();
    feed(&mut r, 0, flying(ship()));
    let hit = VehicleReport {
        hull: Some(0.4),
        shields: Some(0.0),
        ..ship()
    };
    let v = feed(&mut r, 1, flying(hit)).vehicle.expect("flying");
    assert_eq!((v.hull_pct, v.shields_pct), (Some(40), Some(0)));
    // Still seated, no longer in control.
    let passenger = TelemetryFrame {
        controlled: None,
        crew_role: Some(CrewRole::Crew),
        ..flying(ship())
    };
    let s = feed(&mut r, 2, passenger);
    assert_eq!((s.vehicle, s.crew_role), (None, Some(CrewRole::Crew)));
}

#[test]
fn leaving_the_seat_clears_the_crew_role_and_the_vehicle() {
    for locomotion in [Locomotion::OnFoot, Locomotion::Eva, Locomotion::Unknown] {
        let mut r = Reducer::new();
        let s = feed(&mut r, 0, full());
        assert_eq!(s.crew_role, Some(CrewRole::Pilot));
        assert!(s.vehicle.is_some());
        // Even if the frame still carries them.
        let s = feed(
            &mut r,
            1,
            TelemetryFrame {
                locomotion,
                ..full()
            },
        );
        assert_eq!((s.crew_role, s.vehicle), (None, None));
        assert!(s.contract.is_some() && s.food_pct.is_some());
    }
}

// Quantum travel

fn eta(s: &Status) -> Option<u64> {
    s.vehicle.as_ref().and_then(|v| v.quantum_eta_ms)
}

#[test]
fn quantum_state_and_destination_follow_the_drive() {
    let mut r = Reducer::new();
    for (at, state, destination, shown) in [
        (0, QuantumState::Idle, "", None),
        (1, QuantumState::Aligning, " Test Moon ", Some("Test Moon")),
        (2, QuantumState::Traveling, "Test Moon", Some("Test Moon")),
        (3, QuantumState::Cooldown, "", None),
        (4, QuantumState::Off, "", None),
    ] {
        let s = feed(
            &mut r,
            at,
            with_drive(drive(state.clone(), destination, None)),
        );
        let v = s.vehicle.expect("flying");
        assert_eq!(v.quantum, state);
        assert_eq!(v.quantum_destination.as_deref(), shown);
        assert_eq!(v.quantum_eta_ms, None);
    }
}

#[test]
fn the_eta_holds_within_three_seconds_and_moves_beyond() {
    let travel = |s| with_drive(drive(QuantumState::Traveling, "Test Moon", Some(s)));
    let mut r = Reducer::new();
    assert_eq!(eta(&feed(&mut r, 10_000, travel(60.0))), Some(70_000));
    // A steady journey, and exactly 3 s either way, change nothing.
    for (at, seconds) in [(11_000, 59.0), (12_000, 61.0), (13_000, 54.0)] {
        assert_eq!(r.apply(at, Input::Telemetry(travel(seconds))), None);
    }
    assert_eq!(eta(&feed(&mut r, 14_000, travel(59.5))), Some(73_500));
    assert_eq!(eta(&feed(&mut r, 15_000, travel(50.0))), Some(65_000));
}

#[test]
fn a_new_destination_takes_its_own_eta() {
    let travel = |to, s| with_drive(drive(QuantumState::Traveling, to, Some(s)));
    let mut r = Reducer::new();
    feed(&mut r, 0, travel("Test Moon", 60.0));
    let s = feed(&mut r, 0, travel("Test Planet", 61.0));
    assert_eq!(eta(&s), Some(61_000));
}

#[test]
fn the_eta_ends_with_the_travel() {
    let travel = |s| with_drive(drive(QuantumState::Traveling, "Test Moon", s));
    for after in [
        travel(None),
        travel(Some(f32::NAN)),
        with_drive(drive(QuantumState::Cooldown, "Test Moon", Some(60.0))),
        flying(ship()),
    ] {
        let mut r = Reducer::new();
        assert!(eta(&feed(&mut r, 0, travel(Some(60.0)))).is_some());
        assert_eq!(eta(&feed(&mut r, 1, after)), None);
    }
}

// All of them together

#[test]
fn everything_is_cleared_when_telemetry_is_lost_or_the_player_is_not_in_game() {
    let outside = TelemetryFrame {
        in_game: false,
        ..full()
    };
    for input in [Input::TelemetryLost, Input::Telemetry(outside)] {
        let mut r = Reducer::new();
        assert!(!all_unknown(&feed(&mut r, 0, full())));
        r.apply(1, input);
        assert!(all_unknown(r.status()), "{:?}", r.status());
    }
}

#[test]
fn the_new_values_change_nothing_that_was_there_before() {
    let base = |locomotion| TelemetryFrame {
        locomotion,
        health: gauge(80.0, 100.0),
        oxygen: gauge(1.0, 1.0),
        heart_rate_bpm: Some(70),
        place: vec!["Stanton".into()],
        ..frame()
    };
    for locomotion in [Locomotion::Seated, Locomotion::OnFoot] {
        let without = once(base(locomotion.clone()));
        assert!(all_unknown(&without));
        let f = full();
        let with = once(TelemetryFrame {
            crew_role: f.crew_role,
            contract: f.contract,
            body_temperature: f.body_temperature,
            radiation_rate: f.radiation_rate,
            food: f.food,
            water: f.water,
            intoxication: 3,
            controlled: f.controlled,
            ..base(locomotion)
        });
        assert_eq!(
            Status {
                crew_role: None,
                contract: None,
                body_temp_c: None,
                radiation_rate: None,
                food_pct: None,
                water_pct: None,
                intoxication: None,
                vehicle: None,
                ..with
            },
            without
        );
    }
}
