use sc_telemetry_proto::v1;
use sc_telemetry_proto::v1::game_event::GameEventType;
use vt_core::{GameEvent, Gauge, Locomotion, TelemetryFrame, VehicleKind};
use vt_telemetry::frame_from_proto;

fn gauge(current: f32, max: f32) -> v1::Gauge {
    v1::Gauge { current, max }
}

fn actor(state: v1::ActorState) -> v1::ActorFrame {
    v1::ActorFrame {
        state: Some(state),
        ..Default::default()
    }
}

fn seated_in(locomotion: v1::ActorLocomotionState, kind: i32) -> v1::TelemetryStreamResponse {
    v1::TelemetryStreamResponse {
        actor: Some(actor(v1::ActorState {
            locomotion: locomotion as i32,
            ..Default::default()
        })),
        vehicle: Some(v1::VehicleFrame {
            state: Some(v1::VehicleState {
                r#type: kind,
                ..Default::default()
            }),
        }),
        ..Default::default()
    }
}

fn events(types: &[i32]) -> v1::TelemetryStreamResponse {
    v1::TelemetryStreamResponse {
        events: Some(v1::EventsFrame {
            events: types.iter().map(|&t| v1::GameEvent { r#type: t }).collect(),
        }),
        ..Default::default()
    }
}

#[test]
fn empty_response_is_an_empty_not_in_game_frame() {
    let frame = frame_from_proto(&v1::TelemetryStreamResponse::default());
    assert_eq!(
        frame,
        TelemetryFrame {
            in_game: false,
            handle: None,
            health: None,
            oxygen: None,
            heart_rate_bpm: None,
            locomotion: Locomotion::Unknown,
            place: vec![],
            vehicle: None,
            events: vec![],
            crew_role: None,
            contract: None,
            body_temperature: None,
            radiation_rate: None,
            food: None,
            water: None,
            intoxication: 0,
            controlled: None,
            ..TelemetryFrame::default()
        }
    );
}

#[test]
fn in_game_only_when_game_state_is_in_game() {
    let with_state = |s: v1::GameState| v1::TelemetryStreamResponse {
        game: Some(v1::GameFrame {
            state: s as i32,
            ..Default::default()
        }),
        ..Default::default()
    };
    assert!(frame_from_proto(&with_state(v1::GameState::InGame)).in_game);
    assert!(!frame_from_proto(&with_state(v1::GameState::Loading)).in_game);
    assert!(!frame_from_proto(&with_state(v1::GameState::FrontEnd)).in_game);
}

#[test]
fn vitals_and_handle_are_mapped() {
    let resp = v1::TelemetryStreamResponse {
        actor: Some(v1::ActorFrame {
            vitals: Some(v1::ActorVitals {
                health: Some(gauge(42.5, 100.0)),
                oxygen: Some(gauge(80.0, 120.0)),
                ..Default::default()
            }),
            state: Some(v1::ActorState {
                player_name: "TESTPILOT".into(),
                locomotion: v1::ActorLocomotionState::OnFoot as i32,
                ..Default::default()
            }),
            ..Default::default()
        }),
        ..Default::default()
    };
    let frame = frame_from_proto(&resp);
    assert_eq!(frame.handle.as_deref(), Some("TESTPILOT"));
    assert_eq!(
        frame.health,
        Some(Gauge {
            current: 42.5,
            max: 100.0
        })
    );
    assert_eq!(
        frame.oxygen,
        Some(Gauge {
            current: 80.0,
            max: 120.0
        })
    );
    assert_eq!(frame.locomotion, Locomotion::OnFoot);
}

#[test]
fn vitals_absent_gives_no_gauges() {
    let resp = v1::TelemetryStreamResponse {
        actor: Some(actor(v1::ActorState {
            player_name: "WINGMATE".into(),
            ..Default::default()
        })),
        ..Default::default()
    };
    let frame = frame_from_proto(&resp);
    assert_eq!(frame.health, None);
    assert_eq!(frame.oxygen, None);
    assert_eq!(frame.heart_rate_bpm, None);
    assert_eq!(frame.handle.as_deref(), Some("WINGMATE"));
}

#[test]
fn heart_rate_is_whole_beats_within_the_limits() {
    let converted = |heart_rate: f32| {
        frame_from_proto(&v1::TelemetryStreamResponse {
            actor: Some(v1::ActorFrame {
                vitals: Some(v1::ActorVitals {
                    heart_rate,
                    ..Default::default()
                }),
                ..Default::default()
            }),
            ..Default::default()
        })
        .heart_rate_bpm
    };
    for (raw, bpm) in [
        (61.4, 61),
        (61.5, 62),
        (0.0, 0),
        (-3.0, 0),
        (300.0, 300),
        (400.0, 300),
    ] {
        assert_eq!(converted(raw), Some(bpm), "{raw}");
    }
    for unusable in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        assert_eq!(converted(unusable), None, "{unusable}");
    }
}

#[test]
fn empty_player_name_is_none() {
    let resp = v1::TelemetryStreamResponse {
        actor: Some(actor(v1::ActorState::default())),
        ..Default::default()
    };
    assert_eq!(frame_from_proto(&resp).handle, None);
}

#[test]
fn location_hierarchy_keeps_order() {
    let name = |d: &str| v1::LocationName {
        id: String::new(),
        display_name: d.into(),
    };
    let resp = v1::TelemetryStreamResponse {
        actor: Some(actor(v1::ActorState {
            location: Some(v1::ActorLocation {
                hierarchy: vec![
                    name("Stanton"),
                    name(""),
                    name("Daymar"),
                    name("Shubin SAL-2"),
                ],
                ..Default::default()
            }),
            ..Default::default()
        })),
        ..Default::default()
    };
    assert_eq!(
        frame_from_proto(&resp).place,
        vec!["Stanton", "Daymar", "Shubin SAL-2"]
    );
}

#[test]
fn eva_maps_to_eva() {
    let resp = seated_in(v1::ActorLocomotionState::Eva, 0);
    assert_eq!(frame_from_proto(&resp).locomotion, Locomotion::Eva);
}

#[test]
fn vehicle_kind_only_when_seated() {
    let seated = frame_from_proto(&seated_in(
        v1::ActorLocomotionState::Seated,
        v1::VehicleType::Ground as i32,
    ));
    assert_eq!(seated.locomotion, Locomotion::Seated);
    assert_eq!(seated.vehicle, Some(VehicleKind::Ground));

    let on_foot = frame_from_proto(&seated_in(
        v1::ActorLocomotionState::OnFoot,
        v1::VehicleType::Spaceship as i32,
    ));
    assert_eq!(on_foot.vehicle, None);

    let unspecified = frame_from_proto(&seated_in(
        v1::ActorLocomotionState::Seated,
        v1::VehicleType::Unspecified as i32,
    ));
    assert_eq!(unspecified.vehicle, None);

    for (proto, kind) in [
        (v1::VehicleType::Spaceship, VehicleKind::Spaceship),
        (v1::VehicleType::Gravlev, VehicleKind::Gravlev),
        (v1::VehicleType::Boat, VehicleKind::Boat),
    ] {
        let frame = frame_from_proto(&seated_in(v1::ActorLocomotionState::Seated, proto as i32));
        assert_eq!(frame.vehicle, Some(kind));
    }
}

#[test]
fn all_six_event_types_map() {
    let resp = events(&[
        GameEventType::ActorSpawn as i32,
        GameEventType::ActorDead as i32,
        GameEventType::ActorEnterSeat as i32,
        GameEventType::ActorLeaveSeat as i32,
        GameEventType::ActorRespawn as i32,
        GameEventType::ActorDowned as i32,
    ]);
    assert_eq!(
        frame_from_proto(&resp).events,
        vec![
            GameEvent::Spawn,
            GameEvent::Dead,
            GameEvent::EnterSeat,
            GameEvent::LeaveSeat,
            GameEvent::Respawn,
            GameEvent::Downed,
        ]
    );
}

#[test]
fn unspecified_event_is_dropped() {
    let resp = events(&[
        GameEventType::Unspecified as i32,
        GameEventType::ActorDowned as i32,
    ]);
    assert_eq!(frame_from_proto(&resp).events, vec![GameEvent::Downed]);
}

#[test]
fn unknown_enum_number_does_not_panic() {
    let mut resp = seated_in(v1::ActorLocomotionState::Seated, 99);
    resp.game = Some(v1::GameFrame {
        state: 99,
        ..Default::default()
    });
    resp.events = Some(v1::EventsFrame {
        events: vec![v1::GameEvent { r#type: 99 }],
    });
    let frame = frame_from_proto(&resp);
    assert!(!frame.in_game);
    assert_eq!(frame.vehicle, None);
    assert!(frame.events.is_empty());

    let mut odd_locomotion = seated_in(v1::ActorLocomotionState::Seated, 1);
    odd_locomotion
        .actor
        .as_mut()
        .unwrap()
        .state
        .as_mut()
        .unwrap()
        .locomotion = 99;
    let frame = frame_from_proto(&odd_locomotion);
    assert_eq!(frame.locomotion, Locomotion::Unknown);
    assert_eq!(frame.vehicle, None);
}
