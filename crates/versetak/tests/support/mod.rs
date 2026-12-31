//! A stand-in for the hub that keeps ops the way the real one does, and one player's PC to run
//! the program on. Nothing here reaches the real project or port 2942.
#![allow(dead_code)]

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File};
use std::io::{Read as _, Write};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use ed25519_dalek::{Signer as _, SigningKey};
use sc_telemetry_mock::{MockServer as Game, MockServerBuilder};
use sc_telemetry_proto::v1;
use serde_json::{Map, Value, json};
use sha2::{Digest as _, Sha256};
use tempfile::TempDir;
use versetak::game_dir::Installs;
use versetak::log::Log;
use versetak::tray::program::Started;
use versetak::update::Source;
use vt_hub::HubConfig;
use windows_sys::Win32::System::Console::{CTRL_BREAK_EVENT, GenerateConsoleCtrlEvent};
use windows_sys::Win32::System::Threading::CREATE_NEW_PROCESS_GROUP;
use wiremock::matchers::any;
use wiremock::{Mock, MockServer, Request, Respond, ResponseTemplate};

/// Invented for these tests; not anyone's real passphrase.
pub const PASS: &str = "invented-test-words";
/// Every token the hub hands out starts so.
pub const TOKEN: &str = "canary-";
pub const OP: &str = "K7QM-2XPA-9RTD";
pub const CODE: &str = "K7QM2XPA9RTD";
pub const SHARD: &str = "<2026-12-21T19:58:30.500Z> [Notice] <Update Shard Id> New Shard Id: pub_test_1. Old Shard Id [x]";
const GUARD: Duration = Duration::from_secs(20);

/// The fields of the slow and the fast record that a rule limits.
pub mod rules {
    use super::{Map, Value};

    pub type Check = fn(&Value) -> bool;

    fn text(value: &Value, least: usize, most: usize) -> bool {
        // As the database counts: UTF-16 units.
        let length = |text: &str| text.encode_utf16().count();
        value
            .as_str()
            .is_some_and(|text| (least..=most).contains(&length(text)))
    }

    fn one_of(value: &Value, allowed: &[&str]) -> bool {
        value.as_str().is_some_and(|text| allowed.contains(&text))
    }

    fn within(value: &Value, least: f64, most: f64) -> bool {
        value.as_f64().is_some_and(|n| (least..=most).contains(&n))
    }

    fn whole(value: &Value, most: u64) -> bool {
        value.as_u64().is_some_and(|n| n <= most)
    }

    fn percent(value: &Value) -> bool {
        within(value, 0.0, 100.0)
    }

    fn by_five(value: &Value) -> bool {
        whole(value, 100) && value.as_u64().is_some_and(|n| n % 5 == 0)
    }

    /// Whether every field is allowed and passes its check, and the required ones are there.
    fn fields(record: &Value, required: &[&str], known: &[(&str, Check)]) -> Result<(), String> {
        let empty = Map::new();
        let record = record.as_object().unwrap_or(&empty);
        for name in required {
            if !record.contains_key(*name) {
                return Err(format!("{name} is missing"));
            }
        }
        for (name, value) in record {
            let check = known.iter().find(|(known, _)| known == name);
            if !check.is_some_and(|(_, check)| check(value)) {
                return Err(format!("{name} is {value}"));
            }
        }
        Ok(())
    }

    fn contract(value: &Value) -> bool {
        let known: [(&str, Check); 7] = [
            ("id", |v| text(v, 0, 80)),
            ("t", |v| text(v, 1, 100)),
            ("g", |v| text(v, 0, 80)),
            ("o", |v| text(v, 0, 160)),
            ("n", |v| whole(v, 99)),
            ("m", |v| whole(v, 99)),
            ("end", Value::is_u64),
        ];
        fields(value, &["t"], &known).is_ok()
    }

    fn ended_contract(value: &Value) -> bool {
        let known: [(&str, Check); 3] = [
            ("t", |v| text(v, 1, 100)),
            ("h", |v| one_of(v, &["q", "f"])),
            ("at", Value::is_u64),
        ];
        fields(value, &["t", "h", "at"], &known).is_ok()
    }

    fn vehicle(value: &Value) -> bool {
        let known: [(&str, Check); 4] = [
            ("n", |v| text(v, 1, 80)),
            ("state", |v| {
                one_of(v, &["off", "idle", "aligning", "traveling", "cooldown"])
            }),
            ("dest", |v| text(v, 0, 80)),
            ("eta", Value::is_u64),
        ];
        fields(value, &["n", "state"], &known).is_ok()
    }

    fn between(value: &Value, least: i64, most: i64) -> bool {
        value.as_i64().is_some_and(|n| (least..=most).contains(&n))
    }

    fn one_decimal(value: &Value, most: f64) -> bool {
        let tenths = |n: f64| ((n * 10.0).round() / 10.0 - n).abs() < 1e-9;
        within(value, 0.0, most) && value.as_f64().is_some_and(tenths)
    }

    fn injury(value: &Value) -> bool {
        let known: [(&str, Check); 4] = [
            ("p", |v| text(v, 1, 24)),
            ("s", |v| one_of(v, &["minor", "moderate", "severe"])),
            ("t", |v| between(v, 1, 3)),
            ("at", Value::is_u64),
        ];
        fields(value, &["p", "s", "t", "at"], &known).is_ok()
    }

    fn list(value: &Value, lengths: &[usize], check: Check) -> bool {
        let list = value.as_array();
        list.is_some_and(|list| lengths.contains(&list.len()) && list.iter().all(check))
    }

    fn countermeasures(value: &Value) -> bool {
        let known: [(&str, Check); 2] = [("d", |v| whole(v, 999)), ("n", |v| whole(v, 999))];
        fields(value, &["d", "n"], &known).is_ok()
    }

