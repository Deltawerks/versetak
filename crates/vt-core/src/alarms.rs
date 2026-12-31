//! Keeps each warning light on for a while after the game turned it off, so that a flashing light
//! does not change the status with every flash.

use crate::model::{AlarmLevel, Alarms};

/// How long a light stays on after the game cleared it.
pub const ALARM_HOLD_MS: u64 = 3_000;

/// The controlled vehicle's lights as the game reports them and as they are shown.
#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct HeldAlarms {
    reported: Alarms,
    missile: Light,
    hit: Light,
    proximity: Light,
    power: Lamp,
    weapons: Lamp,
    thrusters: Lamp,
    shields: Lamp,
    cooling: Lamp,
    quantum_drive: Lamp,
    radar: Lamp,
}

impl HeldAlarms {
    /// Takes what the game reports now and returns what to show.
    pub(crate) fn report(&mut self, at_ms: u64, reported: Alarms) -> Alarms {
        self.reported = reported;
        self.show(at_ms)
    }

    /// What to show now, while the last report still holds.
    pub(crate) fn show(&mut self, at_ms: u64) -> Alarms {
        let reported = &self.reported;
        Alarms {
            missile: self.missile.show(at_ms, reported.missile),
            hit: self.hit.show(at_ms, reported.hit),
            proximity: self.proximity.show(at_ms, reported.proximity),
            power: self.power.show(at_ms, reported.power),
            weapons: self.weapons.show(at_ms, reported.weapons),
            thrusters: self.thrusters.show(at_ms, reported.thrusters),
            shields: self.shields.show(at_ms, reported.shields),
            cooling: self.cooling.show(at_ms, reported.cooling),
            quantum_drive: self.quantum_drive.show(at_ms, reported.quantum_drive),
            radar: self.radar.show(at_ms, reported.radar),
        }
    }
}

/// A light that goes out [`ALARM_HOLD_MS`] after it was cleared.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
enum Light {
    #[default]
    Off,
    On,
    /// Still shown, and cleared at this time.
    Cleared(u64),
}

impl Light {
    fn show(&mut self, at_ms: u64, lit: bool) -> bool {
        *self = match *self {
            _ if lit => Light::On,
            Light::Off => Light::Off,
            Light::On => Light::Cleared(at_ms),
            // The earlier of the two, in case the clock was set back.
            Light::Cleared(since) if at_ms.saturating_sub(since) < ALARM_HOLD_MS => {
                Light::Cleared(since.min(at_ms))
            }
            Light::Cleared(_) => Light::Off,
        };
        *self != Light::Off
    }
}

/// A subsystem's light. Each level is held on its own, so a light that alternates between the two
/// shows the worse one.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
struct Lamp {
    minor: Light,
    major: Light,
}

impl Lamp {
    fn show(&mut self, at_ms: u64, level: AlarmLevel) -> AlarmLevel {
        let minor = self.minor.show(at_ms, level >= AlarmLevel::Minor);
        let major = self.major.show(at_ms, level >= AlarmLevel::Major);
        match (minor, major) {
            (_, true) => AlarmLevel::Major,
            (true, false) => AlarmLevel::Minor,
            (false, false) => AlarmLevel::None,
        }
    }
}
