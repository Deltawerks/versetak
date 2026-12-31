//! The records a member shares with the op: the slow one (`roster`), the fast one (`vitals`) and the
//! brief one (`brief`), which is a copy of some of the slow one's fields. Unknown fields are left
//! out, and `seen` is added by the client to every write.

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Serialize;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use vt_core::{
    AlarmLevel, Alarms, Contract, ContractEnd, ControlledVehicle, Countermeasures, CrewRole,
    DropReadings, EndedContract, Injury, Locomotion, MasterMode, OperatorMode, OutOfGame,
    PlayerState, QuantumState, Severity, Status, VehicleKind,
};

/// Health below this is critical.
const CRITICAL_BELOW: u8 = 20;
/// Health below this is low.
const LOW_BELOW: u8 = 40;
/// An arrival further ahead than this is not a real one.
const LONGEST_TRAVEL_MS: u64 = 24 * 60 * 60 * 1000;

/// A ship in the air this high above the ground or lower, in metres, is on its final approach.
const FINAL_APPROACH_M: u16 = 200;

/// How the member is doing, as the board colours it.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Level {
    Up,
    Low,
    Crit,
    Down,
    Dead,
    Unknown,
}

impl Level {
    fn of(status: &Status) -> Level {
        // The status keeps the last state when telemetry is lost, and a game that crashed must not
        // leave the player down for ever.
        if !status.in_game {
            return Level::Unknown;
        }
        match (&status.state, status.health_pct) {
            (PlayerState::Down, _) => Level::Down,
            (PlayerState::Dead, _) => Level::Dead,
            (_, None) => Level::Unknown,
            (_, Some(health)) if health < CRITICAL_BELOW => Level::Crit,
            (_, Some(health)) if health < LOW_BELOW => Level::Low,
            (_, Some(_)) => Level::Up,
        }
    }
}

/// The health in fifths, rounded up: 0 only when there is none left. `None` when it is not known,
/// which it also is out of the game, as for [`Level::of`].
fn health_step(status: &Status) -> Option<u8> {
    let health = status.health_pct.filter(|_| status.in_game)?;
    Some(health.min(100).div_ceil(20))
}

/// The tracked contract.
#[derive(Clone, Debug, PartialEq, Serialize)]
struct ContractRecord {
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    t: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    g: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    o: Option<String>,
    n: u8,
    m: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    end: Option<u64>,
}

impl ContractRecord {
    /// `None` without a title, which the record has to have.
    fn of(contract: &Contract) -> Option<ContractRecord> {
        Some(ContractRecord {
            id: known(contract.id.as_deref(), 80),
            t: filled(Some(&contract.title), 100)?,
            g: filled(contract.giver.as_deref(), 80),
            o: filled(contract.objective.as_deref(), 160),
            n: contract.objectives_done.min(99),
            m: contract.objectives_total.min(99),
            end: contract.ends_at_ms,
        })
    }
}

/// The contract that the member last quit or failed.
#[derive(Clone, Debug, PartialEq, Serialize)]
struct EndedContractRecord {
    t: String,
    /// `q` for quit, `f` for failed.
    h: &'static str,
    at: u64,
}

impl EndedContractRecord {
    /// `None` without a title, which the record has to have. The title is cleaned like the tracked
    /// contract's, because the board compares the two.
    fn of(contract: &EndedContract) -> Option<EndedContractRecord> {
        Some(EndedContractRecord {
            t: filled(Some(&contract.title), 100)?,
            h: match contract.how {
                ContractEnd::Quit => "q",
                ContractEnd::Failed => "f",
            },
            at: contract.at_ms,
        })
    }
}

/// The controlled vehicle and its quantum drive.
#[derive(Clone, Debug, PartialEq, Serialize)]
struct VehicleRecord {
    n: String,
    state: QuantumState,
    #[serde(skip_serializing_if = "Option::is_none")]
    dest: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    eta: Option<u64>,
}

