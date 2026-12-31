//! Folds inputs into one `Status`.

use std::collections::VecDeque;

pub use crate::alarms::ALARM_HOLD_MS;
use crate::alarms::HeldAlarms;
use crate::input::{
    ContractDetails, ContractReport, GameEvent, Gauge, Input, LogEvent, TelemetryFrame,
    VehicleReport,
};
use crate::model::{
    Contract, ContractEnd, ControlledVehicle, Countermeasures, EndedContract, Injury, Locomotion,
    PlayerState, QuantumState, Severity, Status, VehicleKind,
};
use crate::rounding::{
    half_degrees, outside_degrees, percent_by_five, ping, radiation, ratio, shield_faces, tenths,
    whole_fps, whole_percent,
};
use crate::state_map::next_state;

/// How long a change between `OnFoot` and `Eva` must hold before it applies
/// (airlocks flicker between the two).
pub const LOCOMOTION_DEBOUNCE_MS: u64 = 1_500;

/// How long the player must stand somewhere other than where they joined a
/// ship channel before `tick` drops it as stale.
pub const STALE_CHANNEL_MS: u64 = 60_000;

/// How far a newly computed quantum arrival must be from the one shown to replace it.
pub const QUANTUM_ETA_SLACK_MS: u64 = 3_000;

/// How long an injury is kept: the game does not say when one is healed.
pub const INJURY_MS: u64 = 30 * 60 * 1_000;

/// Within this time the same part and tier is the same notice, logged twice.
pub const INJURY_REPEAT_MS: u64 = 10_000;

/// How many injuries are kept.
const INJURIES: usize = 4;

/// How many missions' titles are kept.
const TITLES: usize = 64;

/// What the log leaves in a title where the game did not fill in a name.
const UNFILLED: &str = "~mission(";

// A respawn event can be missed. Never infer one from an isolated health reading,
// a paused stream or a frozen copy of the vitals seen at death.
#[derive(Debug, Clone, PartialEq, Default)]
struct RespawnWatch {
    at_death: Option<(u16, Vec<String>)>,
    healthy_ms: Option<(u64, u64)>,
}

impl RespawnWatch {
    fn recovered(
        &mut self,
        at_ms: u64,
        s: &Status,
        motion: &Locomotion,
        events: &[GameEvent],
    ) -> bool {
        let pulse = s.heart_rate_bpm.filter(|&bpm| bpm > 0);
        let healthy = s.in_game
            && *motion != Locomotion::Unknown
            && s.health_pct == Some(100)
            && s.oxygen_pct.is_some_and(|o2| o2 > 0)
            && pulse.is_some();
        if events.contains(&GameEvent::Dead) {
            self.at_death = pulse.filter(|_| healthy).map(|bpm| (bpm, s.place.clone()));
            self.healthy_ms = None;
            return false;
        }
        if s.state == PlayerState::Dead && events.contains(&GameEvent::Downed) {
            // A late down event must not discard the frozen death-frame guard.
            self.healthy_ms = None;
            return false;
        }
        if s.state != PlayerState::Dead || !healthy {
            *self = Self::default();
            return false;
        }
        if let Some((bpm, place)) = &self.at_death
            && Some(*bpm) == pulse
            && *place == s.place
        {
            return false;
        }
        self.at_death = None;
        let since = match self.healthy_ms {
            Some((start, last)) if at_ms >= last && at_ms - last <= 500 => start,
            _ => at_ms,
        };
        self.healthy_ms = Some((since, at_ms));
        at_ms - since >= 2_000
    }
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Reducer {
    status: Status,
    respawn: RespawnWatch,
    /// Health when `Down` began; the revive baseline. `None` outside `Down`,
    /// or while down before any health reading has arrived.
    health_at_down: Option<u8>,
    /// An `OnFoot`/`Eva` change waiting out the debounce, with when it was first seen.
    pending_locomotion: Option<(Locomotion, u64)>,
    /// Innermost place name when the ship channel was joined; `None` until known.
    channel_place: Option<String>,
    /// When the stale-channel conditions began holding without a break.
    stale_since: Option<u64>,
    /// Whether a telemetry frame has ever supplied the handle.
    handle_from_telemetry: bool,
    /// The last contract details received on this connection, with their revision. The game
    /// sends them once per revision, so they are kept while the contract is not shown too.
    contract_details: Option<(u32, Option<Contract>)>,
    /// The ids and titles of the missions the log told last, the newest at the back.
    titles: VecDeque<(String, String)>,
    /// The warning lights of the vehicle in the status.
    alarms: HeldAlarms,
}

impl Reducer {
    pub fn new() -> Self {
        Self::default()
    }