    fn alarms(value: &Value) -> bool {
        let lights = value.as_object();
        let light = |(name, level): (&String, &Value)| match name.as_str() {
            "m" | "h" | "x" => between(level, 1, 1),
            "p" | "w" | "t" | "s" | "c" | "q" | "r" => between(level, 1, 2),
            _ => false,
        };
        lights.is_some_and(|lights| !lights.is_empty() && lights.iter().all(light))
    }

    /// Checks a slow record without `seen`.
    pub fn roster(record: &Value) -> Result<(), String> {
        fields(record, &["handle", "lvl"], &ROSTER)
    }

    /// Checks a brief record without `seen`: each field as in the slow one, and `pl` as one name of
    /// its `place`.
    pub fn brief(record: &Value) -> Result<(), String> {
        let known: Vec<(&str, Check)> = ROSTER
            .into_iter()
            .filter(|(name, _)| BRIEF.contains(name))
            .chain([("pl", (|v| text(v, 0, 80)) as Check)])
            .collect();
        fields(record, &["handle", "lvl"], &known)
    }

    /// The fields of the brief record that are copies of the slow one's, besides `seen`.
    pub const BRIEF: [&str; 12] = [
        "handle", "lvl", "hb", "st_at", "in_game", "gs", "shard", "jn", "id", "ship", "crew",
        "loco",
    ];

    /// Checks a fast record without `seen`.
    pub fn vitals(record: &Value) -> Result<(), String> {
        fields(record, &[], &VITALS)
    }

    fn is_now(value: &Value) -> bool {
        *value == serde_json::json!({".sv": "timestamp"})
    }

    /// Checks a program's usage record, whose times are still the hub's to fill in.
    pub fn log(record: &Value) -> Result<(), String> {
        fields(record, &["u", "k", "op", "v", "t0", "t1", "rx"], &LOG)
    }

    pub const LOG: [(&str, Check); 10] = [
        ("u", Value::is_string),
        ("k", |v| v == "p"),
        ("op", |v| text(v, 12, 12)),
        ("n", |v| text(v, 1, 40)),
        // Only a board's record has it.
        ("m", |_| false),
        ("v", |v| text(v, 1, 20)),
        ("t0", is_now),
        ("t1", is_now),
        ("rx", |v| whole(v, 1_000_000_000_000)),
        ("tx", |v| whole(v, 1_000_000_000_000)),
    ];

    pub const ROSTER: [(&str, Check); 27] = [
        ("handle", |v| text(v, 1, 40)),
        ("lvl", |v| {
            one_of(v, &["up", "low", "crit", "down", "dead", "unknown"])
        }),
        ("hb", |v| whole(v, 5)),
        ("st_at", Value::is_u64),
        ("loco", |v| {
            one_of(v, &["unknown", "on_foot", "eva", "seated"])
        }),
        ("crew", |v| one_of(v, &["pilot", "gunner", "crew"])),
        ("place", |v| {
            v.as_array().is_some_and(|names| {
                (1..=8).contains(&names.len()) && names.iter().all(|n| text(n, 0, 80))
            })
        }),
        ("ship", |v| text(v, 0, 120)),
        ("veh", |v| {
            one_of(v, &["spaceship", "ground", "gravlev", "boat"])
        }),
        ("shard", |v| text(v, 0, 80)),
        ("ct", contract),
        ("cq", ended_contract),
        ("qt", vehicle),
        ("jn", |v| text(v, 8, 32)),
        ("jk", |v| text(v, 32, 32)),
        ("gl", |v| one_of(v, &["wait", "notel", "refused", "nogame"])),
        ("ch", |v| {
            let allowed = |b: u8| b.is_ascii_alphanumeric() || b" _.-".contains(&b);
            text(v, 1, 24) && v.as_str().is_some_and(|name| name.bytes().all(allowed))
        }),
        ("id", |v| v == "new"),
        ("in_game", Value::is_boolean),
        ("ver", |v| text(v, 0, 20)),
        ("op", |v| {
            one_of(
                v,
                &[
                    "flight", "combat", "turret", "missile", "scan", "mining", "qnav", "refuel",
                    "salvage",
                ],
            )
        }),
        ("seat", |v| text(v, 1, 32)),
        ("arm", |v| *v == true),
        ("gs", |v| one_of(v, &["menu", "load"])),
        ("ld", |v| *v == true),
        ("mm", |v| one_of(v, &["nav", "scm", "stealth"])),
        ("inj", |v| list(v, &[1, 2, 3, 4], injury)),
    ];

    fn drop_readings(value: &Value) -> bool {
        let known: [(&str, Check); 6] = [
            ("landed", Value::is_boolean),
            ("alt", |v| between(v, 1, 65535)),
            ("speed", |v| whole(v, 5000)),
            ("vsi", |v| between(v, -5000, 5000)),
            ("gear", |v| {
                one_of(v, &["up", "down", "lowering", "raising"])
            }),
            ("open", Value::is_boolean),
        ];
        fields(value, &["landed"], &known).is_ok()
    }

    pub const VITALS: [(&str, Check); 22] = [
        ("drop", drop_readings),
        ("hp", percent),
        ("o2", percent),
        ("hr", |v| whole(v, 300)),
        ("bt", percent),
        ("rad", |v| {
            within(v, 0.0, 1_000_000.0) && v.as_f64() != Some(0.0)
        }),
        ("food", by_five),
        ("water", by_five),
        ("tox", |v| whole(v, 3) && v.as_u64() != Some(0)),
        ("hull", percent),
        ("sh", by_five),
        ("h2", by_five),
        ("qf", by_five),
        ("xt", |v| between(v, -300, 2000)),
        ("air", |v| *v == false),
        ("atm", |v| one_decimal(v, 100.0)),
        ("g", |v| one_decimal(v, 20.0)),
        ("sf", |v| list(v, &[1, 2, 4], |face| whole(face, 100))),
        ("cm", countermeasures),
        ("al", alarms),
        ("sv", |v| whole(v, 500)),
        ("ping", |v| {
            whole(v, 5000) && v.as_u64().is_some_and(|ms| ms % 10 == 0)
        }),
    ];
}

