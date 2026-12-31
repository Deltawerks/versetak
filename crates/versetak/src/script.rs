//! What simulated members do: a two-minute script, played in a loop. Every squad fights, loses
//! and revives somebody, boards its ship, travels and unloads, each at its own time. A squad with a
//! seventh member has a miner, who comes back in time for the ride.
//!
//! Pure: the time is passed in, and the same second always gives the same status.

use vt_core::{
    AlarmLevel, Alarms, Contract, ControlledVehicle, Countermeasures, CrewRole, Injury, Locomotion,
    MasterMode, OperatorMode, OutOfGame, PlayerState, QuantumState, Severity, Status, VehicleKind,
};

/// How long the script is.
pub const LOOP_SECONDS: u64 = 120;

/// When everybody shoots.
const FIGHT: std::ops::Range<u64> = 10..60;
/// When the heavy is down.
const HEAVY_DOWN: std::ops::Range<u64> = 22..46;
/// When the grunt is down, and then dead until the respawn.
const GRUNT_DOWN: std::ops::Range<u64> = 40..58;
const GRUNT_DEAD: std::ops::Range<u64> = 58..76;
/// The ride: the first one boards, the drive spools, the ship travels, the drive cools down, the
/// first one gets off.
const BOARDING: u64 = 60;
const SPOOLING: u64 = 68;
const DEPARTURE: u64 = 76;
const ARRIVAL: u64 = 100;
const COOLED: u64 = 106;
const UNLOADING: u64 = 108;
/// Until when the squad is still inside its base, an armistice zone.
const LEAVING_BASE: u64 = 8;
/// When the scout is back in the game's menu, and then in its loading screen.
const IN_MENU: std::ops::Range<u64> = 2..5;
const LOADING: std::ops::Range<u64> = 5..9;
/// When the miner sits in a ship of their own, when that flies, and when it works.
const OWN_SHIP: std::ops::Range<u64> = 0..56;
const OWN_FLIGHT: std::ops::Range<u64> = 8..50;
const WORKING: std::ops::Range<u64> = 12..44;
const MINING_SHIP: &str = "MISC Prospector";
/// How long after the start of a loop the squad's contract times out.
const DEADLINE_MS: u64 = 15 * 60 * 1000;

const SHARD: &str = "sim_shard_1";
const OTHER_SHARD: &str = "sim_shard_2";

/// The parts there are in a squad.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Part {
    /// Is hurt but stays up, and gets thirsty.
    Leader,
    /// Sits in the turret during the ride, and gets cold.
    Gunner,
    /// Walks through radiation, goes down and is revived.
    Heavy,
    /// Flies the ship.
    Pilot,
    /// Goes down, dies, and respawns far from the others.
    Grunt,
    /// Leaves for a walk outside and runs out of oxygen.
    Scout,
    /// Rides along.
    Passenger,
    /// Works in a ship of their own, is shot at there, and then rides along.
    Miner,
}

impl Part {
    /// The part of the member with this number in a squad, from 0. The first ones carry the
    /// story, so that a small squad has it too.
    pub fn of(member: usize) -> Part {
        const PARTS: [Part; 7] = [
            Part::Leader,
            Part::Gunner,
            Part::Heavy,
            Part::Pilot,
            Part::Grunt,
            Part::Scout,
            Part::Miner,
        ];
        PARTS.get(member).copied().unwrap_or(Part::Passenger)
    }
}

/// How this member's squad spends the loop.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Plan {
    /// On foot together, and then in the ship together.
    Ride,
    /// Half of them stay in the ship above the others for the whole loop.
    Split,
}

/// One simulated member.
#[derive(Clone, Debug)]
pub struct Actor {
    pub handle: String,
    pub part: Part,
    pub plan: Plan,
    /// Which mission, places and ship the squad has; any number.
    pub theme: usize,
    /// The handle in the name of the ship's channel.
    pub ship_owner: String,
    /// Seconds into the script at the start.
    pub offset: u64,
    /// Tracks a contract that the rest of the squad does not.
    pub own_contract: bool,
    pub other_shard: bool,
    /// Has the program running and the game not.
    pub not_in_game: bool,
}