    /// Returns the new status only when it differs from the previous one.
    pub fn apply(&mut self, at_ms: u64, input: Input) -> Option<Status> {
        let before = self.status.clone();
        match input {
            Input::Telemetry(frame) => self.apply_frame(at_ms, frame),
            // Losing telemetry keeps the player state as it was, but drops an unconfirmed
            // locomotion change: nothing can confirm it any more.
            Input::TelemetryLost => {
                self.respawn.healthy_ms = None;
                self.status.in_game = false;
                self.status.out_of_game = None;
                self.status.server_fps = None;
                self.status.ping_ms = None;
                self.pending_locomotion = None;
                self.status.health_pct = None;
                self.status.oxygen_pct = None;
                self.status.heart_rate_bpm = None;
                self.clear_extended();
                // The next connection sends the details again, and a restarted game counts its
                // revisions afresh.
                self.contract_details = None;
            }
            Input::Log(LogEvent::Incapacitated) => self.update_state(&[], true),
            Input::Log(LogEvent::ChannelJoined(channel)) => {
                self.status.ship_channel = Some(channel);
                self.channel_place = self.innermost_place();
                self.stale_since = None;
            }
            Input::Log(LogEvent::ChannelLeft(channel)) => {
                if self.status.ship_channel.as_ref() == Some(&channel) {
                    self.clear_channel();
                }
            }
            Input::Log(LogEvent::Shard(shard)) => self.status.shard = Some(shard),
            Input::Log(LogEvent::Handle(handle)) => {
                if !self.handle_from_telemetry {
                    self.status.handle = Some(handle);
                }
            }
            Input::Log(LogEvent::Injury {
                severity,
                part,
                tier,
            }) => self.add_injury(at_ms, severity, &part, tier),
            Input::Log(LogEvent::ContractTitle { id, title }) => self.keep_title(id, title),
            Input::Log(LogEvent::ContractEnded { id, player, how }) => {
                self.end_contract(at_ms, &id, &player, how);
            }
            // The game restarted: its channel, shard, player state, injuries and missions are gone,
            // and so is the old process's down-baseline.
            Input::LogReset => {
                self.respawn = RespawnWatch::default();
                self.clear_channel();
                self.status.shard = None;
                self.status.state = PlayerState::Unknown;
                self.health_at_down = None;
                self.status.injuries.clear();
                self.titles.clear();
                self.status.ended_contract = None;
            }
        }
        self.track_stale(at_ms);
        (self.status != before).then(|| self.status.clone())
    }

    /// Applies what time alone decides: a debounced locomotion change, a stale channel, a warning
    /// light that goes out and an injury that is too old.
    pub fn tick(&mut self, now_ms: u64) -> Option<Status> {
        let before = self.status.clone();
        if let Some((pending, since)) = self.pending_locomotion.clone()
            && now_ms >= since.saturating_add(LOCOMOTION_DEBOUNCE_MS)
        {
            self.pending_locomotion = None;
            self.status.locomotion = pending;
        }
        self.track_stale(now_ms);
        if let Some(since) = self.stale_since
            && now_ms.saturating_sub(since) >= STALE_CHANNEL_MS
        {
            self.clear_channel();
        }
        if let Some(vehicle) = &mut self.status.vehicle {
            vehicle.alarms = self.alarms.show(now_ms);
        }
        let injuries = &mut self.status.injuries;
        injuries.retain(|injury| now_ms.saturating_sub(injury.at_ms) < INJURY_MS);
        (self.status != before).then(|| self.status.clone())
    }

