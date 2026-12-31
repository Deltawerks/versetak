//! Converts one telemetry stream response into a `vt_core::TelemetryFrame`.
//!
//! Proto enum fields arrive as raw `i32`. Unknown numbers map to `Unknown` or are dropped,
//! so a newer game build can never make this panic.

use sc_telemetry_proto::v1;
use sc_telemetry_proto::v1::countermeasures::CountermeasureType;
use sc_telemetry_proto::v1::game_event::GameEventType;
use sc_telemetry_proto::v1::vehicle_annunciator::AnnunciatorState;
use vt_core::{
    AlarmLevel, Alarms, ContractDetails, ContractReport, Countermeasures, CrewRole, DropReadings,
    GameEvent, Gauge, Gear, Locomotion, MasterMode, OperatorMode, OutOfGame, QuantumReport,
    QuantumState, TelemetryFrame, VehicleKind, VehicleReport,
};

/// Reduces one telemetry frame from the game to the fields VerseTAK uses. The balance and the crime
/// stat are never among them.
pub fn frame_from_proto(resp: &v1::TelemetryStreamResponse) -> TelemetryFrame {
    let game = resp.game.as_ref();
    let game_state = game.and_then(|g| v1::GameState::try_from(g.state).ok());
    let debug = game.and_then(|g| g.debug.as_ref());

    let vitals = resp.actor.as_ref().and_then(|a| a.vitals.as_ref());
    let state = resp.actor.as_ref().and_then(|a| a.state.as_ref());
    let environment = resp.actor.as_ref().and_then(|a| a.environment.as_ref());

    let handle = state
        .map(|s| s.player_name.as_str())
        .filter(|name| !name.is_empty())
        .map(str::to_owned);

    let locomotion = state.map_or(Locomotion::Unknown, |s| locomotion(s.locomotion));

    let place = state
        .and_then(|s| s.location.as_ref())
        .map(|loc| {
            loc.hierarchy
                .iter()
                .filter(|n| !n.display_name.is_empty())
                .map(|n| n.display_name.clone())
                .collect()
        })
        .unwrap_or_default();

    let vehicle = if locomotion == Locomotion::Seated {
        resp.vehicle
            .as_ref()
            .and_then(|v| v.state.as_ref())
            .and_then(|s| vehicle_kind(s.r#type))
    } else {
        None
    };

    let events = resp
        .events
        .as_ref()
        .map(|e| {
            e.events
                .iter()
                .filter_map(|ev| game_event(ev.r#type))
                .collect()
        })
        .unwrap_or_default();

    TelemetryFrame {
        in_game: game_state == Some(v1::GameState::InGame),
        out_of_game: match game_state {
            Some(v1::GameState::FrontEnd) => Some(OutOfGame::Menu),
            Some(v1::GameState::Loading) => Some(OutOfGame::Loading),
            _ => None,
        },
        handle,
        health: vitals.and_then(|v| v.health).map(gauge),
        oxygen: vitals.and_then(|v| v.oxygen).map(gauge),
        heart_rate_bpm: vitals.and_then(|v| whole_bpm(v.heart_rate)),
        locomotion,
        place,
        vehicle,
        events,
        crew_role: state.and_then(|s| crew_role(s.crew_role)),
        operator: state.and_then(|s| s.operator_mode).and_then(operator_mode),
        seat_name: state
            .map(|s| s.seat_name.as_str())
            .filter(|name| !name.is_empty())
            .map(str::to_owned),
        armistice: state
            .and_then(|s| s.location.as_ref())
            .is_some_and(|location| location.armistice_zone),
        contract: state
            .and_then(|s| s.tracked_contract.as_ref())
            .and_then(contract),
        body_temperature: vitals.and_then(|v| v.body_temperature).map(gauge),
        radiation_rate: environment.map(|e| e.ambient_radiation_rate),
        outside_temperature: environment.map(|e| e.external_temperature),
        breathable: environment.map(|e| e.breathable_atmosphere),
        pressure: vitals.map(|v| v.pressure),
        gravity: vitals.map(|v| v.gravity),
        food: vitals.and_then(|v| v.hunger).map(gauge),
        water: vitals.and_then(|v| v.thirst).map(gauge),
        intoxication: vitals.map_or(0, |v| v.intoxication_level),
        // The game sends a vehicle frame only while the player controls a vehicle.
        controlled: resp
            .vehicle
            .as_ref()
            .and_then(|v| v.state.as_ref())
            .map(controlled),
        countermeasures: resp
            .weapons
            .as_ref()
            .and_then(|w| countermeasures(&w.countermeasures)),
        server_fps: debug.and_then(|d| d.server.as_ref()).map(|s| s.fps),
        ping_ms: debug.and_then(|d| d.network.as_ref()).map(|n| n.ping_ms),
    }
}

/// The charges in all pods, by type; `None` without a pod of a known type.
fn countermeasures(pods: &[v1::Countermeasures]) -> Option<Countermeasures> {
    let left = |wanted: CountermeasureType| {
        let same = pods.iter().filter(|pod| pod.r#type == wanted as i32);
        same.map(|pod| pod.amount).reduce(u32::saturating_add)
    };
    let (decoys, noise) = (
        left(CountermeasureType::Decoy),
        left(CountermeasureType::Noise),
    );
    (decoys.is_some() || noise.is_some()).then(|| Countermeasures {
        decoys: decoys.unwrap_or(0),
        noise: noise.unwrap_or(0),
    })
}

/// `None` for revision 0, which the game does not use: it means nothing is tracked.
fn contract(c: &v1::ActorContract) -> Option<ContractReport> {
    (c.revision != 0).then(|| ContractReport {
        revision: c.revision,
        details: c.details.as_ref().map(|d| ContractDetails {
            id: d.contract_id.clone(),
            title: d.title.clone(),
            giver: d.giver_name.clone(),
            objective: d
                .current_objective
                .as_ref()
                .map(|o| o.text.clone())
                .unwrap_or_default(),
            objectives_done: d.objectives_completed,
            objectives_total: d.objectives_total,
            ends_at_ms: d.ends_at_unix_ms.and_then(|ms| u64::try_from(ms).ok()),
        }),
    })
}

// Share flight instruments only near terrain, with the gear out, or on the ground.
// Zero radar altitude can also mean no radar return in space. Only is_landed
// means touchdown. Keep missing or unrecognised components out of the report.
fn drop_readings(vehicle: &v1::VehicleState) -> Option<DropReadings> {
    use v1::VehicleComponentDeploymentState as Deployment;
    use v1::vehicle_door_state::DoorOpenState;
    if vehicle.r#type != v1::VehicleType::Spaceship as i32 {
        return None;
    }
    let flight = vehicle.flight.as_ref()?;
    let state = flight.state.as_ref()?;
    let landed = state.is_landed;
    let instruments = flight.instruments.as_ref();
    let gear = match state.gear.and_then(|g| Deployment::try_from(g).ok()) {
        Some(Deployment::Retracted) => Some(Gear::Up),
        Some(Deployment::Deploying) => Some(Gear::Lowering),
        Some(Deployment::Deployed) => Some(Gear::Down),
        Some(Deployment::Retracting) => Some(Gear::Raising),
        _ => None,
    };
    let radar = instruments.map(|i| i.radar_altitude);
    let near = radar.is_some_and(|m| m > 0.0 && m <= 2000.0);
    if !landed && !near && matches!(gear, None | Some(Gear::Up)) {
        return None;
    }
    let open = vehicle.doors.as_ref().and_then(|d| match d.open_state() {
        DoorOpenState::Opened => Some(true),
        DoorOpenState::Closed => Some(false),
        _ => None,
    });
    let motion = instruments.filter(|_| !landed);
    Some(DropReadings {
        landed,
        alt: radar
            .filter(|m| !landed && *m > 0.0 && *m <= 65535.0)
            .map(|m| m.round().max(1.0) as u16),
        speed: motion
            .map(|i| i.speed)
            .filter(|s| (0.0..=5000.0).contains(s))
            .map(|s| s.round() as u16),
        vsi: motion
            .map(|i| i.vertical_speed_indicator)
            .filter(|s| s.abs() <= 5000.0)
            .map(|s| s.round() as i16),
        gear,
        open,
    })
}

fn controlled(state: &v1::VehicleState) -> VehicleReport {
    let instruments = state.flight.as_ref().and_then(|f| f.instruments.as_ref());
    VehicleReport {
        name: state.name.clone(),
        hull: state.health,
        shields: state.shields.as_ref().map(|s| s.level),
        shield_faces: state
            .shields
            .as_ref()
            .map(|s| s.faces.clone())
            .unwrap_or_default(),
        hydrogen: instruments.map(|i| i.hydrogen_fuel),
        quantum_fuel: instruments.and_then(|i| i.quantum_fuel),
        quantum: state.quantum_travel.as_ref().and_then(|q| {
            Some(QuantumReport {
                state: quantum_state(q.state)?,
                destination: q
                    .destination
                    .as_ref()
                    .map(|d| d.display_name.clone())
                    .unwrap_or_default(),
                eta_seconds: q.eta_seconds,
            })
        }),
        landed: state
            .flight
            .as_ref()
            .and_then(|f| f.state.as_ref())
            .is_some_and(|s| s.is_landed),
        master_mode: state.master_mode.as_ref().and_then(|m| master_mode(m.mode)),
        drop: drop_readings(state),
        alarms: state.annunciators.as_ref().map(alarms).unwrap_or_default(),
    }
}

fn master_mode(raw: i32) -> Option<MasterMode> {
    match v1::VehicleMasterMode::try_from(raw) {
        Ok(v1::VehicleMasterMode::Navigation) => Some(MasterMode::Nav),
        Ok(v1::VehicleMasterMode::Scm) => Some(MasterMode::Scm),
        Ok(v1::VehicleMasterMode::Stealth) => Some(MasterMode::Stealth),
        _ => None,
    }
}

fn alarms(lights: &v1::VehicleAnnunciator) -> Alarms {
    let on = |raw| alarm_level(raw) != AlarmLevel::None;
    Alarms {
        missile: on(lights.misl),
        hit: on(lights.hit),
        proximity: on(lights.prox),
        power: alarm_level(lights.pwr),
        weapons: alarm_level(lights.wpn),
        thrusters: alarm_level(lights.thr),
        shields: alarm_level(lights.shld),
        cooling: alarm_level(lights.cool),
        quantum_drive: alarm_level(lights.qdrv),
        radar: alarm_level(lights.radr),
    }
}

fn alarm_level(raw: i32) -> AlarmLevel {
    match AnnunciatorState::try_from(raw) {
        Ok(AnnunciatorState::MinorFlashing | AnnunciatorState::MinorOn) => AlarmLevel::Minor,
        Ok(AnnunciatorState::MajorFlashing | AnnunciatorState::MajorOn) => AlarmLevel::Major,
        _ => AlarmLevel::None,
    }
}

fn quantum_state(raw: i32) -> Option<QuantumState> {
    match v1::QuantumTravelState::try_from(raw) {
        Ok(v1::QuantumTravelState::Off) => Some(QuantumState::Off),
        Ok(v1::QuantumTravelState::Idle) => Some(QuantumState::Idle),
        Ok(v1::QuantumTravelState::Aligning) => Some(QuantumState::Aligning),
        Ok(v1::QuantumTravelState::Traveling) => Some(QuantumState::Traveling),
        Ok(v1::QuantumTravelState::Cooldown) => Some(QuantumState::Cooldown),
        _ => None,
    }
}

fn crew_role(raw: i32) -> Option<CrewRole> {
    match v1::ActorCrewRole::try_from(raw) {
        Ok(v1::ActorCrewRole::Pilot) => Some(CrewRole::Pilot),
        Ok(v1::ActorCrewRole::Gunner) => Some(CrewRole::Gunner),
        Ok(v1::ActorCrewRole::Crew) => Some(CrewRole::Crew),
        _ => None,
    }
}

fn operator_mode(raw: i32) -> Option<OperatorMode> {
    match v1::ActorOperatorMode::try_from(raw) {
        Ok(v1::ActorOperatorMode::Flight) => Some(OperatorMode::Flight),
        Ok(v1::ActorOperatorMode::Combat) => Some(OperatorMode::Combat),
        Ok(v1::ActorOperatorMode::Turret) => Some(OperatorMode::Turret),
        Ok(v1::ActorOperatorMode::Missile) => Some(OperatorMode::Missile),
        Ok(v1::ActorOperatorMode::Scanning) => Some(OperatorMode::Scan),
        Ok(v1::ActorOperatorMode::Mining) => Some(OperatorMode::Mining),
        Ok(v1::ActorOperatorMode::QuantumNavigation) => Some(OperatorMode::QuantumNavigation),
        Ok(v1::ActorOperatorMode::Refuel) => Some(OperatorMode::Refuel),
        Ok(v1::ActorOperatorMode::Salvage) => Some(OperatorMode::Salvage),
        _ => None,
    }
}

fn gauge(g: v1::Gauge) -> Gauge {
    Gauge {
        current: g.current,
        max: g.max,
    }
}

/// Rounded and clamped to 0..=300; `None` when it is not a number at all.
fn whole_bpm(raw: f32) -> Option<u16> {
    raw.is_finite()
        .then(|| raw.round().clamp(0.0, 300.0) as u16)
}

fn locomotion(raw: i32) -> Locomotion {
    match v1::ActorLocomotionState::try_from(raw) {
        Ok(v1::ActorLocomotionState::OnFoot) => Locomotion::OnFoot,
        Ok(v1::ActorLocomotionState::Eva) => Locomotion::Eva,
        Ok(v1::ActorLocomotionState::Seated) => Locomotion::Seated,
        _ => Locomotion::Unknown,
    }
}

fn vehicle_kind(raw: i32) -> Option<VehicleKind> {
    match v1::VehicleType::try_from(raw) {
        Ok(v1::VehicleType::Spaceship) => Some(VehicleKind::Spaceship),
        Ok(v1::VehicleType::Ground) => Some(VehicleKind::Ground),
        Ok(v1::VehicleType::Gravlev) => Some(VehicleKind::Gravlev),
        Ok(v1::VehicleType::Boat) => Some(VehicleKind::Boat),
        _ => None,
    }
}

fn game_event(raw: i32) -> Option<GameEvent> {
    match GameEventType::try_from(raw) {
        Ok(GameEventType::ActorSpawn) => Some(GameEvent::Spawn),
        Ok(GameEventType::ActorDead) => Some(GameEvent::Dead),
        Ok(GameEventType::ActorEnterSeat) => Some(GameEvent::EnterSeat),
        Ok(GameEventType::ActorLeaveSeat) => Some(GameEvent::LeaveSeat),
        Ok(GameEventType::ActorRespawn) => Some(GameEvent::Respawn),
        Ok(GameEventType::ActorDowned) => Some(GameEvent::Downed),
        _ => None,
    }
}