impl VehicleRecord {
    /// `None` without a name, which the record has to have.
    fn of(vehicle: &ControlledVehicle, now_ms: u64) -> Option<VehicleRecord> {
        let ahead = |eta: &u64| *eta > now_ms && *eta - now_ms <= LONGEST_TRAVEL_MS;
        Some(VehicleRecord {
            n: known(Some(&vehicle.name), 80)?,
            state: vehicle.quantum.clone(),
            dest: known(vehicle.quantum_destination.as_deref(), 80),
            eta: vehicle.quantum_eta_ms.filter(ahead),
        })
    }
}

/// An injury.
#[derive(Clone, Debug, PartialEq, Serialize)]
struct InjuryRecord {
    p: String,
    s: Severity,
    t: u8,
    at: u64,
}

impl InjuryRecord {
    /// `None` without a body part, which the record has to have.
    fn of(injury: &Injury) -> Option<InjuryRecord> {
        Some(InjuryRecord {
            p: clean(&injury.part, 24)?,
            s: injury.severity.clone(),
            t: injury.tier.clamp(1, 3),
            at: injury.at_ms,
        })
    }
}

/// The countermeasure charges left.
#[derive(Clone, Debug, PartialEq, Serialize)]
struct CountermeasuresRecord {
    d: u32,
    n: u32,
}

impl CountermeasuresRecord {
    fn of(pods: &Countermeasures) -> CountermeasuresRecord {
        CountermeasuresRecord {
            d: pods.decoys.min(999),
            n: pods.noise.min(999),
        }
    }
}

/// The warning lights that are on: 1, or 2 for a subsystem's major trouble.
#[derive(Clone, Debug, PartialEq, Serialize)]
struct AlarmsRecord {
    #[serde(skip_serializing_if = "Option::is_none")]
    m: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    h: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    x: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    p: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    w: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    t: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    s: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    c: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    q: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    r: Option<u8>,
}

impl AlarmsRecord {
    /// `None` while no light is on.
    fn of(alarms: &Alarms) -> Option<AlarmsRecord> {
        let on = |lit: bool| lit.then_some(1);
        let level = |level| match level {
            AlarmLevel::None => None,
            AlarmLevel::Minor => Some(1),
            AlarmLevel::Major => Some(2),
        };
        (*alarms != Alarms::default()).then(|| AlarmsRecord {
            m: on(alarms.missile),
            h: on(alarms.hit),
            x: on(alarms.proximity),
            p: level(alarms.power),
            w: level(alarms.weapons),
            t: level(alarms.thrusters),
            s: level(alarms.shields),
            c: level(alarms.cooling),
            q: level(alarms.quantum_drive),
            r: level(alarms.radar),
        })
    }
}

/// Why the game is not connected.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum NoGame {
    /// Nothing answers on the game's telemetry port.
    #[serde(rename = "wait")]
    Silent,
    /// The install has no passphrase: Game Telemetry is off in it, or the game was not started
    /// again since it was turned on.
    #[serde(rename = "notel")]
    TelemetryOff,
    /// The game refused the passphrase.
    #[serde(rename = "refused")]
    Refused,
    /// No game folder was found.
    #[serde(rename = "nogame")]
    NotFound,
}

/// What the slow record says about the program itself.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct About {
    /// The join link's nonce: the browser that made the link and acts for this player.
    pub nonce: Option<String>,
    /// `None` while telemetry is live.
    pub no_game: Option<NoGame>,
    /// The name of the game's channel folder, such as `LIVE`.
    pub channel: Option<String>,
    /// Whether the identity was made during this session.
    pub new_identity: bool,
}