#[derive(Clone, Default)]
pub struct Op {
    pub meta: Value,
    pub units: Map<String, Value>,
    pub assign: Map<String, Value>,
    pub roster: Map<String, Value>,
    pub vitals: Map<String, Value>,
    pub brief: Map<String, Value>,
    /// Which page made each join link, by the link's key, and the slots those claims use.
    pub claims: Map<String, Value>,
    pub slots: BTreeSet<String>,
    /// The player each page acts for.
    pub pages: Map<String, Value>,
}

impl Op {
    /// Whether the hub takes this assignment of `member` from `uid`. The creator sets anybody's unit
    /// and lead. A page sets the unit and the role of the player it acts for, when it made the link
    /// that the player joined by. What a squad's leader may do is left out: no program does it.
    fn takes_assign(&self, uid: &str, member: &str, new: &Value) -> bool {
        let old = self.assign.get(member).unwrap_or(&Value::Null);
        let same = |field: &str| old[field] == new[field];
        let creator = self.meta["by"] == uid && same("role");
        let player = self.pages.get(uid).and_then(Value::as_str);
        let key = player.and_then(|player| self.roster.get(player)?["jk"].as_str());
        let paired = key.is_some_and(|key| self.claims.get(key).is_some_and(|c| c["by"] == uid));
        let keeps_lead = same("lead") && (old["lead"] != "squad" || same("unit"));
        let own =
            player == Some(member) && (keeps_lead || (new["lead"].is_null() && !same("unit")));
        let known = |unit: &str| self.units.contains_key(unit);
        self.roster.contains_key(member)
            && new.as_object().is_some_and(|new| !new.is_empty())
            && new["unit"].as_str().is_none_or(known)
            && (creator || (paired && own))
    }

    /// A page makes its claim and names its player in one write. A claim and its slot are for good.
    fn takes_claim(&mut self, uid: &str, body: &Value) -> bool {
        let named = |start: &str| {
            let mut fields = body.as_object().into_iter().flatten();
            fields.find_map(|(name, value)| Some((name.strip_prefix(start)?.to_owned(), value)))
        };
        let (Some((key, claim)), Some((slot, held)), Some((page, player))) =
            (named("claims/"), named("slots/"), named("pages/"))
        else {
            return false;
        };
        let good = claim["by"] == uid
            && claim["slot"]
                .as_str()
                .is_some_and(|n| slot == format!("{uid}/{n}"))
            && *held == key.as_str()
            && !self.claims.contains_key(&key)
            && !self.slots.contains(&slot)
            && self.takes_page(uid, &page, player);
        if good {
            self.claims.insert(key, claim.clone());
            self.slots.insert(slot);
        }
        good
    }

    fn takes_page(&mut self, uid: &str, page: &str, player: &Value) -> bool {
        let good = page == uid && player.as_str().is_some_and(|p| self.roster.contains_key(p));
        if good {
            self.pages.insert(page.to_owned(), player.clone());
        }
        good
    }
}

/// One request to the database that was let through or refused.
#[derive(Clone, Debug)]
pub struct Seen {
    pub verb: String,
    pub path: String,
    pub body: Value,
    /// 200 for a write that was let through, though the answer to a silent one is 204.
    pub status: u16,
}

#[derive(Default)]
pub struct Data {
    pub ops: BTreeMap<String, Op>,
    pub ended: BTreeSet<String>,
    /// The usage records by their id.
    pub log: BTreeMap<String, Value>,
    pub accounts: usize,
    pub refreshes: usize,
    pub seen: Vec<Seen>,
    /// The accounts whose stored identity is refused, by the start of their uid.
    pub gone: Option<&'static str>,
    /// Whether the rules take no slow, fast or brief record.
    pub refuses_records: bool,
    /// Whether every account is disabled, so that no token is renewed.
    pub disabled: bool,
    /// Whether the tokens are too old at once, so that every request asks for a new one.
    pub short_tokens: bool,
    /// Answer this many leaves with HTTP 503.
    pub failing_leaves: usize,
    /// Answer every database request with HTTP 503.
    pub failing: bool,
    /// Whether the hub's rules are from before the brief record.
    pub knows_no_brief: bool,
    /// How long each database answer takes.
    pub delay: Duration,
}