    pub fn status(&self) -> &Status {
        &self.status
    }

    fn apply_frame(&mut self, at_ms: u64, frame: TelemetryFrame) {
        let s = &mut self.status;
        s.in_game = frame.in_game;
        s.out_of_game = frame.out_of_game;
        s.server_fps = frame.server_fps.and_then(whole_fps);
        s.ping_ms = frame.ping_ms.and_then(ping);
        // The game sends the handle empty until the server supplies it.
        if let Some(handle) = frame.handle {
            s.handle = Some(handle);
            self.handle_from_telemetry = true;
        }
        s.health_pct = frame.health.as_ref().and_then(percent);
        s.oxygen_pct = frame.oxygen.as_ref().and_then(percent);
        // Vitals without a usable health reading are not filled in, so their 0 beats mean nothing.
        s.heart_rate_bpm = s.health_pct.and(frame.heart_rate_bpm);
        s.place = frame.place;
        let recovered = self
            .respawn
            .recovered(at_ms, s, &frame.locomotion, &frame.events);
        self.update_locomotion(at_ms, frame.locomotion, frame.vehicle);
        let events = if recovered {
            &[GameEvent::Respawn][..]
        } else {
            &frame.events
        };
        if events
            .iter()
            .any(|e| matches!(e, GameEvent::Spawn | GameEvent::Respawn))
        {
            self.status.injuries.clear();
        }
        self.update_state(events, false);

        self.update_contract(frame.contract);
        if !self.status.in_game {
            self.clear_extended();
            return;
        }
        let s = &mut self.status;
        s.body_temp_c = frame.body_temperature.as_ref().and_then(half_degrees);
        s.radiation_rate = frame.radiation_rate.and_then(radiation);
        // Until the game has filled in the player, it reports no air at 0 degrees.
        let filled_in = s.health_pct.is_some();
        let known = |reading: Option<f32>| reading.filter(|_| filled_in);
        s.outside_temp_c = known(frame.outside_temperature).and_then(outside_degrees);
        s.no_air = filled_in && frame.breathable == Some(false);
        s.pressure_atm = known(frame.pressure).and_then(|atm| tenths(atm, 100.0));
        s.gravity_g = known(frame.gravity).and_then(|g| tenths(g, 20.0));
        s.armistice = frame.armistice;
        s.food_pct = frame
            .food
            .as_ref()
            .and_then(ratio)
            .and_then(percent_by_five);
        s.water_pct = frame
            .water
            .as_ref()
            .and_then(ratio)
            .and_then(percent_by_five);
        s.intoxication = (frame.intoxication > 0).then(|| frame.intoxication.min(3) as u8);
        if s.locomotion == Locomotion::Seated {
            s.crew_role = frame.crew_role;
            s.operator = frame.operator;
            s.seat = frame.seat_name.as_deref().and_then(known_text);
            let pods = frame.countermeasures;
            let held = &mut self.alarms;
            s.vehicle = frame.controlled.and_then(|report| {
                controlled_vehicle(at_ms, report, pods, held, s.vehicle.as_ref())
            });
        } else {
            s.crew_role = None;
            s.operator = None;
            s.seat = None;
            s.vehicle = None;
        }
        if s.vehicle.is_none() {
            self.alarms = HeldAlarms::default();
        }
    }

    /// Adds an injury at the front, unless it is no real one or the notice of one that is there.
    fn add_injury(&mut self, at_ms: u64, severity: Severity, part: &str, tier: u8) {
        let Some(part) = known_text(part).filter(|_| (1..=3).contains(&tier)) else {
            return;
        };
        let injuries = &mut self.status.injuries;
        let told = |injury: &Injury| {
            injury.part == part
                && injury.tier == tier
                && injury.at_ms.abs_diff(at_ms) <= INJURY_REPEAT_MS
        };
        if injuries.iter().any(told) {
            return;
        }
        let injury = Injury {
            part,
            severity,
            tier,
            at_ms,
        };
        injuries.insert(0, injury);
        injuries.truncate(INJURIES);
    }

