//! The developer's commands: creating and ending ops, and filling them with simulated members.
// Release builds know no hub but the real one.
#![cfg(debug_assertions)]

mod support;

use std::collections::BTreeSet;

use serde_json::{Value, json};
use support::{CODE, Hub, OP, Op, Pc, eventually, no_game, rules};
use versetak::script::{Actor, LOOP_SECONDS};
use versetak::sim::cast;
use vt_core::{AlarmLevel, CrewRole, Locomotion, OperatorMode, PlayerState, QuantumState, Status};
use vt_hub::{About, Assign, Lead, OpPlan, RosterRecord, Shape, Unit, UnitKind, VitalsRecord};

const START: u64 = 1_766_000_000_000;

/// The units of a new op in board order.
fn units(shape: Shape, platoons: Option<u8>, squads: Option<u8>) -> Vec<(String, Unit)> {
    let plan = OpPlan::new(shape, platoons, squads, None).expect("a plan");
    let number = |id: &str| id[1..].parse::<u8>().expect("a number");
    let mut units: Vec<_> = plan.units.into_iter().collect();
    units.sort_by_key(|(id, unit)| (unit.kind == UnitKind::Squad, number(id)));
    units
}

fn company(platoons: u8, squads: u8, members: usize) -> Vec<(Actor, Assign)> {
    let units = units(Shape::Company, Some(platoons), Some(squads));
    cast(&units, members)
}

fn records(status: &Status, now: u64) -> (Value, Value) {
    let roster = RosterRecord::from_status(status, START, now, "0.2.1", &About::default());
    let vitals = VitalsRecord::from_status(status);
    let json = |record: Result<Value, serde_json::Error>| record.expect("json");
    (
        json(serde_json::to_value(roster)),
        json(serde_json::to_value(vitals)),
    )
}

/// Checks the script's own values: the records cut texts and limit numbers, so they would hide a
/// value that the script should not have.
fn check_status(status: &Status, now: u64) -> Result<(), String> {
    let text = |what: &str, text: Option<&String>, most: usize| {
        let length = text.map_or(1, |text| text.encode_utf16().count());
        let fits = (1..=most).contains(&length);
        fits.then_some(()).ok_or(format!("{what} is {text:?}"))
    };
    let number = |what: &str, value: Option<f64>, least: f64, most: f64| {
        let fits = value.is_none_or(|value| (least..=most).contains(&value));
        fits.then_some(()).ok_or(format!("{what} is {value:?}"))
    };
    let percent = |what: &str, value: Option<u8>| number(what, value.map(f64::from), 0.0, 100.0);

    text("handle", status.handle.as_ref(), 40)?;
    text("ship", status.ship_channel.as_ref(), 120)?;
    text("shard", status.shard.as_ref(), 80)?;
    if status.place.len() > 8 {
        return Err(format!("{} places", status.place.len()));
    }
    for place in &status.place {
        text("place", Some(place), 80)?;
    }
    percent("health", status.health_pct)?;
    percent("oxygen", status.oxygen_pct)?;
    percent("food", status.food_pct)?;
    percent("water", status.water_pct)?;
    number(
        "heart rate",
        status.heart_rate_bpm.map(f64::from),
        0.0,
        300.0,
    )?;
    number("temperature", status.body_temp_c.map(f64::from), 0.0, 100.0)?;
    number("radiation", status.radiation_rate.map(f64::from), 0.01, 1e6)?;
    number("intoxication", status.intoxication.map(f64::from), 1.0, 3.0)?;
    text("seat", status.seat.as_ref(), 32)?;
    if status.injuries.len() > 4 {
        return Err(format!("{} injuries", status.injuries.len()));
    }
    for injury in &status.injuries {
        text("body part", Some(&injury.part), 24)?;
        number("tier", Some(f64::from(injury.tier)), 1.0, 3.0)?;
    }
    let times: Vec<u64> = status.injuries.iter().map(|i| i.at_ms).collect();
    if !times.is_sorted_by(|newer, older| newer >= older) || times.iter().any(|at| *at > now) {
        return Err(format!("injuries at {times:?}"));
    }
    let outside = status.outside_temp_c.map(f64::from);
    number("outside temperature", outside, -300.0, 2000.0)?;
    number("pressure", status.pressure_atm.map(f64::from), 0.0, 100.0)?;
    number("gravity", status.gravity_g.map(f64::from), 0.0, 20.0)?;
    number("server rate", status.server_fps.map(f64::from), 0.0, 500.0)?;
    number("ping", status.ping_ms.map(f64::from), 0.0, 5000.0)?;
    if let Some(contract) = &status.contract {
        text("contract id", contract.id.as_ref(), 80)?;
        text("title", Some(&contract.title), 100)?;
        text("giver", contract.giver.as_ref(), 80)?;
        text("objective", contract.objective.as_ref(), 160)?;
        let (done, total) = (contract.objectives_done, contract.objectives_total);
        if done > total || total > 99 {
            return Err(format!("{done} of {total} objectives"));
        }
    }
    if let Some(vehicle) = &status.vehicle {
        text("vehicle", Some(&vehicle.name), 80)?;
        text("destination", vehicle.quantum_destination.as_ref(), 80)?;
        percent("hull", vehicle.hull_pct)?;
        percent("shields", vehicle.shields_pct)?;
        percent("hydrogen", vehicle.hydrogen_pct)?;
        percent("quantum fuel", vehicle.quantum_fuel_pct)?;
        for face in &vehicle.shield_faces {
            percent("shield face", Some(*face))?;
        }
        for left in vehicle
            .countermeasures
            .iter()
            .flat_map(|c| [c.decoys, c.noise])
        {
            number("countermeasures", Some(f64::from(left)), 0.0, 999.0)?;
        }
        let ahead = |eta: u64| eta > now && eta - now <= 24 * 60 * 60 * 1000;
        if !vehicle.quantum_eta_ms.is_none_or(ahead) {
            return Err(format!("arrival at {:?}", vehicle.quantum_eta_ms));
        }
    }
    Ok(())
}