/// The slow record, `roster/{uid}`: who the member is, where, and on what.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct RosterRecord {
    handle: String,
    lvl: Level,
    /// The health for whoever does not read the fast record: see [`health_step`].
    #[serde(skip_serializing_if = "Option::is_none")]
    hb: Option<u8>,
    st_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    loco: Option<Locomotion>,
    #[serde(skip_serializing_if = "Option::is_none")]
    crew: Option<CrewRole>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    place: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ship: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    veh: Option<VehicleKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    shard: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ct: Option<ContractRecord>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cq: Option<EndedContractRecord>,
    #[serde(skip_serializing_if = "Option::is_none")]
    qt: Option<VehicleRecord>,
    #[serde(skip_serializing_if = "Option::is_none")]
    op: Option<OperatorMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    seat: Option<String>,
    /// `true` or left out, like `ld`.
    #[serde(skip_serializing_if = "Option::is_none")]
    arm: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    gs: Option<OutOfGame>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ld: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mm: Option<MasterMode>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    inj: Vec<InjuryRecord>,
    #[serde(skip_serializing_if = "Option::is_none")]
    jn: Option<String>,
    /// The claim the player joined by. Only the player's program can attest it on their record.
    #[serde(skip_serializing_if = "Option::is_none")]
    jk: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    gl: Option<NoGame>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<&'static str>,
    in_game: bool,
    ver: String,
}

impl RosterRecord {
    /// `state_at_ms` is when `status.state` last changed and `now_ms` the present, both in Unix
    /// milliseconds. A nonce that [`is_nonce`] refuses is left out, and so is a channel whose name
    /// has other characters than the hub takes.
    pub fn from_status(
        status: &Status,
        state_at_ms: u64,
        now_ms: u64,
        version: &str,
        about: &About,
    ) -> RosterRecord {
        let vehicle = own_vehicle(status);
        RosterRecord {
            handle: known(status.handle.as_deref(), 40).unwrap_or_else(|| "?".to_owned()),
            lvl: Level::of(status),
            hb: health_step(status),
            st_at: state_at_ms,
            loco: Some(status.locomotion.clone()).filter(|l| *l != Locomotion::Unknown),
            crew: status.crew_role.clone(),
            place: status.place.iter().take(8).map(|p| cut(p, 80)).collect(),
            ship: known(status.ship_channel.as_deref(), 120),
            veh: status.seated_vehicle.clone(),
            shard: known(status.shard.as_deref(), 80),
            ct: status.contract.as_ref().and_then(ContractRecord::of),
            cq: status
                .ended_contract
                .as_ref()
                .and_then(EndedContractRecord::of),
            qt: vehicle.and_then(|v| VehicleRecord::of(v, now_ms)),
            op: status.operator.clone(),
            seat: status.seat.as_deref().and_then(|seat| clean(seat, 32)),
            arm: status.armistice.then_some(true),
            gs: status.out_of_game.clone(),
            ld: vehicle.and_then(|v| v.landed.then_some(true)),
            mm: vehicle.and_then(|v| v.master_mode.clone()),
            inj: status
                .injuries
                .iter()
                .filter_map(InjuryRecord::of)
                .take(4)
                .collect(),
            jn: about.nonce.clone().filter(|nonce| is_nonce(nonce)),
            jk: about.nonce.as_deref().and_then(join_claim),
            gl: about.no_game,
            ch: about.channel.as_deref().and_then(channel),
            id: about.new_identity.then_some("new"),
            in_game: status.in_game,
            ver: cut(version, 20),
        }
    }

    /// The brief record that belongs to this one. All its fields are plain copies but `pl`, which is
    /// the last name of `place`.
    pub fn brief(&self) -> BriefRecord {
        BriefRecord {
            handle: self.handle.clone(),
            lvl: self.lvl,
            hb: self.hb,
            st_at: self.st_at,
            in_game: self.in_game,
            gs: self.gs.clone(),
            shard: self.shard.clone(),
            jn: self.jn.clone(),
            id: self.id,
            ship: self.ship.clone(),
            crew: self.crew.clone(),
            pl: self.place.last().cloned(),
            loco: self.loco.clone(),
        }
    }

