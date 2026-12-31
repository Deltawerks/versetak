//! What an op is made of: its shape, its units, and where a member belongs in it.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::record::known;

/// The names of the first squads of an op; the ones after them are numbered.
const SQUADS: [&str; 26] = [
    "ALPHA", "BRAVO", "CHARLIE", "DELTA", "ECHO", "FOXTROT", "GOLF", "HOTEL", "INDIA", "JULIETT",
    "KILO", "LIMA", "MIKE", "NOVEMBER", "OSCAR", "PAPA", "QUEBEC", "ROMEO", "SIERRA", "TANGO",
    "UNIFORM", "VICTOR", "WHISKEY", "XRAY", "YANKEE", "ZULU",
];
const PLATOONS: [&str; 6] = [
    "1ST PLATOON",
    "2ND PLATOON",
    "3RD PLATOON",
    "4TH PLATOON",
    "5TH PLATOON",
    "6TH PLATOON",
];
const NAME_LIMIT: usize = 40;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Shape {
    Squad,
    Platoon,
    Company,
}

/// What the hub knows about the op as a whole.
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct OpMeta {
    pub shape: Shape,
    #[serde(default)]
    pub name: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UnitKind {
    Platoon,
    Squad,
}

/// A platoon or a squad. Its id is kept beside it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Unit {
    pub kind: UnitKind,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// The platoon's id; only on squads of platoon and company ops.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    /// The place among the units of the same parent.
    pub order: u8,
}

/// A new op: its shape, its name and its units by id.
#[derive(Clone, Debug, PartialEq)]
pub struct OpPlan {
    pub shape: Shape,
    pub name: Option<String>,
    pub units: BTreeMap<String, Unit>,
}

impl OpPlan {
    /// An op with the default unit names. `platoons` (2 to 6, default 2) is for a company only,
    /// and `squads` (per platoon, 2 to 8, default 3) for a platoon or a company. The error is a
    /// sentence for the person who asked.
    pub fn new(
        shape: Shape,
        platoons: Option<u8>,
        squads: Option<u8>,
        name: Option<&str>,
    ) -> Result<OpPlan, String> {
        if platoons.is_some() && shape != Shape::Company {
            return Err("Only a company has a number of platoons.".to_owned());
        }
        if squads.is_some() && shape == Shape::Squad {
            return Err("A squad op has one squad.".to_owned());
        }
        for (what, count, most) in [
            ("platoons", platoons, 6),
            ("squads in a platoon", squads, 8),
        ] {
            if count.is_some_and(|n| !(2..=most).contains(&n)) {
                return Err(format!("The number of {what} is 2 to {most}."));
            }
        }
        let mut units = BTreeMap::new();
        let mut squads_made = 0;
        let mut add = |order, parent| {
            let name = SQUADS.get(squads_made).map(|name| (*name).to_owned());
            squads_made += 1;
            let squad = Unit {
                kind: UnitKind::Squad,
                name: name.unwrap_or_else(|| format!("SQUAD {squads_made}")),
                title: None,
                parent,
                order,
            };
            units.insert(format!("s{squads_made}"), squad);
        };
        let platoons = match shape {
            Shape::Squad => 0,
            Shape::Platoon => 1,
            Shape::Company => platoons.unwrap_or(2),
        };
        if shape == Shape::Squad {
            add(0, None);
        }
        for platoon in 1..=platoons {
            for order in 0..squads.unwrap_or(3) {
                add(order, Some(format!("p{platoon}")));
            }
        }
        for (order, name) in (0..platoons).zip(PLATOONS) {
            let platoon = Unit {
                kind: UnitKind::Platoon,
                name: name.to_owned(),
                title: None,
                parent: None,
                order,
            };
            units.insert(format!("p{}", order + 1), platoon);
        }
        let name = name.map(|name| name.trim().to_uppercase());
        Ok(OpPlan {
            shape,
            name: known(name.as_deref(), NAME_LIMIT),
            units,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Member,
    Medic,
    Marine,
    Heavy,
    Sniper,
    Pilot,
    Copilot,
    Gunner,
    Engineer,
    Miner,
    Salvager,
}

/// What a member leads, whatever their role: the squad they are in, its platoon, or the op.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Lead {
    Squad,
    Platoon,
    Company,
}

/// Where a member belongs and what they do there.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Assign {
    /// A squad's id.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<Role>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lead: Option<Lead>,
}

impl Assign {
    /// Whether it says nothing, which the hub does not take.
    pub fn is_empty(&self) -> bool {
        *self == Assign::default()
    }
}