#[test]
fn the_script_stays_within_every_limit_of_the_wire() {
    for (actor, _) in company(4, 4, 9) {
        for second in 0..2 * LOOP_SECONDS {
            let now = START + second * 1000;
            let status = actor.status(START, second);
            check_status(&status, now).unwrap_or_else(|e| panic!("{second}: {e}"));
            let (roster, vitals) = records(&status, now);
            rules::roster(&roster).unwrap_or_else(|e| panic!("{second}: {e}"));
            rules::vitals(&vitals).unwrap_or_else(|e| panic!("{second}: {e}"));
            assert!(
                roster["handle"]
                    .as_str()
                    .is_some_and(|h| h.starts_with("SIM "))
            );
        }
    }
}

#[test]
fn in_a_company_somebody_is_always_down() {
    for (platoons, squads) in [(2, 2), (2, 3), (3, 3), (4, 4), (6, 8)] {
        let company = company(platoons, squads, 8);
        for second in 0..LOOP_SECONDS {
            let down = |(actor, _): &(Actor, Assign)| {
                actor.status(START, second).state == PlayerState::Down
            };
            assert!(company.iter().any(down), "{platoons}x{squads} at {second}");
        }
    }
}

/// Everything one squad does in a loop, as the records say it.
#[test]
fn a_single_squad_shows_everything_the_board_can_show() {
    let squad = cast(&units(Shape::Squad, None, None), 8);
    let mut levels = BTreeSet::new();
    let mut drives = BTreeSet::new();
    let mut contracts = BTreeSet::new();
    let mut objectives = BTreeSet::new();
    let mut shards = BTreeSet::new();
    let mut crews = BTreeSet::new();
    let (mut oxygen, mut cold, mut radiation, mut thirst, mut shields, mut hull) =
        (false, false, false, false, false, false);
    let (mut fastest, mut slowest) = (0, 300);
    let text = |value: &Value| value.as_str().map(str::to_owned);
    for second in 0..LOOP_SECONDS {
        for (actor, _) in &squad {
            let now = START + second * 1000;
            let (roster, vitals) = records(&actor.status(START, second), now);
            levels.extend(text(&roster["lvl"]));
            crews.extend(text(&roster["crew"]));
            shards.extend(text(&roster["shard"]));
            contracts.extend(text(&roster["ct"]["t"]));
            objectives.extend(roster["ct"]["n"].as_u64());
            drives.extend(text(&roster["qt"]["state"]));
            let below = |key: &str, limit: f64| vitals[key].as_f64().is_some_and(|v| v <= limit);
            oxygen |= below("o2", 10.0);
            cold |= below("bt", 34.5);
            thirst |= below("water", 15.0);
            shields |= below("sh", 35.0);
            hull |= below("hull", 95.0);
            radiation |= vitals["rad"].as_f64().is_some_and(|rate| rate >= 0.3);
            if let Some(bpm) = vitals["hr"].as_u64().filter(|bpm| *bpm > 0) {
                fastest = fastest.max(bpm);
                slowest = slowest.min(bpm);
            }
        }
    }
    let all = |names: &[&str]| {
        names
            .iter()
            .map(|n| (*n).to_owned())
            .collect::<BTreeSet<_>>()
    };
    assert_eq!(
        levels,
        all(&["up", "low", "crit", "down", "dead", "unknown"])
    );
    assert_eq!(crews, all(&["pilot", "gunner", "crew"]));
    assert_eq!(drives, all(&["idle", "aligning", "traveling", "cooldown"]));
    assert_eq!(shards.len(), 2);
    assert_eq!(contracts.len(), 2);
    assert_eq!(objectives, (0..=5).collect());
    assert!(oxygen && cold && radiation && thirst && shields && hull);
    assert!((58..=62).contains(&slowest), "{slowest}");
    assert!((150..=160).contains(&fastest), "{fastest}");
}