    pub(crate) fn callsign(&self) -> &str {
        &self.handle
    }

    pub(crate) fn version(&self) -> &str {
        &self.ver
    }
}

/// The brief record, `brief/{uid}`: what every board shows of everybody. Only
/// [`RosterRecord::brief`] makes one, so its fields are always those of the slow record.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct BriefRecord {
    handle: String,
    lvl: Level,
    #[serde(skip_serializing_if = "Option::is_none")]
    hb: Option<u8>,
    st_at: u64,
    in_game: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    gs: Option<OutOfGame>,
    #[serde(skip_serializing_if = "Option::is_none")]
    shard: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    jn: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ship: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    crew: Option<CrewRole>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pl: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    loco: Option<Locomotion>,
}

/// One write of the brief record.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum BriefWrite {
    Whole(BriefRecord),
    /// Only what [`changes`] names. Nothing at all says that the record still holds.
    Change(Map<String, Value>),
}

/// The fast record, `vitals/{uid}`: what changes all the time in a fight.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct VitalsRecord {
    #[serde(skip_serializing_if = "Option::is_none")]
    hp: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    o2: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hr: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bt: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rad: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    food: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    water: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tox: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    xt: Option<i16>,
    /// `false` or left out.
    #[serde(skip_serializing_if = "Option::is_none")]
    air: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    atm: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    g: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hull: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sh: Option<u8>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    sf: Vec<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    drop: Option<DropReadings>,
    #[serde(skip_serializing_if = "Option::is_none")]
    h2: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    qf: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cm: Option<CountermeasuresRecord>,
    #[serde(skip_serializing_if = "Option::is_none")]
    al: Option<AlarmsRecord>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sv: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ping: Option<u16>,
}

impl VitalsRecord {
    pub fn from_status(status: &Status) -> VitalsRecord {
        let percent = |value: Option<u8>| value.map(|pct| pct.min(100));
        let vehicle = own_vehicle(status);
        let of_vehicle =
            |value: fn(&ControlledVehicle) -> Option<u8>| percent(vehicle.and_then(value));
        VitalsRecord {
            hp: percent(status.health_pct),
            o2: percent(status.oxygen_pct),
            hr: status.heart_rate_bpm.map(|bpm| bpm.min(300)),
            bt: status.body_temp_c.map(decimal).map(|t| t.clamp(0.0, 100.0)),
            rad: status
                .radiation_rate
                .map(decimal)
                .filter(|rate| *rate > 0.0)
                .map(|rate| rate.min(1_000_000.0)),
            food: percent(status.food_pct),
            water: percent(status.water_pct),
            tox: status.intoxication.filter(|t| *t > 0).map(|t| t.min(3)),
            xt: status.outside_temp_c.map(|t| t.clamp(-300, 2000)),
            air: status.no_air.then_some(false),
            atm: status
                .pressure_atm
                .map(decimal)
                .map(|atm| atm.clamp(0.0, 100.0)),
            g: status.gravity_g.map(decimal).map(|g| g.clamp(0.0, 20.0)),
            hull: of_vehicle(|v| v.hull_pct),
            sh: of_vehicle(|v| v.shields_pct),
            sf: vehicle.map_or(Vec::new(), |v| {
                v.shield_faces.iter().map(|face| *face.min(&100)).collect()
            }),
            h2: of_vehicle(|v| v.hydrogen_pct),
            drop: vehicle
                .filter(|v| {
                    status.in_game
                        && status.state == PlayerState::Up
                        && status.crew_role == Some(CrewRole::Pilot)
                        && status.locomotion == Locomotion::Seated
                        && status.seated_vehicle == Some(VehicleKind::Spaceship)
                        && v.quantum != QuantumState::Traveling
                })
                .and_then(|v| v.drop),
            qf: of_vehicle(|v| v.quantum_fuel_pct),
            cm: vehicle
                .and_then(|v| v.countermeasures.as_ref())
                .map(CountermeasuresRecord::of),
            al: vehicle.and_then(|v| AlarmsRecord::of(&v.alarms)),
            sv: status.server_fps.map(|fps| fps.min(500)),
            ping: status.ping_ms.map(|ms| ms.min(5000)),
        }
    }

