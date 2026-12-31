//! The contract, the hazards, the crew role and the controlled vehicle, from built messages.

use sc_telemetry_proto::v1;
use vt_core::{
    ContractDetails, ContractReport, CrewRole, Gauge, QuantumReport, QuantumState, TelemetryFrame,
    VehicleReport,
};
use vt_telemetry::frame_from_proto;

fn with_state(state: v1::ActorState) -> TelemetryFrame {
    frame_from_proto(&v1::TelemetryStreamResponse {
        actor: Some(v1::ActorFrame {
            state: Some(state),
            ..Default::default()
        }),
        ..Default::default()
    })
}

fn with_vehicle(state: v1::VehicleState) -> Option<VehicleReport> {
    frame_from_proto(&v1::TelemetryStreamResponse {
        vehicle: Some(v1::VehicleFrame { state: Some(state) }),
        ..Default::default()
    })
    .controlled
}

fn name(display_name: &str) -> v1::LocationName {
    v1::LocationName {
        id: "TestId".into(),
        display_name: display_name.into(),
    }
}

#[test]
fn crew_roles_map_and_unknown_ones_are_dropped() {
    for (raw, role) in [
        (v1::ActorCrewRole::Unspecified as i32, None),
        (v1::ActorCrewRole::Pilot as i32, Some(CrewRole::Pilot)),
        (v1::ActorCrewRole::Gunner as i32, Some(CrewRole::Gunner)),
        (v1::ActorCrewRole::Crew as i32, Some(CrewRole::Crew)),
        (99, None),
    ] {
        let frame = with_state(v1::ActorState {
            crew_role: raw,
            ..Default::default()
        });
        assert_eq!(frame.crew_role, role, "{raw}");
    }
}

#[test]
fn hazards_are_mapped() {
    let gauge = |current| Some(v1::Gauge { current, max: 90.0 });
    let frame = frame_from_proto(&v1::TelemetryStreamResponse {
        actor: Some(v1::ActorFrame {
            vitals: Some(v1::ActorVitals {
                hunger: gauge(11.0),
                thirst: gauge(22.0),
                body_temperature: gauge(33.0),
                intoxication_level: 2,
                ..Default::default()
            }),
            environment: Some(v1::ActorEnvironment {
                external_temperature: 55.0,
                ambient_radiation_rate: 0.25,
                ..Default::default()
            }),
            ..Default::default()
        }),
        ..Default::default()
    });
    let expected = |current| Some(Gauge { current, max: 90.0 });
    assert_eq!(frame.food, expected(11.0));
    assert_eq!(frame.water, expected(22.0));
    assert_eq!(frame.body_temperature, expected(33.0));
    assert_eq!(frame.intoxication, 2);
    assert_eq!(frame.radiation_rate, Some(0.25));
}

fn contract(revision: u32, details: Option<v1::ContractDetails>) -> Option<ContractReport> {
    with_state(v1::ActorState {
        tracked_contract: Some(v1::ActorContract { revision, details }),
        ..Default::default()
    })
    .contract
}

#[test]
fn a_tracked_contract_is_mapped() {
    let details = v1::ContractDetails {
        contract_id: "test-haul".into(),
        title: "Test Haul".into(),
        giver_name: "Test Freight".into(),
        current_objective: Some(v1::ContractObjective {
            text: "Deliver 1/5 boxes".into(),
        }),
        objectives_completed: 1,
        objectives_total: 5,
        ends_at_unix_ms: Some(9_000_000),
    };
    assert_eq!(
        contract(3, Some(details)),
        Some(ContractReport {
            revision: 3,
            details: Some(ContractDetails {
                id: "test-haul".into(),
                title: "Test Haul".into(),
                giver: "Test Freight".into(),
                objective: "Deliver 1/5 boxes".into(),
                objectives_done: 1,
                objectives_total: 5,
                ends_at_ms: Some(9_000_000),
            }),
        })
    );
}

#[test]
fn a_contract_may_lack_details_an_objective_and_a_usable_end() {
    assert_eq!(
        contract(3, None),
        Some(ContractReport {
            revision: 3,
            details: None
        })
    );
    let details = v1::ContractDetails {
        ends_at_unix_ms: Some(-1),
        ..Default::default()
    };
    let details = contract(3, Some(details))
        .expect("tracked")
        .details
        .expect("sent");
    assert_eq!((details.objective.as_str(), details.ends_at_ms), ("", None));
    // The game counts revisions from 1.
    assert_eq!(contract(0, None), None);
}

#[test]
fn the_controlled_vehicle_is_mapped() {
    let report = with_vehicle(v1::VehicleState {
        name: "Test Cutter".into(),
        health: Some(0.9),
        shields: Some(v1::VehicleShields {
            level: 0.8,
            faces: vec![0.1, 0.2],
        }),
        flight: Some(v1::VehicleFlight {
            instruments: Some(v1::VehicleFlightInstruments {
                hydrogen_fuel: 0.7,
                quantum_fuel: Some(0.6),
                ..Default::default()
            }),
            ..Default::default()
        }),
        quantum_travel: Some(v1::VehicleQuantumTravel {
            state: v1::QuantumTravelState::Traveling as i32,
            destination: Some(name("Test Moon")),
            eta_seconds: Some(42.0),
            ..Default::default()
        }),
        ..Default::default()
    });
    assert_eq!(
        report,
        Some(VehicleReport {
            name: "Test Cutter".into(),
            hull: Some(0.9),
            shields: Some(0.8),
            hydrogen: Some(0.7),
            quantum_fuel: Some(0.6),
            quantum: Some(QuantumReport {
                state: QuantumState::Traveling,
                destination: "Test Moon".into(),
                eta_seconds: Some(42.0),
            }),
            shield_faces: vec![0.1, 0.2],
            ..VehicleReport::default()
        })
    );
}

#[test]
fn parts_the_vehicle_does_not_report_are_absent() {
    let report = with_vehicle(v1::VehicleState {
        name: "Test Cart".into(),
        ..Default::default()
    });
    assert_eq!(
        report,
        Some(VehicleReport {
            name: "Test Cart".into(),
            ..VehicleReport::default()
        })
    );
}

#[test]
fn quantum_states_map_and_unknown_ones_are_dropped() {
    use v1::QuantumTravelState as Proto;
    for (raw, state) in [
        (Proto::Off as i32, Some(QuantumState::Off)),
        (Proto::Idle as i32, Some(QuantumState::Idle)),
        (Proto::Aligning as i32, Some(QuantumState::Aligning)),
        (Proto::Traveling as i32, Some(QuantumState::Traveling)),
        (Proto::Cooldown as i32, Some(QuantumState::Cooldown)),
        (Proto::Unspecified as i32, None),
        (99, None),
    ] {
        let report = with_vehicle(v1::VehicleState {
            quantum_travel: Some(v1::VehicleQuantumTravel {
                state: raw,
                ..Default::default()
            }),
            ..Default::default()
        });
        let quantum = report.expect("in control").quantum;
        assert_eq!(quantum.map(|q| q.state), state, "{raw}");
    }
}

#[test]
fn an_empty_response_has_none_of_them() {
    let frame = frame_from_proto(&v1::TelemetryStreamResponse::default());
    assert_eq!(frame, TelemetryFrame::default());
    let blank_actor = with_state(v1::ActorState::default());
    assert_eq!((blank_actor.contract, blank_actor.crew_role), (None, None));
}