#[test]
fn a_squad_shows_every_new_field_within_its_first_minute() {
    let squad = cast(&units(Shape::Squad, None, None), 8);
    let mut shown = BTreeSet::new();
    let mut rates = BTreeSet::new();
    let mut outside = BTreeSet::new();
    for second in 0..60 {
        for (actor, _) in &squad {
            let (roster, vitals) = records(&actor.status(START, second), START + second * 1000);
            for record in [&roster, &vitals] {
                shown.extend(record.as_object().expect("a record").keys().cloned());
            }
            rates.extend(vitals["sv"].as_u64());
            outside.extend(vitals["xt"].as_i64());
        }
    }
    for key in [
        "op", "seat", "arm", "gs", "ld", "mm", "inj", "xt", "air", "atm", "g", "sf", "cm", "sv",
        "ping", "al",
    ] {
        assert!(shown.contains(key), "{key}");
    }
    assert!(rates.len() > 2 && outside.len() > 4, "they change");
}

#[test]
fn a_squad_s_first_minute_has_the_scenes_the_board_is_made_for() {
    let squad = cast(&units(Shape::Squad, None, None), 8);
    let when = |scene: &dyn Fn(&Status) -> bool| -> Option<(usize, u64)> {
        let seconds = 0..60;
        seconds.into_iter().find_map(|second| {
            let mut statuses = squad.iter().map(|(actor, _)| actor.status(START, second));
            statuses.position(|s| scene(&s)).map(|who| (who, second))
        })
    };
    let vacuum = |s: &Status| s.no_air && s.pressure_atm == Some(0.0);
    let cold = |s: &Status| !s.no_air && s.outside_temp_c.is_some_and(|t| t < -30);
    let mining = |s: &Status| s.operator == Some(OperatorMode::Mining);
    let hurt = |s: &Status| s.injuries.len() == 2;
    let armistice = |s: &Status| s.armistice;
    let scenes: [&dyn Fn(&Status) -> bool; 5] = [&vacuum, &cold, &mining, &hurt, &armistice];
    for (number, scene) in scenes.into_iter().enumerate() {
        assert!(when(scene).is_some(), "scene {number}");
    }

    let ship = |landed: bool| {
        move |s: &Status| {
            let pilot = s.crew_role == Some(CrewRole::Pilot);
            pilot && s.vehicle.as_ref().is_some_and(|v| v.landed == landed)
        }
    };
    let (pilot, landed) = when(&ship(true)).expect("a landed ship");
    let (same, flying) = when(&ship(false)).expect("a ship that flies");
    assert!(pilot == same && landed < flying, "it takes off");
    let alarm = |s: &Status| {
        let vehicle = s.vehicle.as_ref();
        vehicle.is_some_and(|v| v.alarms.shields > AlarmLevel::None && !v.alarms.missile)
    };
    let missile = |s: &Status| s.vehicle.as_ref().is_some_and(|v| v.alarms.missile);
    let (pilot, first) = when(&alarm).expect("a shield alarm");
    let (same, then) = when(&missile).expect("a missile");
    assert!(pilot == same && first < then, "first the shields");
}