impl Data {
    /// The status and body for a database request by `uid`.
    pub fn answer(&mut self, uid: &str, verb: &str, path: &str, body: &Value) -> (u16, Value) {
        const DONE: (u16, Value) = (200, Value::Null);
        const REFUSED: (u16, Value) = (401, Value::Null);
        let path = path.trim_start_matches('/').trim_end_matches(".json");
        let parts: Vec<&str> = path.split('/').filter(|part| !part.is_empty()).collect();
        match (verb, &parts[..]) {
            ("GET", ["ended", code]) if self.ended.contains(*code) => (200, json!(true)),
            ("GET", ["ended", _]) => DONE,
            ("GET", ["ops", code, part]) => {
                let op = self.ops.get(*code).cloned().unwrap_or_default();
                let found = match *part {
                    "meta" => op.meta,
                    "units" => json!(op.units),
                    _ => return REFUSED,
                };
                (200, found)
            }
            // Ending an op: both halves in one request, by its creator.
            ("PATCH", []) => {
                let keys: Vec<&String> = body.as_object().into_iter().flat_map(Map::keys).collect();
                let code = keys.iter().find_map(|key| key.strip_prefix("ops/"));
                let Some(code) = code.map(str::to_owned) else {
                    return REFUSED;
                };
                let whole = json!({
                    format!("ops/{code}"): null,
                    format!("partyInvites/{code}"): null,
                    format!("ended/{code}"): true,
                });
                let own = self.ops.get(&code).is_some_and(|op| op.meta["by"] == uid);
                if *body != whole || !own {
                    return REFUSED;
                }
                self.ops.remove(&code);
                self.ended.insert(code);
                DONE
            }
            ("PATCH", ["ops", code]) if body.get("meta").is_some() => {
                let taken = self.ops.contains_key(*code) || self.ended.contains(*code);
                if taken || body["meta"]["by"] != uid {
                    return REFUSED;
                }
                let mut op = Op {
                    meta: body["meta"].clone(),
                    ..Op::default()
                };
                for (key, unit) in body.as_object().into_iter().flatten() {
                    if let Some(id) = key.strip_prefix("units/") {
                        op.units.insert(id.to_owned(), unit.clone());
                    }
                }
                self.ops.insert((*code).to_owned(), op);
                DONE
            }
            ("PUT" | "PATCH", ["log", id]) => {
                let held = self.log.get(*id);
                let record = match verb {
                    "PATCH" => patched(held, body),
                    _ => body.clone(),
                };
                let shape = id.len() == 20 && id.bytes().all(|b| b.is_ascii_alphanumeric());
                let known = |op: &Value| op.as_str().is_some_and(|op| self.ops.contains_key(op));
                let kept = match held {
                    // The start stays, so a record that is there cannot be written whole again.
                    Some(held) => {
                        body.get("t0").is_none()
                            && ["u", "op"].iter().all(|name| held[name] == record[name])
                            && ["rx", "tx"]
                                .iter()
                                .all(|name| held[name].as_u64() <= record[name].as_u64())
                    }
                    None => known(&record["op"]),
                };
                let timed = body.get("t1").is_some();
                let own = record["u"] == uid;
                if !(shape && kept && timed && own && rules::log(&record).is_ok()) {
                    return REFUSED;
                }
                self.log.insert((*id).to_owned(), record);
                DONE
            }
            (_, ["ops", code, ..]) if !self.ops.contains_key(*code) => REFUSED,
            ("PATCH", ["ops", code]) if body.get(format!("pages/{uid}")).is_some() => {
                let op = self.ops.get_mut(*code);
                match op.is_some_and(|op| op.takes_claim(uid, body)) {
                    true => DONE,
                    false => REFUSED,
                }
            }
            ("PUT", ["ops", code, "pages", page]) => {
                let op = self.ops.get_mut(*code);
                match op.is_some_and(|op| op.takes_page(uid, page, body)) {
                    true => DONE,
                    false => REFUSED,
                }
            }
            ("PATCH", ["ops", code]) => {
                let mut leave =
                    json!({format!("roster/{uid}"): null, format!("vitals/{uid}"): null});
                let without_brief = *body == leave;
                leave[format!("brief/{uid}")] = Value::Null;
                let allowed = without_brief || (*body == leave && !self.knows_no_brief);
                let Some(op) = self.ops.get_mut(*code).filter(|_| allowed) else {
                    return REFUSED;
                };
                if !without_brief {
                    op.brief.remove(uid);
                }
                op.roster.remove(uid);
                op.vitals.remove(uid);
                DONE
            }
            (verb, ["ops", code, part, owner]) => {
                if self.refuses_records || (*part == "brief" && self.knows_no_brief) {
                    return REFUSED;
                }
                let Some(op) = self.ops.get_mut(*code) else {
                    return REFUSED;
                };
                let member = op.roster.contains_key(*owner);
                let own = uid == *owner;
                let mut record = body.clone();
                let seen = record
                    .as_object_mut()
                    .and_then(|record| record.remove("seen"));
                let timed = seen == Some(json!({".sv": "timestamp"}));
                let owner = (*owner).to_owned();
                match (verb, *part) {
                    ("PUT", "assign") if op.takes_assign(uid, &owner, &record) => {
                        op.assign.insert(owner, record)
                    }
                    ("PUT", "roster") if own && timed && rules::roster(&record).is_ok() => {
                        op.roster.insert(owner, record)
                    }
                    ("PUT", "vitals")
                        if own && timed && member && rules::vitals(&record).is_ok() =>
                    {
                        op.vitals.insert(owner, record)
                    }
                    ("PATCH", "roster") if own && timed => {
                        let record = patched(op.roster.get(&owner), &record);
                        if rules::roster(&record).is_err() {
                            return REFUSED;
                        }
                        op.roster.insert(owner, record)
                    }
                    ("PUT", "brief") if own && timed && member && rules::brief(&record).is_ok() => {
                        op.brief.insert(owner, record)
                    }
                    ("PATCH", "brief") if own && timed && member => {
                        let record = patched(op.brief.get(&owner), &record);
                        if rules::brief(&record).is_err() {
                            return REFUSED;
                        }
                        op.brief.insert(owner, record)
                    }
                    ("PATCH", "vitals") if own && timed && member => {
                        let record = patched(op.vitals.get(&owner), &record);
                        if rules::vitals(&record).is_err() {
                            return REFUSED;
                        }
                        op.vitals.insert(owner, record)
                    }
                    _ => return REFUSED,
                };
                DONE
            }
            _ => REFUSED,
        }
    }
}

/// What a `PATCH` makes of a record: each field it names is replaced whole, or removed by `null`,
/// and every other stays.
fn patched(held: Option<&Value>, changes: &Value) -> Value {
    let mut record = held.and_then(Value::as_object).cloned().unwrap_or_default();
    for (name, value) in changes.as_object().into_iter().flatten() {
        if value.is_null() {
            record.remove(name);
        } else {
            record.insert(name.clone(), value.clone());
        }
    }
    Value::Object(record)
}

#[derive(Clone)]
struct Answers(Arc<Mutex<Data>>);