struct Theme {
    ship: &'static str,
    title: &'static str,
    giver: &'static str,
    objectives: [&'static str; 5],
    home: [&'static str; 3],
    destination: [&'static str; 3],
}

const THEMES: [Theme; 4] = [
    Theme {
        ship: "Anvil Valkyrie",
        title: "Retake the listening post",
        giver: "Simulated Security",
        objectives: [
            "Reach the listening post",
            "Clear the upper level",
            "Clear the lower level",
            "Return to the ship",
            "Report at Lorville",
        ],
        home: ["Stanton", "microTech", "Calliope"],
        destination: ["Stanton", "Hurston", "Lorville"],
    },
    Theme {
        ship: "Drake Cutlass Black",
        title: "Recover the stolen cargo",
        giver: "Simulated Freight",
        objectives: [
            "Find the wreck",
            "Secure the wreck",
            "Load the cargo",
            "Leave the area",
            "Deliver the cargo to Area18",
        ],
        home: ["Stanton", "Crusader", "Daymar"],
        destination: ["Stanton", "ArcCorp", "Area18"],
    },
    Theme {
        ship: "RSI Constellation Andromeda",
        title: "Hold the relay station",
        giver: "Simulated Communications",
        objectives: [
            "Reach the relay station",
            "Restore the power",
            "Hold until the upload is done",
            "Leave the station",
            "Report at Orison",
        ],
        home: ["Stanton", "Hurston", "Aberdeen"],
        destination: ["Stanton", "Crusader", "Orison"],
    },
    Theme {
        ship: "Anvil Carrack",
        title: "Survey the crash site",
        giver: "Simulated Survey",
        objectives: [
            "Reach the crash site",
            "Drive off the scavengers",
            "Recover the flight recorder",
            "Board the ship",
            "Bring the recorder to New Babbage",
        ],
        home: ["Stanton", "ArcCorp", "Lyria"],
        destination: ["Stanton", "microTech", "New Babbage"],
    },
];

/// The value in force at `t`: that of the last row at or before it. The first row is at 0.
fn at<T: Copy>(rows: &[(u64, T)], t: u64) -> T {
    let row = rows.iter().rev().find(|(from, _)| *from <= t);
    row.unwrap_or(&rows[0]).1
}

fn path(names: [&str; 3]) -> Vec<String> {
    names.map(str::to_owned).to_vec()
}

impl Actor {
    /// The status this many seconds after the start, which was at `start_ms` (Unix milliseconds).
    pub fn status(&self, start_ms: u64, seconds: u64) -> Status {
        if self.not_in_game {
            return Status {
                handle: Some(self.handle.clone()),
                ..Status::default()
            };
        }
        let played = seconds.saturating_add(self.offset);
        let t = played % LOOP_SECONDS;
        // The loop began `t` seconds before now.
        let loop_ms = start_ms
            .saturating_add(seconds.saturating_mul(1000))
            .saturating_sub(t * 1000);
        let out_of_game = match t {
            _ if self.part != Part::Scout => None,
            _ if IN_MENU.contains(&t) => Some(OutOfGame::Menu),
            _ if LOADING.contains(&t) => Some(OutOfGame::Loading),
            _ => None,
        };
        if out_of_game.is_some() {
            return Status {
                handle: Some(self.handle.clone()),
                out_of_game,
                ..Status::default()
            };
        }
        let theme = &THEMES[self.theme % THEMES.len()];
        let state = self.state(t);
        let (server_fps, ping_ms) = self.server(t).unzip();
        let mut status = Status {
            handle: Some(self.handle.clone()),
            health_pct: Some(self.health(t)),
            oxygen_pct: Some(self.oxygen(t)),
            heart_rate_bpm: Some(self.heart_rate(t, &state)),
            state,
            locomotion: Locomotion::OnFoot,
            place: self.place(theme, t),
            shard: Some(if self.other_shard { OTHER_SHARD } else { SHARD }.to_owned()),
            in_game: true,
            contract: Some(self.contract(theme, t, loop_ms)),
            body_temp_c: Some(self.temperature(t)),
            radiation_rate: self.radiation(t),
            food_pct: Some(70),
            water_pct: Some(self.water(t)),
            armistice: self.armistice(t),
            injuries: self.injuries(t, loop_ms),
            server_fps,
            ping_ms,
            ..Status::default()
        };
        if self.part == Part::Scout && (24..48).contains(&t) {
            status.locomotion = Locomotion::Eva;
        }
        if self.part == Part::Scout && t >= UNLOADING + 4 {
            status.intoxication = Some(1);
        }
        let aboard = self.aboard(t);
        self.surround(&mut status, t, aboard.is_some());
        if self.in_own_ship(t) {
            status.ship_channel = Some(format!("{MINING_SHIP} : {}", self.handle));
            status.locomotion = Locomotion::Seated;
            status.seated_vehicle = Some(VehicleKind::Spaceship);
            status.crew_role = Some(CrewRole::Pilot);
            status.seat = Some("Pilot Seat".to_owned());
            status.operator = Some(self.work(t));
            status.vehicle = Some(mining_ship(t));
        } else if let Some(seated) = aboard {
            status.ship_channel = Some(format!("{} : {}", theme.ship, self.ship_owner));
            if seated {
                status.locomotion = Locomotion::Seated;
                status.seated_vehicle = Some(VehicleKind::Spaceship);
                status.crew_role = Some(match self.part {
                    Part::Pilot => CrewRole::Pilot,
                    Part::Gunner => CrewRole::Gunner,
                    _ => CrewRole::Crew,
                });
                status.seat = Some(self.seat().to_owned());
                status.operator = self.operator(t);
                status.vehicle =
                    (self.part == Part::Pilot).then(|| self.vehicle(theme, t, loop_ms));
            }
        }
        status
    }

    /// Whether the member is in the ship they mine with. Half a squad has no time for that.
    fn in_own_ship(&self, t: u64) -> bool {
        self.part == Part::Miner && self.plan == Plan::Ride && OWN_SHIP.contains(&t)
    }

    /// What the miner's controls are set to. The squads work in different trades.
    fn work(&self, t: u64) -> OperatorMode {
        const TRADES: [OperatorMode; 3] = [
            OperatorMode::Mining,
            OperatorMode::Salvage,
            OperatorMode::Refuel,
        ];
        if WORKING.contains(&t) {
            TRADES[self.theme % TRADES.len()].clone()
        } else {
            OperatorMode::Flight
        }
    }

    /// The seat in the squad's ship.
    fn seat(&self) -> &'static str {
        match self.part {
            Part::Pilot => "Pilot Seat",
            Part::Gunner => "Turret Seat",
            Part::Leader => "Copilot Seat",
            _ => "Passenger Seat",
        }
    }

    fn operator(&self, t: u64) -> Option<OperatorMode> {
        Some(match (self.part, self.plan) {
            (Part::Pilot, Plan::Ride) if (SPOOLING..ARRIVAL).contains(&t) => {
                OperatorMode::QuantumNavigation
            }
            (Part::Pilot, Plan::Split) if (12..24).contains(&t) => OperatorMode::Combat,
            (Part::Pilot, Plan::Split) if (24..50).contains(&t) => OperatorMode::Missile,
            (Part::Pilot, _) => OperatorMode::Flight,
            (Part::Gunner, _) => OperatorMode::Turret,
            (Part::Leader, _) => OperatorMode::Scan,
            _ => return None,
        })
    }

    /// The air, the temperature, the pressure and the gravity around the member.
    fn surround(&self, status: &mut Status, t: u64, aboard: bool) {
        let (outside, pressure, gravity) = if aboard || self.in_own_ship(t) {
            (21, 1.0, 1.0)
        } else if status.locomotion == Locomotion::Eva {
            (at(&[(0, -118), (30, -134), (38, -151)], t), 0.0, 0.0)
        } else if self.part == Part::Gunner && (20..52).contains(&t) {
            let outside = at(&[(0, -12), (26, -34), (34, -48), (46, -20)], t);
            (outside, 0.8, 0.2)
        } else if self.plan == Plan::Ride && t >= ARRIVAL {
            (24, 1.1, 1.0)
        } else {
            (at(&[(0, 19), (16, 18), (40, 20)], t), 1.0, 0.2)
        };
        status.outside_temp_c = Some(outside);
        status.no_air = pressure == 0.0;
        status.pressure_atm = Some(pressure);
        status.gravity_g = Some(gravity);
    }

    fn armistice(&self, t: u64) -> bool {
        let at_base = t < LEAVING_BASE && !(self.plan == Plan::Split && self.aboard(t).is_some());
        let arrived = self.plan == Plan::Ride && t >= COOLED;
        let respawned = self.part == Part::Grunt && t >= GRUNT_DEAD.end;
        at_base || arrived || respawned
    }

    /// The newest first. The grunt loses them with the old body.
    fn injuries(&self, t: u64, loop_ms: u64) -> Vec<Injury> {
        let told: &[(u64, &str, Severity, u8)] = match self.part {
            Part::Heavy => &[
                (HEAVY_DOWN.start, "Torso", Severity::Severe, 1),
                (19, "Left leg", Severity::Moderate, 2),
            ],
            Part::Grunt if t < GRUNT_DEAD.end => &[
                (37, "Right arm", Severity::Severe, 1),
                (28, "Head", Severity::Minor, 3),
            ],
            _ => &[],
        };
        let so_far = told.iter().filter(|(at, ..)| *at <= t);
        so_far
            .map(|(at, part, severity, tier)| Injury {
                part: (*part).to_owned(),
                severity: severity.clone(),
                tier: *tier,
                at_ms: loop_ms + at * 1000,
            })
            .collect()
    }

    /// The server's rate and the ping, for those who have the game tell them.
    fn server(&self, t: u64) -> Option<(u16, u16)> {
        if !matches!(self.part, Part::Leader | Part::Pilot | Part::Miner) {
            return None;
        }
        if self.other_shard {
            return Some((at(&[(0, 30), (45, 29)], t), 90));
        }
        // The server suffers in the fight.
        let rate = at(
            &[(0, 30), (14, 24), (26, 12), (38, 5), (50, 17), (64, 28)],
            t,
        );
        Some((rate, at(&[(0, 40), (22, 60), (38, 110), (54, 50)], t)))
    }

    fn state(&self, t: u64) -> PlayerState {
        match self.part {
            Part::Heavy if HEAVY_DOWN.contains(&t) => PlayerState::Down,
            Part::Grunt if GRUNT_DOWN.contains(&t) => PlayerState::Down,
            Part::Grunt if GRUNT_DEAD.contains(&t) => PlayerState::Dead,
            _ => PlayerState::Up,
        }
    }

    fn health(&self, t: u64) -> u8 {
        match self.part {
            Part::Leader => at(
                &[
                    (0, 100),
                    (14, 82),
                    (20, 64),
                    (28, 47),
                    (34, 35),
                    (42, 58),
                    (50, 80),
                    (56, 100),
                ],
                t,
            ),
            Part::Gunner => at(&[(0, 100), (18, 90), (30, 74), (44, 88), (56, 100)], t),
            Part::Heavy => at(
                &[
                    (0, 100),
                    (12, 71),
                    (16, 43),
                    (19, 18),
                    (22, 0),
                    (46, 25),
                    (50, 55),
                    (56, 90),
                    (62, 100),
                ],
                t,
            ),
            Part::Pilot => at(&[(0, 100), (24, 93), (36, 78), (52, 100)], t),
            Part::Grunt => at(
                &[
                    (0, 100),
                    (20, 80),
                    (28, 52),
                    (34, 28),
                    (37, 11),
                    (40, 0),
                    (76, 100),
                ],
                t,
            ),
            Part::Scout => at(&[(0, 100), (26, 66), (32, 38), (48, 70), (58, 100)], t),
            Part::Passenger => at(&[(0, 100), (15, 88), (25, 61), (38, 84), (54, 100)], t),
            Part::Miner => at(&[(0, 100), (28, 94), (50, 100)], t),
        }
    }

    fn oxygen(&self, t: u64) -> u8 {
        if self.part != Part::Scout {
            return 100;
        }
        at(
            &[
                (0, 100),
                (24, 80),
                (28, 55),
                (32, 28),
                (38, 16),
                (43, 9),
                (48, 60),
                (54, 100),
            ],
            t,
        )
    }

    /// A level for each part of the script, and a new value every second on top of it, as in the
    /// game.
    fn heart_rate(&self, t: u64, state: &PlayerState) -> u16 {
        let level = match state {
            PlayerState::Dead => return 0,
            PlayerState::Down => 150,
            _ if FIGHT.contains(&t) => at(&[(0, 122), (18, 134), (26, 148), (44, 130)], t),
            _ if (BOARDING..SPOOLING).contains(&t) => 96,
            _ => 60,
        };
        level + self.part as u16 % 4 + [0, 2, 5, 3][(t % 4) as usize]
    }

    fn place(&self, theme: &Theme, t: u64) -> Vec<String> {
        if self.part == Part::Grunt && t >= GRUNT_DEAD.end {
            return path(["Stanton", "Orbit", "Everus Harbor"]);
        }
        match (self.plan, t) {
            (Plan::Split, _) | (Plan::Ride, 0..DEPARTURE) => path(theme.home),
            (Plan::Ride, DEPARTURE..ARRIVAL) => vec!["Stanton".to_owned()],
            (Plan::Ride, _) => path(theme.destination),
        }
    }

    fn contract(&self, theme: &Theme, t: u64, loop_ms: u64) -> Contract {
        if self.own_contract {
            return Contract {
                id: Some("sim-contract-own".to_owned()),
                title: "Deliver medical supplies".to_owned(),
                giver: Some("Simulated Relief".to_owned()),
                objective: Some("Pick up the supplies".to_owned()),
                objectives_done: 0,
                objectives_total: 2,
                ends_at_ms: None,
            };
        }
        let done = at(
            &[(0, 0u8), (14, 1), (34, 2), (58, 3), (ARRIVAL, 4), (116, 5)],
            t,
        );
        let current = usize::from(done).min(theme.objectives.len() - 1);
        Contract {
            id: Some(format!("sim-contract-{}", self.theme % THEMES.len())),
            title: theme.title.to_owned(),
            giver: Some(theme.giver.to_owned()),
            objective: Some(theme.objectives[current].to_owned()),
            objectives_done: done,
            objectives_total: 5,
            ends_at_ms: Some(loop_ms + DEADLINE_MS),
        }
    }

    fn temperature(&self, t: u64) -> f32 {
        match self.part {
            Part::Gunner => at(
                &[(0, 36.5), (20, 35.5), (26, 34.5), (34, 33.0), (52, 36.5)],
                t,
            ),
            _ => at(&[(0, 36.5), (20, 37.0), (60, 36.5)], t),
        }
    }

    fn radiation(&self, t: u64) -> Option<f32> {
        if self.part != Part::Heavy {
            return None;
        }
        at(
            &[
                (0, None),
                (8, Some(0.35)),
                (14, Some(1.4)),
                (20, Some(3.2)),
                (46, Some(0.6)),
                (52, None),
            ],
            t,
        )
    }

    fn water(&self, t: u64) -> u8 {
        match self.part {
            Part::Leader => at(
                &[
                    (0, 25),
                    (20, 20),
                    (40, 15),
                    (64, 10),
                    (ARRIVAL, 5),
                    (112, 90),
                ],
                t,
            ),
            _ => 80,
        }
    }

    /// Whether the member is in the ship's channel, and if so, whether they sit.
    fn aboard(&self, t: u64) -> Option<bool> {
        if self.plan == Plan::Split {
            let flying = matches!(
                self.part,
                Part::Gunner | Part::Pilot | Part::Passenger | Part::Miner
            );
            return flying.then_some(true);
        }
        let (on, off) = match self.part {
            Part::Pilot => (BOARDING, UNLOADING + 6),
            Part::Gunner => (BOARDING + 1, UNLOADING + 4),
            Part::Leader => (BOARDING + 4, UNLOADING),
            Part::Heavy => (BOARDING + 6, UNLOADING + 1),
            Part::Scout => (BOARDING + 3, UNLOADING + 3),
            Part::Passenger | Part::Miner => (BOARDING + 2, UNLOADING + 2),
            // Respawns far away and misses the ride.
            Part::Grunt => return None,
        };
        // It takes a moment to find a seat, and to get up again.
        (on..off)
            .contains(&t)
            .then_some((on + 2..off - 1).contains(&t))
    }

    fn vehicle(&self, theme: &Theme, t: u64, loop_ms: u64) -> ControlledVehicle {
        let ride = self.plan == Plan::Ride;
        let quantum = match t {
            SPOOLING..DEPARTURE if ride => QuantumState::Aligning,
            DEPARTURE..ARRIVAL if ride => QuantumState::Traveling,
            ARRIVAL..COOLED if ride => QuantumState::Cooldown,
            _ => QuantumState::Idle,
        };
        let destined = matches!(quantum, QuantumState::Aligning | QuantumState::Traveling);
        let traveling = quantum == QuantumState::Traveling;
        let (hull, shields) = if ride {
            (
                at(&[(0, 100), (65, 96), (69, 91)], t),
                at(
                    &[(0, 100), (63, 70), (67, 35), (72, 50), (80, 75), (88, 100)],
                    t,
                ),
            )
        } else {
            (
                at(&[(0, 100), (16, 94), (28, 87), (36, 78), (90, 100)], t),
                at(
                    &[
                        (0, 100),
                        (12, 60),
                        (20, 25),
                        (30, 0),
                        (50, 40),
                        (64, 80),
                        (76, 100),
                    ],
                    t,
                ),
            )
        };
        let alarms = if ride {
            Alarms {
                shields: at(
                    &[(0, NONE), (63, MINOR), (67, MAJOR), (72, MINOR), (80, NONE)],
                    t,
                ),
                missile: (69..74).contains(&t),
                hit: (65..73).contains(&t),
                ..Alarms::default()
            }
        } else {
            Alarms {
                shields: at(
                    &[(0, NONE), (12, MINOR), (20, MAJOR), (50, MINOR), (64, NONE)],
                    t,
                ),
                missile: (24..30).contains(&t) || (40..44).contains(&t),
                hit: (14..38).contains(&t),
                weapons: at(&[(0, NONE), (28, MINOR), (36, MAJOR), (70, NONE)], t),
                power: at(&[(0, NONE), (32, MINOR), (48, NONE)], t),
                ..Alarms::default()
            }
        };
        let (decoys, noise) = if ride {
            at(&[(0, (24, 8)), (69, (20, 8)), (72, (16, 6))], t)
        } else {
            at(
                &[(0, (24, 8)), (24, (18, 7)), (40, (10, 4)), (90, (24, 8))],
                t,
            )
        };
        ControlledVehicle {
            name: theme.ship.to_owned(),
            hull_pct: Some(hull),
            shields_pct: Some(shields),
            hydrogen_pct: Some(at(&[(0, 80), (30, 75), (70, 70)], t)),
            quantum_fuel_pct: Some(if ride && t >= 88 { 55 } else { 70 }),
            quantum,
            quantum_destination: destined.then(|| theme.destination[2].to_owned()),
            quantum_eta_ms: traveling.then_some(loop_ms + ARRIVAL * 1000),
            landed: ride && !(SPOOLING - 2..COOLED).contains(&t),
            drop: None,
            master_mode: Some(match t {
                _ if ride && t >= SPOOLING => MasterMode::Nav,
                70..100 if !ride => MasterMode::Stealth,
                _ => MasterMode::Scm,
            }),
            shield_faces: four_faces(shields),
            countermeasures: Some(Countermeasures { decoys, noise }),
            alarms,
        }
    }
}

const NONE: AlarmLevel = AlarmLevel::None;
const MINOR: AlarmLevel = AlarmLevel::Minor;
const MAJOR: AlarmLevel = AlarmLevel::Major;

/// The faces of a shield that is hit mostly from the left.
fn four_faces(shields: u8) -> Vec<u8> {
    let gone = 100 - shields;
    let left = shields.saturating_sub(gone / 4);
    vec![shields, 100 - gone / 2, left, shields]
}

/// The miner's own ship.
fn mining_ship(t: u64) -> ControlledVehicle {
    let shields = at(&[(0, 100), (18, 60), (22, 30), (34, 70), (46, 100)], t);
    let (decoys, noise) = at(&[(0, (12, 4)), (25, (8, 4)), (29, (6, 3))], t);
    ControlledVehicle {
        name: MINING_SHIP.to_owned(),
        hull_pct: Some(at(&[(0, 100), (28, 96)], t)),
        shields_pct: Some(shields),
        hydrogen_pct: Some(at(&[(0, 90), (30, 85)], t)),
        quantum_fuel_pct: Some(60),
        quantum: QuantumState::Idle,
        landed: !OWN_FLIGHT.contains(&t),
        drop: None,
        master_mode: Some(if (18..46).contains(&t) {
            MasterMode::Scm
        } else {
            MasterMode::Nav
        }),
        shield_faces: vec![shields, 100 - (100 - shields) / 2],
        countermeasures: Some(Countermeasures { decoys, noise }),
        alarms: Alarms {
            shields: at(
                &[(0, NONE), (18, MINOR), (22, MAJOR), (34, MINOR), (40, NONE)],
                t,
            ),
            missile: (25..31).contains(&t),
            hit: (18..32).contains(&t),
            proximity: (12..15).contains(&t),
            cooling: at(&[(0, NONE), (36, MINOR), (44, NONE)], t),
            ..Alarms::default()
        },
        ..ControlledVehicle::default()
    }
}