#[test]
fn the_ship_arrives_when_it_said_it_would() {
    let squad = cast(&units(Shape::Squad, None, None), 8);
    let pilot = &squad[3].0;
    let mut arrivals = BTreeSet::new();
    for second in 0..LOOP_SECONDS {
        let status = pilot.status(START, second);
        let Some(vehicle) = status.vehicle else {
            continue;
        };
        if vehicle.quantum == QuantumState::Traveling {
            let eta = vehicle.quantum_eta_ms.expect("an arrival");
            assert!(eta > START + second * 1000);
            arrivals.insert(eta);
        } else {
            assert_eq!(vehicle.quantum_eta_ms, None);
        }
    }
    assert_eq!(arrivals.len(), 1, "one arrival for the whole journey");
    let arrival = (arrivals.first().expect("one") - START) / 1000;
    let after = pilot.status(START, arrival).vehicle.expect("still flying");
    assert_eq!(after.quantum, QuantumState::Cooldown);
}

#[test]
fn a_company_has_a_squad_that_is_split_between_ship_and_ground() {
    let company = company(2, 3, 8);
    let first = &company[..8];
    for second in 0..LOOP_SECONDS {
        let statuses = first.iter().map(|(actor, _)| actor.status(START, second));
        let (aboard, ground): (Vec<_>, Vec<_>) =
            statuses.partition(|status| status.ship_channel.is_some());
        assert_eq!((aboard.len(), ground.len()), (4, 4));
        assert!(aboard.iter().all(|s| s.locomotion == Locomotion::Seated));
    }
}

#[test]
fn one_member_is_on_another_shard_and_one_is_not_in_the_game() {
    let company = company(2, 3, 8);
    let statuses: Vec<_> = company.iter().map(|(a, _)| a.status(START, 0)).collect();
    assert_eq!(statuses.iter().filter(|s| !s.in_game).count(), 1);
    let other = statuses
        .iter()
        .filter(|s| s.shard.as_deref() == Some("sim_shard_2"));
    assert_eq!(other.count(), 1);
}