impl Respond for Answers {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let mut data = self.0.lock().expect("data");
        let path = request.url.path().to_owned();
        let lasts = if data.short_tokens { "300" } else { "3600" };
        let account = |uid: &str| {
            let (id, refresh) = (format!("{TOKEN}id-{uid}"), format!("{TOKEN}refresh-{uid}"));
            json!({
                "idToken": id, "refreshToken": refresh, "expiresIn": lasts, "localId": uid,
                "id_token": id, "refresh_token": refresh, "expires_in": lasts, "user_id": uid,
            })
        };
        match path.as_str() {
            "/v1/accounts:signUp" => {
                data.accounts += 1;
                let uid = format!("uid{}", data.accounts);
                return ResponseTemplate::new(200).set_body_json(account(&uid));
            }
            "/v1/token" => {
                data.refreshes += 1;
                let form = String::from_utf8_lossy(&request.body).into_owned();
                let uid = form.rsplit("refresh-").next().unwrap_or_default();
                if data.disabled {
                    let refusal = json!({"error": {"code": 400, "message": "USER_DISABLED"}});
                    return ResponseTemplate::new(400).set_body_json(refusal);
                }
                if data.gone.is_some_and(|gone| uid.starts_with(gone)) {
                    let refusal = json!({"error": {"code": 400, "message": "USER_NOT_FOUND"}});
                    return ResponseTemplate::new(400).set_body_json(refusal);
                }
                return ResponseTemplate::new(200).set_body_json(account(uid));
            }
            _ => {}
        }
        let silent = request
            .url
            .query_pairs()
            .any(|(key, value)| key == "print" && value == "silent");
        let mut query = request.url.query_pairs();
        let token = query.find(|(key, _)| key == "auth").map(|(_, value)| value);
        let uid = token.as_deref().unwrap_or_default();
        let uid = uid.rsplit("id-").next().unwrap_or_default().to_owned();
        let verb = request.method.to_string();
        let body: Value = serde_json::from_slice(&request.body).unwrap_or(Value::Null);
        let leaving = verb == "PATCH" && body.get(format!("roster/{uid}")).is_some();
        let (status, answer) = if data.failing {
            (503, Value::Null)
        } else if leaving && data.failing_leaves > 0 {
            data.failing_leaves -= 1;
            (503, Value::Null)
        } else {
            data.answer(&uid, &verb, &path, &body)
        };
        data.seen.push(Seen {
            verb,
            path,
            body,
            status,
        });
        let answer = match status {
            200 if silent => ResponseTemplate::new(204),
            401 => {
                let denied = json!({"error": "Permission denied"});
                ResponseTemplate::new(401).set_body_json(denied)
            }
            _ => ResponseTemplate::new(status).set_body_json(answer),
        };
        answer.set_delay(data.delay)
    }
}

/// The hub's stand-in.
pub struct Hub {
    server: MockServer,
    data: Arc<Mutex<Data>>,
}

impl Hub {
    pub async fn start() -> Hub {
        let data = Arc::new(Mutex::new(Data::default()));
        let server = MockServer::builder().start().await;
        Mock::given(any())
            .respond_with(Answers(data.clone()))
            .mount(&server)
            .await;
        Hub { server, data }
    }

    /// A hub with the squad op [`OP`], made by somebody else.
    pub async fn with_op() -> Hub {
        let hub = Hub::start().await;
        let mut op = Op {
            meta: json!({"created": 1, "by": "uid0", "shape": "squad"}),
            ..Op::default()
        };
        let alpha = json!({"kind": "squad", "name": "ALPHA", "order": 0});
        op.units.insert("s1".to_owned(), alpha);
        hub.data().ops.insert(CODE.to_owned(), op);
        hub
    }

    pub fn uri(&self) -> String {
        self.server.uri()
    }

    pub fn config(&self) -> HubConfig {
        HubConfig {
            api_key: "web-key".into(),
            database_url: self.uri(),
            view_url: "http://view.test".into(),
            auth_url: self.uri(),
            token_url: self.uri(),
        }
    }

    pub fn data(&self) -> MutexGuard<'_, Data> {
        self.data.lock().expect("data")
    }

    /// The op with this code, dashes or not.
    pub fn op(&self, code: &str) -> Option<Op> {
        self.data().ops.get(&code.replace('-', "")).cloned()
    }

    /// Ends the op as its creator would.
    pub fn end(&self, code: &str) {
        let mut data = self.data();
        data.ops.remove(code);
        data.ended.insert(code.to_owned());
    }

    /// The database requests so far that were not reads.
    pub fn writes(&self) -> Vec<Seen> {
        let data = self.data();
        data.seen
            .iter()
            .filter(|s| s.verb != "GET")
            .cloned()
            .collect()
    }

    /// The writes of everybody's `roster`, `vitals` or `brief` records so far, without the heartbeats. Each
    /// body is what the request carried, and the verb says whether that was the whole record.
    pub fn record_writes(&self, part: &str) -> Vec<Seen> {
        let mut writes = self.writes();
        let beat = json!({"seen": {".sv": "timestamp"}});
        writes.retain(|w| w.path.contains(&format!("/{part}/")) && w.body != beat);
        writes
    }

    /// Waits until the one member of [`OP`] has a slow and a fast record that match.
    pub async fn member(&self, what: &str, matches: impl Fn(&Value, &Value) -> bool) {
        eventually(what, async || {
            let op = self.op(CODE)?;
            let (uid, roster) = op.roster.iter().next()?;
            let vitals = op.vitals.get(uid)?;
            matches(roster, vitals).then_some(())
        })
        .await;
    }
}

/// Our releases on this PC, signed with a key of the test's own.
pub struct Releases {
    server: MockServer,
    key: SigningKey,
    /// The priority of the next answer. The lower number comes first.
    newest: AtomicU8,
}