    /// Whether the change from `other` to this has to go out at the fast pace.
    pub(crate) fn urgently_differs(&self, other: &VitalsRecord) -> bool {
        approach_urgently_differs(self.drop.as_ref(), other.drop.as_ref())
            || (self.hp, self.o2, self.tox, &self.al) != (other.hp, other.o2, other.tox, &other.al)
    }
}

/// In flight the numbers differ at nearly every look, so they are urgent on final approach only.
fn approach_urgently_differs(now: Option<&DropReadings>, before: Option<&DropReadings>) -> bool {
    let (Some(now), Some(before)) = (now, before) else {
        return now.is_some() != before.is_some();
    };
    let final_approach = !now.landed && now.alt.is_some_and(|alt| alt <= FINAL_APPROACH_M);
    (now.landed, now.gear, now.open) != (before.landed, before.gear, before.open)
        || (final_approach && now != before)
}

/// What turns `held` into `record`: each field whose value differs, whole, and `null` for each that
/// is gone.
pub(crate) fn changes<R: Serialize>(held: &R, record: &R) -> Map<String, Value> {
    let held = fields(held);
    let mut changes = fields(record);
    let gone = held.keys().filter(|name| !changes.contains_key(*name));
    let gone: Vec<String> = gone.cloned().collect();
    changes.retain(|name, value| held.get(name) != Some(value));
    changes.extend(gone.into_iter().map(|name| (name, Value::Null)));
    changes
}

fn fields(record: &impl Serialize) -> Map<String, Value> {
    match json!(record) {
        Value::Object(fields) => fields,
        _ => Map::new(),
    }
}

/// The vehicle whose values this member may report. A gunner's program might see the same
/// vehicle, and only one member of a ship should speak for it: the pilot, or whoever has a
/// vehicle while the game does not say what they do in it.
fn own_vehicle(status: &Status) -> Option<&ControlledVehicle> {
    match status.crew_role {
        Some(CrewRole::Pilot) | None => status.vehicle.as_ref(),
        Some(CrewRole::Gunner | CrewRole::Crew) => None,
    }
}

/// The number with the digits it is shown with: 0.31 stays 0.31 and does not become
/// 0.3100000023841858.
fn decimal(value: f32) -> f64 {
    value.to_string().parse().unwrap_or(0.0)
}

/// The channel's name in capitals: 1 to 24 of `A-Z 0-9 _ . -` and space, or `None`.
fn channel(name: &str) -> Option<String> {
    let allowed = |b: u8| b.is_ascii_alphanumeric() || b" _.-".contains(&b);
    let fits = (1..=24).contains(&name.len()) && name.bytes().all(allowed);
    fits.then(|| name.to_ascii_uppercase())
}

/// Same key as claimKey in web/op.js. Only board-issued links can have a claim.
pub(crate) fn join_claim(nonce: &str) -> Option<String> {
    let suffix = nonce.strip_prefix("c-")?;
    (suffix.len() == 16 && suffix.bytes().all(|b| b.is_ascii_alphanumeric()))
        .then(|| URL_SAFE_NO_PAD.encode(&Sha256::digest(nonce.as_bytes())[..24]))
}

/// Whether a text can be a join nonce: 8 to 32 of `A-Z a-z 0-9 _ -`.
pub fn is_nonce(text: &str) -> bool {
    let allowed = |b: u8| b.is_ascii_alphanumeric() || b == b'_' || b == b'-';
    (8..=32).contains(&text.len()) && text.bytes().all(allowed)
}