#[test]
fn every_unit_has_its_leaders() {
    let count =
        |cast: &[(Actor, Assign)], lead| cast.iter().filter(|(_, a)| a.lead == Some(lead)).count();
    for (platoons, squads) in [(2, 2), (3, 4), (4, 4), (6, 8)] {
        let company = company(platoons, squads, 8);
        assert_eq!(count(&company, Lead::Company), 1);
        assert_eq!(count(&company, Lead::Platoon), usize::from(platoons));
        let handles: BTreeSet<_> = company.iter().map(|(a, _)| &a.handle).collect();
        assert_eq!(handles.len(), company.len(), "no name twice");
    }
    for (shape, platoons, members) in [
        (Shape::Squad, None, 1),
        (Shape::Squad, None, 8),
        (Shape::Platoon, None, 8),
        (Shape::Company, Some(4), 8),
    ] {
        let units = units(shape, platoons, None);
        let cast = cast(&units, members);
        for (id, _) in units.iter().filter(|(_, u)| u.kind == UnitKind::Squad) {
            let squad: Vec<_> = cast
                .iter()
                .map(|(_, assign)| assign)
                .filter(|assign| assign.unit.as_deref() == Some(id))
                .collect();
            let first = squad
                .iter()
                .find(|a| !matches!(a.lead, Some(Lead::Platoon | Lead::Company)));
            assert_eq!(first.expect("a leader").lead, Some(Lead::Squad), "{id}");
            let led = squad.iter().filter(|a| a.lead == Some(Lead::Squad));
            assert_eq!(led.count(), 1, "{id}");
            assert!(squad.iter().all(|a| a.role.is_some()));
        }
    }
    let platoon = cast(&units(Shape::Platoon, None, None), 8);
    assert_eq!(count(&platoon, Lead::Company), 0);
    assert_eq!(count(&platoon, Lead::Platoon), 1);
    let squad = cast(&units(Shape::Squad, None, None), 8);
    assert_eq!(
        count(&squad, Lead::Platoon) + count(&squad, Lead::Company),
        0
    );
    assert_eq!(squad[0].1.lead, Some(Lead::Squad));
}

/// The op whose code is the first line printed.
fn printed(hub: &Hub, stdout: &str) -> (String, Op) {
    let code = stdout.lines().next().expect("a code").to_owned();
    let bare = code.replace('-', "");
    assert!(
        stdout.contains(&format!("http://view.test/#r={bare}\n")),
        "{stdout}"
    );
    let op = hub.op(&bare).expect("the op");
    (bare, op)
}