    /// Clears what is known only while telemetry reports the player in the game.
    fn clear_extended(&mut self) {
        let s = &mut self.status;
        s.crew_role = None;
        s.operator = None;
        s.seat = None;
        s.armistice = false;
        s.outside_temp_c = None;
        s.no_air = false;
        s.pressure_atm = None;
        s.gravity_g = None;
        s.contract = None;
        s.body_temp_c = None;
        s.radiation_rate = None;
        s.food_pct = None;
        s.water_pct = None;
        s.intoxication = None;
        s.vehicle = None;
        self.alarms = HeldAlarms::default();
    }

    /// Shows the details that belong to the reported revision. Until a new revision's details
    /// arrive, a contract already shown stays as it was.
    fn update_contract(&mut self, report: Option<ContractReport>) {
        let Some(ContractReport { revision, details }) = report else {
            self.status.contract = None;
            return;
        };
        if let Some(details) = details {
            self.contract_details = Some((revision, contract(details)));
        }
        if let Some((kept, contract)) = &self.contract_details
            && *kept == revision
        {
            self.status.contract.clone_from(contract);
        }
    }

    /// Keeps the title as the newest. One with an unfilled name does not replace a whole one.
    fn keep_title(&mut self, id: String, title: String) {
        let before = self.titles.iter().position(|(kept, _)| *kept == id);
        let title = match before.and_then(|at| self.titles.remove(at)) {
            Some((_, whole)) if title.contains(UNFILLED) && !whole.contains(UNFILLED) => whole,
            _ => title,
        };
        if self.titles.len() == TITLES {
            self.titles.pop_front();
        }
        self.titles.push_back((id, title));
    }

    /// Notes that this player quit or failed the mission's contract, when its title is known whole.
    fn end_contract(&mut self, at_ms: u64, id: &str, player: &str, how: ContractEnd) {
        let own = self.status.handle.as_deref();
        if own.is_some_and(|own| !own.eq_ignore_ascii_case(player)) {
            return;
        }
        let title = self.titles.iter().find(|(kept, _)| kept == id);
        let Some((_, title)) = title.filter(|(_, title)| !title.contains(UNFILLED)) else {
            return;
        };
        self.status.ended_contract = Some(EndedContract {
            title: title.clone(),
            how,
            at_ms,
        });
    }

    /// Debounces `OnFoot`/`Eva` changes; any change to or from `Seated` or
    /// `Unknown` applies at once.
    fn update_locomotion(
        &mut self,
        at_ms: u64,
        reported: Locomotion,
        vehicle: Option<VehicleKind>,
    ) {
        let current = &self.status.locomotion;
        let walking = |l: &Locomotion| matches!(l, Locomotion::OnFoot | Locomotion::Eva);
        if reported == *current {
            // Reporting the old value cancels a pending change.
            self.pending_locomotion = None;
        } else if walking(current) && walking(&reported) {
            let since = match &self.pending_locomotion {
                Some((pending, since)) if *pending == reported => *since,
                _ => at_ms,
            };
            if at_ms >= since.saturating_add(LOCOMOTION_DEBOUNCE_MS) {
                self.pending_locomotion = None;
                self.status.locomotion = reported;
            } else {
                self.pending_locomotion = Some((reported, since));
            }
        } else {
            self.pending_locomotion = None;
            self.status.locomotion = reported;
        }
        // The vehicle kind may arrive a few frames after sitting down.
        self.status.seated_vehicle = if self.status.locomotion == Locomotion::Seated {
            vehicle
        } else {
            None
        };
    }

    /// Starts the stale timer when all its conditions first hold and resets it
    /// whenever one stops holding. Only `tick` acts on it.
    fn track_stale(&mut self, at_ms: u64) {
        if self.status.ship_channel.is_none() {
            self.stale_since = None;
            return;
        }
        let here = self.innermost_place();
        if self.channel_place.is_none() {
            // Joined before the place was known: the first known place counts.
            self.channel_place = here.clone();
        }
        let elsewhere = here.is_some() && here != self.channel_place;
        if self.status.locomotion == Locomotion::OnFoot && elsewhere {
            self.stale_since.get_or_insert(at_ms);
        } else {
            self.stale_since = None;
        }
    }