/// The text without control characters and without spaces at its ends, cut to `max`; `None` when
/// nothing is left.
fn clean(text: &str, max: usize) -> Option<String> {
    let text = text.replace(char::is_control, "");
    known(Some(cut(text.trim(), max).trim_end()), max)
}

/// A contract's text cut to `max`, without the placeholders (`%ls`, `%1$s`, `%02d`) that the game
/// did not fill in, and without the unit that stands right after a number's (`%dkm`); `None` when
/// nothing is left.
fn filled(text: Option<&str>, max: usize) -> Option<String> {
    const SEPARATORS: [char; 8] = [':', ',', ';', '-', '\u{2013}', '\u{2014}', '/', '|'];
    let text = text?;
    let mut left = String::new();
    let mut rest = text;
    while let Some(at) = rest.find('%') {
        let (before, from) = rest.split_at(at);
        left.push_str(before);
        // In "50%safe" the percent sign stands for itself.
        let number = left.trim_end().ends_with(|c: char| c.is_ascii_digit());
        let after = after_placeholder(from)
            .filter(|after| !(number && after.starts_with(char::is_alphanumeric)))
            .map(|after| {
                let placeholder = &from[..from.len() - after.len()];
                if placeholder.ends_with(['d', 'i', 'u', 'f']) {
                    // The "km" of "%dkm" is the unit of the number that is not there. In a text
                    // without spaces, as in Chinese, what follows is the next word.
                    after.trim_start_matches(|c: char| c.is_ascii_alphabetic())
                } else {
                    after
                }
            });
        rest = after.unwrap_or_else(|| {
            // Two of them are one that stands for itself.
            let (sign, after) = from.split_at(if from.starts_with("%%") { 2 } else { 1 });
            left.push_str(sign);
            after
        });
    }
    left.push_str(rest);
    if left == text {
        return known(Some(text), max);
    }
    for empty in ["()", "[]", "(/)", "[/]"] {
        left = left.replace(empty, "");
    }
    let mut left = left.split_whitespace().collect::<Vec<_>>().join(" ");
    for mark in [".", ",", ":"] {
        left = left.replace(&format!(" {mark}"), mark);
    }
    let dangling = |c: char| c == ' ' || SEPARATORS.contains(&c);
    let mut tidy = left.trim_end_matches(dangling);
    if after_placeholder(text.trim_start()).is_some() {
        tidy = tidy.trim_start_matches(|c| c == '.' || dangling(c));
    }
    known(Some(tidy), max)
}

/// What follows the printf placeholder that the text starts with; `None` when it starts with none.
/// A space is no part of one, so "50% of" has none.
fn after_placeholder(text: &str) -> Option<&str> {
    let digits =
        |text: &'_ str| text.len() - text.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    let rest = text.strip_prefix('%')?;
    let rest = rest[digits(rest)..].strip_prefix('$').unwrap_or(rest);
    let rest = rest.trim_start_matches(['-', '+', '#']);
    let rest = &rest[digits(rest)..];
    let rest = rest
        .strip_prefix('.')
        .map_or(rest, |rest| &rest[digits(rest)..]);
    let rest = rest.trim_start_matches(['h', 'l', 'L', 'w', 'z', 'j', 't']);
    rest.strip_prefix(['s', 'S', 'd', 'i', 'u', 'f'])
}

/// The text cut to `max`; `None` when there is none.
pub(crate) fn known(text: Option<&str>, max: usize) -> Option<String> {
    let text = text.filter(|text| !text.is_empty())?;
    Some(cut(text, max))
}

/// The text cut on a character boundary to at most `max` UTF-16 units. That is the
/// strictest way the other side could count, so no rule can refuse the text for its length.
fn cut(text: &str, max: usize) -> String {
    let mut units = 0;
    let fits = |c: &char| {
        units += c.len_utf16();
        units <= max
    };
    text.chars().take_while(fits).collect()
}