#[tokio::test(flavor = "multi_thread")]
async fn op_create_makes_the_units_of_each_shape_and_op_end_removes_them() {
    let (pc, hub) = (Pc::new(), Hub::start().await);
    for (args, shape, units) in [
        (&["squad"][..], "squad", 1),
        (&["platoon", "--squads", "2"][..], "platoon", 1 + 2),
        (&["company", "--platoons", "3"][..], "company", 3 + 9),
        (
            &["company", "--platoons", "6", "--squads", "8"][..],
            "company",
            6 + 48,
        ),
    ] {
        let named = ["op-create", "--name", "Night run", "--shape"];
        let args = [&named[..], args].concat();
        let mut agent = pc.run(&args, &hub.uri(), no_game());
        assert_eq!(agent.exit_code().await, 0, "{}", agent.stderr());
        let (code, op) = printed(&hub, &agent.stdout());
        assert_eq!(op.meta["shape"], shape);
        assert_eq!(op.meta["name"], "NIGHT RUN");
        assert_eq!(op.units.len(), units);
        assert_eq!(op.units["s1"]["name"], "ALPHA");
        if shape == "squad" {
            assert_eq!(op.units["s1"].get("parent"), None);
        } else {
            assert_eq!(op.units["p1"]["name"], "1ST PLATOON");
            assert_eq!(op.units["s1"]["parent"], "p1");
        }

        let mut agent = pc.run(&["op-end", &code], &hub.uri(), no_game());
        assert_eq!(agent.exit_code().await, 0, "{}", agent.stderr());
        assert!(hub.data().ops.is_empty());
        assert!(hub.data().ended.contains(&code));
        let mut agent = pc.run(&["op-end", &code], &hub.uri(), no_game());
        assert_eq!(agent.exit_code().await, 1);
        assert!(agent.stderr().contains("has already ended"));
    }
    let args = ["op-create", "--shape", "squad", "--squads", "3"];
    let mut agent = pc.run(&args, &hub.uri(), no_game());
    assert_eq!(agent.exit_code().await, 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn one_platoon_or_squad_too_many_is_refused_with_the_limit() {
    let (pc, hub) = (Pc::new(), Hub::start().await);
    for (args, said) in [
        (
            &["op-create", "--shape", "company", "--platoons", "7"][..],
            "The number of platoons is 2 to 6.",
        ),
        (
            &["op-create", "--shape", "platoon", "--squads", "9"][..],
            "The number of squads in a platoon is 2 to 8.",
        ),
        (
            &["sim", "--op", OP, "--name", "WINGMATE", "--squad", "s49"][..],
            "a squad's id is s1 to s48",
        ),
    ] {
        let mut agent = pc.run(args, &hub.uri(), no_game());
        assert_eq!(agent.exit_code().await, 2);
        let stderr = agent.stderr();
        assert!(stderr.contains(said), "{stderr}");
    }
    assert!(hub.writes().is_empty(), "nothing was created");
}

#[tokio::test(flavor = "multi_thread")]
async fn only_the_creator_can_end_an_op() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let mut agent = pc.run(&["op-end", OP], &hub.uri(), no_game());
    assert_eq!(agent.exit_code().await, 1);
    let stderr = agent.stderr();
    assert!(
        stderr.contains("Only the identity that created"),
        "{stderr}"
    );
    assert!(hub.op(CODE).is_some());
}

#[tokio::test(flavor = "multi_thread")]
async fn sim_op_fills_an_op_and_ends_it_and_keeps_its_identities() {
    let (pc, hub) = (Pc::new(), Hub::start().await);
    let args = [
        "sim-op",
        "--shape",
        "company",
        "--squads",
        "2",
        "--members",
        "3",
        "--name",
        "Rehearsal",
    ];
    for run in 1..=2 {
        let mut agent = pc.run(&args, &hub.uri(), no_game());
        let op = eventually("everyone assigned and sharing", async || {
            let op = hub.data().ops.values().next().cloned()?;
            let full = [&op.roster, &op.vitals, &op.assign].map(serde_json::Map::len);
            let done = op.assign.values().all(|a| a["role"].is_string());
            (full == [12; 3] && done).then_some(op)
        })
        .await;
        for squad in ["s1", "s2", "s3", "s4"] {
            let members: Vec<_> = op.assign.values().filter(|a| a["unit"] == squad).collect();
            assert_eq!(members.len(), 3);
            for role in ["marine", "medic", "heavy"] {
                assert!(members.iter().any(|a| a["role"] == role), "{squad} {role}");
            }
        }
        let leads = |lead: &str| op.assign.values().filter(|a| a["lead"] == lead).count();
        assert_eq!(
            (leads("company"), leads("platoon"), leads("squad")),
            (1, 2, 4)
        );
        let handle = |r: &Value| r["handle"].as_str().is_some_and(|h| h.starts_with("SIM "));
        assert!(op.roster.values().all(handle));
        for (uid, roster) in &op.roster {
            let key = roster["jk"].as_str().expect("the key of its link");
            assert_eq!(op.claims[key]["by"], *uid, "its own page made the link");
            assert_eq!(op.pages[uid], *uid);
        }

        agent.stop().await;
        printed_code_has_ended(&hub, &agent.stdout());
        assert_eq!(
            pc.files(r"local\VerseTAK\sim").len(),
            2 * 12,
            "each with a copy"
        );
        assert_eq!(hub.data().accounts, 12, "run {run} signs nobody up again");
        let refused = hub.writes().into_iter().find(|w| w.status != 200);
        assert!(refused.is_none(), "{refused:?}");
    }
    let leaves = |w: &support::Seen| {
        let mut fields = w.body.as_object().into_iter().flatten();
        fields.any(|(name, value)| name.starts_with("roster/") && value.is_null())
    };
    let writes = hub.writes();
    let left = writes
        .iter()
        .filter(|w| w.path.starts_with("/ops/") && w.verb == "PATCH" && leaves(w))
        .count();
    assert_eq!(left, 2 * 12, "everyone left before the op was ended");
}

fn printed_code_has_ended(hub: &Hub, stdout: &str) {
    let code = stdout.lines().next().expect("a code").replace('-', "");
    assert!(hub.data().ended.contains(&code));
    assert!(hub.data().ops.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn sim_op_can_fill_an_op_of_somebody_else_and_leaves_it_standing() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let folder = pc.path(r"local\identities");
    let folder = folder.to_str().expect("utf-8 path");
    let args = [
        "sim-op",
        "--op",
        OP,
        "--members",
        "2",
        "--identities",
        folder,
    ];
    let mut agent = pc.run(&args, &hub.uri(), no_game());
    let with_role = |op: &Op| op.assign.values().filter(|a| a["role"].is_string()).count();
    eventually("both members", async || {
        (with_role(&hub.op(CODE)?) == 2).then_some(())
    })
    .await;
    agent.stop().await;
    let stderr = agent.stderr();
    let said = "SIM KESTREL: only the op's owner can make somebody a leader";
    assert!(stderr.contains(said), "{stderr}");
    let op = hub.op(CODE).expect("the op stands");
    assert!(op.roster.is_empty());
    let mut assigned = op.assign.values();
    assert!(assigned.all(|a| a["unit"] == "s1" && a["lead"].is_null()));

    // The same members come again: their claims are there already.
    hub.data().ops.get_mut(CODE).expect("the op").assign.clear();
    let mut agent = pc.run(&args, &hub.uri(), no_game());
    eventually("both members again", async || {
        (with_role(&hub.op(CODE)?) == 2).then_some(())
    })
    .await;
    agent.stop().await;
    let op = hub.op(CODE).expect("the op stands");
    assert_eq!((op.claims.len(), op.pages.len()), (2, 2));
    assert_eq!(
        pc.files(r"local\identities").len(),
        2 * 2,
        "each with a copy"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn sim_op_stops_by_itself_when_the_op_is_ended() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let args = ["sim-op", "--op", OP, "--members", "2"];
    let mut agent = pc.run(&args, &hub.uri(), no_game());
    hub.member("a member", |_, _| true).await;
    hub.end(CODE);
    assert_eq!(agent.exit_code().await, 1);
    assert!(agent.stderr().contains("The op has ended."));
}

#[tokio::test(flavor = "multi_thread")]
async fn sim_op_refuses_more_than_sixty_new_members_and_an_identity_folder_in_the_game() {
    let (pc, hub) = (Pc::new(), Hub::start().await);
    let company = ["sim-op", "--shape", "company", "--platoons", "4"];
    let mut agent = pc.run(&company, &hub.uri(), no_game());
    assert_eq!(agent.exit_code().await, 2);
    let stderr = agent.stderr();
    assert!(stderr.contains("96 new simulated members"), "{stderr}");
    assert!(stderr.contains("about 100 an hour"), "{stderr}");

    let inside = pc.path("LIVE").join("sim");
    let inside = inside.to_str().expect("utf-8 path");
    let args = ["sim-op", "--shape", "squad", "--identities", inside];
    let mut agent = pc.run(&args, &hub.uri(), no_game());
    assert_eq!(agent.exit_code().await, 2);
    assert!(agent.stderr().contains("inside a game folder"));
    assert_eq!(hub.data().accounts, 0);
    assert_eq!(pc.files("LIVE").len(), 1, "only Game.log");
}

#[tokio::test(flavor = "multi_thread")]
async fn sim_op_counts_the_accounts_it_would_make_and_not_the_files() {
    let (pc, hub) = (Pc::new(), Hub::start().await);
    hub.data().gone = Some("old");
    let folder = pc.path(r"local\VerseTAK\sim");
    std::fs::create_dir_all(&folder).expect("folder");
    for number in 1..=64 {
        let old = json!({"uid": "old", "refresh_token": "canary-refresh-old"});
        let file = folder.join(format!("sim-{number:03}.json"));
        std::fs::write(file, old.to_string()).expect("file");
    }
    let args = ["sim-op", "--shape", "company", "--squads", "4"];
    let mut agent = pc.run(&args, &hub.uri(), no_game());
    assert_eq!(agent.exit_code().await, 2);
    let stderr = agent.stderr();
    assert!(stderr.contains("64 new simulated members"), "{stderr}");
    assert_eq!(hub.data().accounts, 0);
    assert!(hub.writes().is_empty(), "no op was created");
}

#[tokio::test(flavor = "multi_thread")]
async fn sim_op_ends_its_op_when_nobody_reads_its_output() {
    let (pc, hub) = (Pc::new(), Hub::start().await);
    let args = ["sim-op", "--shape", "squad", "--members", "2"];
    let mut agent = pc.run_unheard(&args, &hub.uri(), no_game());
    eventually("both members", async || {
        let full = hub.data().ops.values().any(|op| op.vitals.len() == 2);
        full.then_some(())
    })
    .await;
    agent.stop().await;
    assert!(hub.data().ops.is_empty());
    assert_eq!(hub.data().ended.len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_assignment_that_is_refused_is_given_up_and_the_member_stays() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let args = ["sim", "--op", OP, "--name", "WINGMATE", "--squad", "s48"];
    let mut agent = pc.run(&args, &hub.uri(), no_game());
    agent.says("does not take the assignment").await;
    let tries = |hub: &Hub| {
        let writes = hub.writes();
        let assigns = writes.iter().filter(|w| w.path.contains("/assign/"));
        assigns.count()
    };
    // Once as the op's owner would, which it is not, and three times for itself. A missing
    // permission is taken at its word.
    assert_eq!(tries(&hub), 1 + 3);
    tokio::time::sleep(std::time::Duration::from_millis(2500)).await;
    assert_eq!(tries(&hub), 1 + 3);
    assert_eq!(hub.op(CODE).expect("the op").roster.len(), 1);
    agent.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn sim_is_visibly_simulated_assigns_itself_and_leaves() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let mut missing = pc.run(
        &["sim", "--op", "ZZZZ-ZZZZ-ZZZZ", "--name", "WINGMATE"],
        &hub.uri(),
        no_game(),
    );
    assert_eq!(missing.exit_code().await, 2);
    assert!(missing.stderr().contains("ZZZZ-ZZZZ-ZZZZ"));

    let args = [
        "sim", "--op", OP, "--name", "WINGMATE", "--squad", "s1", "--role", "heavy", "--lead",
        "platoon", "--offset", "23",
    ];
    let mut agent = pc.run(&args, &hub.uri(), no_game());
    hub.member("down as the script says", |roster, vitals| {
        roster["handle"] == "SIM WINGMATE" && roster["lvl"] == "down" && vitals["hp"] == 0
    })
    .await;
    let assigned = eventually("the assignment", async || {
        hub.op(CODE)?.assign.values().next().cloned()
    })
    .await;
    // The op is somebody else's, so nobody makes it a leader.
    assert_eq!(assigned, json!({"unit": "s1", "role": "heavy"}));
    agent
        .says("only the op's owner can make somebody a leader")
        .await;
    agent.stop().await;
    assert!(hub.op(CODE).expect("the op stands").roster.is_empty());
    assert!(pc.path(r"local\VerseTAK\sim-WINGMATE.json").is_file());
}

#[tokio::test(flavor = "multi_thread")]
async fn sim_refuses_an_identity_file_in_a_game_folder_or_in_no_folder_at_all() {
    let (pc, hub) = (Pc::new(), Hub::with_op().await);
    let sim = ["sim", "--op", OP, "--name", "WINGMATE"];
    let inside = pc.path("LIVE").join("sim.json");
    let named = [&sim[..], &["--identity", inside.to_str().expect("utf-8")]].concat();
    let live = pc.path("LIVE");
    let relative = std::path::Path::new("relative");
    let cases: [(&[&str], &std::path::Path, &str); 3] = [
        (&named, &pc.path("local"), "inside a game folder"),
        (&sim, &live, "inside a game folder"),
        (&sim, relative, "in the current folder"),
    ];
    for (args, local, said) in cases {
        let env = [("LOCALAPPDATA", local)];
        let mut agent = pc.run_with(args, &hub.uri(), no_game(), &env);
        assert_eq!(agent.exit_code().await, 2);
        let stderr = agent.stderr();
        assert!(stderr.contains(said), "{stderr}");
    }
    assert_eq!(hub.data().accounts, 0);
    assert_eq!(pc.files("LIVE").len(), 1, "only Game.log");
    assert!(pc.files("run").is_empty());
}