impl Releases {
    /// `program` as version `version`.
    pub async fn with(version: &str, program: &[u8]) -> Releases {
        let releases = Releases {
            server: MockServer::builder().start().await,
            key: SigningKey::from_bytes(&[42; 32]),
            newest: AtomicU8::new(255),
        };
        releases.publish(&describe(version, program)).await;
        let path = format!("/download/v{version}/versetak.exe");
        releases.answer(&path, 200, program).await;
        releases
    }

    pub fn source(&self) -> Source {
        Source::at(self.server.uri(), self.key.verifying_key().to_bytes())
    }

    pub fn uri(&self) -> String {
        self.server.uri()
    }

    /// Publishes this description with a good signature.
    pub async fn publish(&self, description: &str) {
        let signature = self.key.sign(description.as_bytes()).to_bytes();
        self.publish_signed(description, &hex(&signature)).await;
    }

    pub async fn publish_signed(&self, description: &str, signature: &str) {
        self.answer(DESCRIPTION, 200, description.as_bytes()).await;
        self.answer(SIGNATURE, 200, signature.as_bytes()).await;
    }

    /// The newest answer for a path counts.
    pub async fn answer(&self, path: &str, status: u16, body: &[u8]) {
        self.respond(path, ResponseTemplate::new(status).set_body_bytes(body))
            .await;
    }

    /// Answers only after so many seconds.
    pub async fn answer_late(&self, path: &str, body: &[u8], seconds: u64) {
        let answer = ResponseTemplate::new(200).set_body_bytes(body);
        self.respond(path, answer.set_delay(Duration::from_secs(seconds)))
            .await;
    }

    pub async fn redirect(&self, path: &str, to: &str) {
        let answer = ResponseTemplate::new(302).insert_header("location", to);
        self.respond(path, answer).await;
    }

    async fn respond(&self, path: &str, answer: ResponseTemplate) {
        let priority = self.newest.fetch_sub(1, Ordering::Relaxed);
        Mock::given(wiremock::matchers::path(path))
            .respond_with(answer)
            .with_priority(priority.max(1))
            .mount(&self.server)
            .await;
    }

    pub async fn requests(&self) -> usize {
        let requests = self.server.received_requests().await;
        requests.map_or(0, |requests| requests.len())
    }
}

pub const DESCRIPTION: &str = "/latest/download/update.json";
pub const SIGNATURE: &str = "/latest/download/update.json.sig";