    fn clear_channel(&mut self) {
        self.status.ship_channel = None;
        self.channel_place = None;
        self.stale_since = None;
    }

    fn innermost_place(&self) -> Option<String> {
        self.status.place.last().cloned()
    }

    /// Runs the state rules on the current health and keeps the revive baseline.
    fn update_state(&mut self, events: &[GameEvent], incapacitated_notice: bool) {
        let prev = self.status.state.clone();
        let health = self.status.health_pct;
        let next = next_state(
            prev.clone(),
            health,
            self.health_at_down,
            events,
            incapacitated_notice,
        );
        if next == PlayerState::Down {
            // A new `Down` records its health; an unknown baseline takes the
            // first known reading while down.
            if prev != PlayerState::Down || self.health_at_down.is_none() {
                self.health_at_down = health;
            }
        } else {
            self.health_at_down = None;
        }
        self.status.state = next;
    }
}

/// `round(current / max * 100)` clamped to 0..=100; `None` when the gauge has no usable max.
fn percent(gauge: &Gauge) -> Option<u8> {
    ratio(gauge).and_then(whole_percent)
}

/// Trimmed; `None` when nothing is left.
fn known_text(text: &str) -> Option<String> {
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

/// `None` without a title.
fn contract(details: ContractDetails) -> Option<Contract> {
    let count = |n: u32| n.min(99) as u8;
    Some(Contract {
        title: known_text(&details.title)?,
        id: known_text(&details.id),
        giver: known_text(&details.giver),
        objective: known_text(&details.objective),
        objectives_done: count(details.objectives_done),
        objectives_total: count(details.objectives_total),
        ends_at_ms: details.ends_at_ms,
    })
}

/// `None` without a name. `shown` is the vehicle in the status now, whose arrival time is kept
/// while the new one is close to it, so that a steady journey does not change the status.
fn controlled_vehicle(
    at_ms: u64,
    report: VehicleReport,
    pods: Option<Countermeasures>,
    held: &mut HeldAlarms,
    shown: Option<&ControlledVehicle>,
) -> Option<ControlledVehicle> {
    let name = known_text(&report.name)?;
    if shown.is_some_and(|vehicle| vehicle.name != name) {
        // Another vehicle has its own lights.
        *held = HeldAlarms::default();
    }
    let (quantum, quantum_destination, eta_seconds) = match report.quantum {
        Some(q) => (q.state, known_text(&q.destination), q.eta_seconds),
        None => (QuantumState::Off, None, None),
    };
    let quantum_eta_ms = eta_seconds
        .filter(|seconds| quantum == QuantumState::Traveling && seconds.is_finite())
        .map(|seconds| {
            // The cast turns a negative ETA into 0.
            let new = at_ms.saturating_add((f64::from(seconds) * 1000.0).round() as u64);
            shown
                .filter(|v| v.quantum_destination == quantum_destination)
                .and_then(|v| v.quantum_eta_ms)
                .filter(|old| old.abs_diff(new) <= QUANTUM_ETA_SLACK_MS)
                .unwrap_or(new)
        });
    Some(ControlledVehicle {
        name,
        hull_pct: report.hull.and_then(whole_percent),
        shields_pct: report.shields.and_then(percent_by_five),
        hydrogen_pct: report.hydrogen.and_then(percent_by_five),
        quantum_fuel_pct: report.quantum_fuel.and_then(percent_by_five),
        quantum,
        quantum_destination,
        quantum_eta_ms,
        landed: report.landed,
        drop: report.drop,
        master_mode: report.master_mode,
        shield_faces: shield_faces(&report.shield_faces),
        countermeasures: pods.map(|pods| Countermeasures {
            decoys: pods.decoys.min(999),
            noise: pods.noise.min(999),
        }),
        alarms: held.report(at_ms, report.alarms),
    })
}