/// What `update.json` says about this program.
pub fn describe(version: &str, program: &[u8]) -> String {
    let sha256 = hex(&Sha256::digest(program));
    json!({"version": version, "exe": "versetak.exe", "size": program.len(), "sha256": sha256})
        .to_string()
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The new program of an update, as the old one sees it. It runs until the test ends it or the old
/// program stops it, and runs again when it is started again.
#[derive(Clone, Default)]
pub struct NewProgram(Arc<NewProgramState>);

#[derive(Default)]
struct NewProgramState {
    ended: AtomicBool,
    stops: AtomicUsize,
    refused: AtomicBool,
    lingers: AtomicBool,
    /// Its file, if that vanishes when it is stopped.
    vanishing: Mutex<Option<PathBuf>>,
    /// When it was started last.
    started: Mutex<Option<Instant>>,
    /// What happens at the next start.
    at_start: Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

impl NewProgram {
    pub fn start(&self) -> std::io::Result<Box<dyn Started>> {
        if self.0.refused.load(Ordering::SeqCst) {
            // Access denied.
            return Err(std::io::Error::from_raw_os_error(5));
        }
        self.0.ended.store(false, Ordering::SeqCst);
        *self.0.started.lock().expect("the start") = Some(Instant::now());
        if let Some(act) = self.0.at_start.lock().expect("what happens").take() {
            act();
        }
        Ok(Box::new(self.clone()))
    }

    /// Does this in the middle of the next start, so before the old program looks at the new one
    /// for the first time.
    pub fn at_start(&self, act: impl FnOnce() + Send + 'static) {
        *self.0.at_start.lock().expect("what happens") = Some(Box::new(act));
    }

    /// How long ago it was started last. The old program begins to count only after that.
    pub fn age(&self) -> Duration {
        let started = *self.0.started.lock().expect("the start");
        started.expect("a start").elapsed()
    }

    /// From now on it cannot be started.
    pub fn refuse(&self) {
        self.0.refused.store(true, Ordering::SeqCst);
    }

    /// From now on it cannot be stopped.
    pub fn linger(&self) {
        self.0.lingers.store(true, Ordering::SeqCst);
    }

    /// Its file will be gone when it has been stopped.
    pub fn vanish_when_stopped(&self, file: PathBuf) {
        *self.0.vanishing.lock().expect("the file") = Some(file);
    }

    /// Ends it, as an antivirus does.
    pub fn end(&self) {
        self.0.ended.store(true, Ordering::SeqCst);
    }

    /// How often the old program stopped it.
    pub fn stops(&self) -> usize {
        self.0.stops.load(Ordering::SeqCst)
    }
}

impl Started for NewProgram {
    fn has_ended(&mut self) -> bool {
        self.0.ended.load(Ordering::SeqCst)
    }

    fn stop(&mut self) -> bool {
        self.0.stops.fetch_add(1, Ordering::SeqCst);
        if let Some(file) = self.0.vanishing.lock().expect("the file").take() {
            fs::remove_file(file).expect("remove");
        }
        if !self.0.lingers.load(Ordering::SeqCst) {
            self.end();
        }
        self.has_ended()
    }
}

/// One player's PC: a game folder, a folder to run in and the local application data.
pub struct Pc {
    pub dir: TempDir,
}

impl Pc {
    pub fn new() -> Pc {
        let dir = tempfile::tempdir().expect("temp dir");
        // The program makes no folder beside the game's.
        for folder in ["LIVE", "run", "local"] {
            fs::create_dir(dir.path().join(folder)).expect("folder");
        }
        let log = dir.path().join("LIVE").join("Game.log");
        fs::write(log, format!("{SHARD}\n")).expect("log");
        Pc { dir }
    }

    pub fn path(&self, name: &str) -> PathBuf {
        self.dir.path().join(name)
    }

    /// Adds an install of the game beside `LIVE`, with this shard in its log and this passphrase.
    pub fn add_channel(&self, name: &str, shard: &str, passphrase: &str) {
        fs::create_dir(self.path(name)).expect("folder");
        let line = SHARD.replace("pub_test_1", shard);
        fs::write(self.path(name).join("Game.log"), format!("{line}\n")).expect("log");
        self.set_passphrase(name, passphrase);
    }

    /// Turns telemetry on in the profile of this install.
    pub fn set_passphrase(&self, channel: &str, passphrase: &str) {
        let profile = r"USER\Client\0\Profiles\default";
        let profile = self.path(channel).join(profile);
        fs::create_dir_all(&profile).expect("profile");
        let xml = format!(
            r#"<Attributes><Attr name="GameTelemetryPassphrase" value="{passphrase}"/></Attributes>"#
        );
        fs::write(profile.join("attributes.xml"), xml).expect("attributes");
    }

    /// Makes the log of this install look as if nothing was written to it for so many hours.
    pub fn age_log(&self, channel: &str, hours: u64) {
        use std::os::windows::fs::FileTimesExt;

        let time = std::time::SystemTime::now() - Duration::from_secs(3600 * hours);
        let times = fs::FileTimes::new().set_modified(time).set_created(time);
        let log = self.path(channel).join("Game.log");
        let log = fs::OpenOptions::new().append(true).open(log).expect("log");
        log.set_times(times).expect("times");
    }

    pub fn log(&self) -> Log {
        Log::at(self.path("local").join("versetak.log"))
    }

    /// Every install on this PC.
    pub fn installs(&self) -> Installs {
        let root = self.path("");
        Installs::among(move || vec![root.clone()])
    }

    /// Appends the news of another shard to the game's log.
    pub fn change_shard(&self, name: &str) {
        self.write_log(&SHARD.replace("pub_test_1", name));
    }

    /// Appends a line to the game's log.
    pub fn write_log(&self, line: &str) {
        let log = self.path("LIVE").join("Game.log");
        let mut log = fs::OpenOptions::new().append(true).open(log).expect("log");
        writeln!(log, "{line}").expect("live line");
    }

    /// The files in a folder; none when it does not exist.
    pub fn files(&self, folder: &str) -> Vec<PathBuf> {
        fs::read_dir(self.path(folder))
            .map(|files| files.map(|f| f.expect("entry").path()).collect())
            .unwrap_or_default()
    }

    /// Runs `versetak` with all five hub addresses pointed at `hub`, telemetry at `port`, and
    /// everything it keeps in this PC's folders.
    pub fn run(&self, args: &[&str], hub: &str, port: u16) -> Agent {
        self.run_with(args, hub, port, &[])
    }

    pub fn run_with(&self, args: &[&str], hub: &str, port: u16, env: &[(&str, &Path)]) -> Agent {
        let (out, err) = (self.path("stdout.txt"), self.path("stderr.txt"));
        let mut command = self.command(args, hub, port, env);
        let child = command
            .stdout(File::create(&out).expect("stdout file"))
            .stderr(File::create(&err).expect("stderr file"))
            .spawn()
            .expect("run versetak");
        Agent { child, out, err }
    }

    /// Runs `versetak` with an stdout and an stderr that nobody reads any more.
    pub fn run_unheard(&self, args: &[&str], hub: &str, port: u16) -> Agent {
        let mut command = self.command(args, hub, port, &[]);
        let mut child = command
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("run versetak");
        drop((child.stdout.take(), child.stderr.take()));
        let nothing = self.path("nothing.txt");
        File::create(&nothing).expect("file");
        Agent {
            child,
            out: nothing.clone(),
            err: nothing,
        }
    }

    fn command(&self, args: &[&str], hub: &str, port: u16, env: &[(&str, &Path)]) -> Command {
        assert_ne!(port, vt_telemetry::PORT);
        // A release build does not read these variables and would talk to the real hub.
        if !cfg!(debug_assertions) {
            panic!("only for debug builds");
        }
        let mut command = Command::new(env!("CARGO_BIN_EXE_versetak-cli"));
        command
            .args(args)
            .current_dir(self.path("run"))
            .env("VERSETAK_HUB_API_KEY", "web-key")
            .env("VERSETAK_HUB_DATABASE_URL", hub)
            .env("VERSETAK_HUB_VIEW_URL", "http://view.test")
            .env("VERSETAK_HUB_AUTH_URL", hub)
            .env("VERSETAK_HUB_TOKEN_URL", hub)
            .env("VERSETAK_TELEMETRY_PORT", port.to_string())
            .env("VERSETAK_GAME_DIR", self.path("LIVE"))
            .env("LOCALAPPDATA", self.path("local"))
            .env_remove("VERSETAK_PASSPHRASE")
            .envs(env.iter().copied())
            .stdin(Stdio::piped())
            // Its own group, so that Ctrl+Break reaches it and not the test.
            .creation_flags(CREATE_NEW_PROCESS_GROUP);
        command
    }
}

/// The running program; killed if the test ends first.
pub struct Agent {
    child: Child,
    out: PathBuf,
    err: PathBuf,
}

impl Drop for Agent {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Agent {
    pub fn stdout(&self) -> String {
        text(&self.out)
    }

    pub fn stderr(&self) -> String {
        text(&self.err)
    }

    pub fn types(&mut self, line: &str) {
        let stdin = self.child.stdin.as_mut().expect("stdin");
        writeln!(stdin, "{line}").expect("type");
    }

    pub async fn says(&self, line: &str) {
        eventually(line, async || self.stderr().contains(line).then_some(())).await;
    }

    pub async fn exit_code(&mut self) -> i32 {
        let status = eventually("the end of the program", async || {
            self.child.try_wait().expect("status")
        })
        .await;
        status.code().expect("an exit code")
    }

    pub fn press_ctrl_break(&self) {
        // SAFETY: a plain call; the group is the child's own, made by CREATE_NEW_PROCESS_GROUP.
        let sent = unsafe { GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, self.child.id()) };
        assert_ne!(sent, 0, "Ctrl+Break: {}", std::io::Error::last_os_error());
    }

    /// Presses Ctrl+Break and waits for a clean end.
    pub async fn stop(&mut self) {
        self.press_ctrl_break();
        let pressed = Instant::now();
        assert_eq!(self.exit_code().await, 0, "{}", self.stderr());
        assert!(pressed.elapsed() < Duration::from_secs(6), "slow to leave");
    }
}

pub fn text(path: &Path) -> String {
    String::from_utf8_lossy(&fs::read(path).expect("file")).into_owned()
}

/// What the program's log says. The program has it alone while it adds a line, and Windows lets
/// nobody read it then, so this waits for its turn. Only for the log, which the program waits for
/// too: whoever writes another file in this moment would lose what they write.
pub fn log_text(path: &Path) -> String {
    let mut file = File::open(path).expect("the log");
    file.lock_shared().expect("its turn");
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).expect("its bytes");
    String::from_utf8_lossy(&bytes).into_owned()
}

pub async fn eventually<T>(what: &str, mut look: impl AsyncFnMut() -> Option<T>) -> T {
    let start = Instant::now();
    loop {
        if let Some(found) = look().await {
            return found;
        }
        assert!(start.elapsed() < GUARD, "{what} did not happen");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// A game sending 52 % health and 145 beats per minute for longer than any test runs.
pub async fn game() -> Game {
    serve(Game::builder().frames(vec![frame(); 1200])).await
}

/// The same game, which ends each connection after 15 s.
pub async fn game_that_ends() -> Game {
    serve(Game::builder().frames(vec![frame(); 150]).end_stream()).await
}

async fn serve(game: MockServerBuilder) -> Game {
    let game = game
        .interval(Duration::from_millis(100))
        .passphrase(PASS)
        .start()
        .await;
    assert_ne!(game.addr().port(), vt_telemetry::PORT);
    game
}

fn frame() -> v1::TelemetryStreamResponse {
    v1::TelemetryStreamResponse {
        game: Some(v1::GameFrame {
            state: v1::GameState::InGame as i32,
            ..Default::default()
        }),
        actor: Some(v1::ActorFrame {
            vitals: Some(v1::ActorVitals {
                health: Some(v1::Gauge {
                    current: 52.0,
                    max: 100.0,
                }),
                heart_rate: 145.2,
                ..Default::default()
            }),
            state: Some(v1::ActorState {
                player_name: "TESTPILOT".into(),
                ..Default::default()
            }),
            ..Default::default()
        }),
        ..Default::default()
    }
}

/// The balance and the crime stat of the player in [`rich_game`]: numbers that occur nowhere else.
pub const BALANCE: i64 = 987_654_321;
pub const CRIME: u32 = 77_031;

/// A game that reports everything there is, with the player at the controls of a ship.
pub async fn rich_game() -> Game {
    use v1::countermeasures::CountermeasureType;
    use v1::vehicle_annunciator::AnnunciatorState;

    let mut frame = frame();
    let game = frame.game.as_mut().expect("the game");
    game.debug = Some(v1::GameDebugInfo {
        network: Some(v1::NetworkStats {
            ping_ms: 44.0,
            ..Default::default()
        }),
        server: Some(v1::ServerPerformance {
            fps: 27.6,
            ..Default::default()
        }),
        ..Default::default()
    });
    let actor = frame.actor.as_mut().expect("the player");
    let vitals = actor.vitals.as_mut().expect("vitals");
    (vitals.pressure, vitals.gravity) = (0.26, 1.04);
    actor.environment = Some(v1::ActorEnvironment {
        external_temperature: -48.4,
        ..Default::default()
    });
    let state = actor.state.as_mut().expect("the state");
    (state.uec_balance, state.crime_stat) = (BALANCE, CRIME);
    state.locomotion = v1::ActorLocomotionState::Seated as i32;
    state.crew_role = v1::ActorCrewRole::Pilot as i32;
    state.seat_name = "Test Seat".into();
    state.operator_mode = Some(v1::ActorOperatorMode::Mining as i32);
    state.location = Some(v1::ActorLocation {
        armistice_zone: true,
        ..Default::default()
    });
    frame.vehicle = Some(v1::VehicleFrame {
        state: Some(v1::VehicleState {
            name: "Test Cutter".into(),
            shields: Some(v1::VehicleShields {
                level: 0.5,
                faces: vec![0.75, 0.25],
            }),
            flight: Some(v1::VehicleFlight {
                state: Some(v1::VehicleFlightState {
                    is_landed: true,
                    ..Default::default()
                }),
                ..Default::default()
            }),
            master_mode: Some(v1::VehicleMasterModeState {
                mode: v1::VehicleMasterMode::Scm as i32,
                spooled: true,
            }),
            annunciators: Some(v1::VehicleAnnunciator {
                shld: AnnunciatorState::MajorOn as i32,
                misl: AnnunciatorState::MinorFlashing as i32,
                ..Default::default()
            }),
            ..Default::default()
        }),
    });
    frame.weapons = Some(v1::WeaponsFrame {
        countermeasures: vec![v1::Countermeasures {
            r#type: CountermeasureType::Decoy as i32,
            amount: 22,
        }],
        ..Default::default()
    });
    serve(Game::builder().frames(vec![frame; 1200])).await
}

/// A port nothing listens on: the game is not running.
pub fn no_game() -> u16 {
    loop {
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).expect("bind");
        let port = listener.local_addr().expect("addr").port();
        if port != vt_telemetry::PORT {
            return port;
        }
    }
}
