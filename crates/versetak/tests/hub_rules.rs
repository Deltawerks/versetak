//! The hub's rules file against the stand-in that the other tests upload to.

mod support;

use std::collections::BTreeSet;

use serde_json::{Value, json};
use support::rules::{self, BRIEF, Check, LOG, ROSTER, VITALS};
use support::{CODE, Hub};

fn rules_file() -> Value {
    let text = include_str!("../../../database.rules.json");
    serde_json::from_str(text).expect("the rules are JSON")
}

#[test]
fn the_rules_allow_the_very_fields_that_the_stand_in_allows() {
    let rules = rules_file();
    for (record, known) in [("roster", &ROSTER[..]), ("vitals", &VITALS[..])] {
        let fields = &rules["rules"]["ops"]["$code"][record]["$uid"];
        let fields = fields.as_object().expect("the record's fields");
        let allowed: BTreeSet<&str> = fields
            .keys()
            .map(String::as_str)
            .filter(|key| !key.starts_with(['.', '$']))
            .collect();
        let names = |known: &[(&'static str, Check)]| -> BTreeSet<&str> {
            known
                .iter()
                .map(|(name, _)| *name)
                .chain(["seen"])
                .collect()
        };
        assert_eq!(allowed, names(known), "{record}");
        assert_eq!(fields["$other"][".validate"], false, "{record}");
    }
}

/// Its fields are copies of the slow record's, so a value that one takes the other takes too. `pl` is
/// one name of `place`.
#[test]
fn the_brief_record_has_the_rules_of_the_slow_one_for_each_of_its_fields() {
    let rules = rules_file();
    let op = &rules["rules"]["ops"]["$code"];
    let (slow, brief) = (&op["roster"]["$uid"], &op["brief"]["$uid"]);
    let named = brief.as_object().expect("the record's fields").keys();
    let expected = BRIEF
        .into_iter()
        .chain(["pl", "seen", ".write", ".validate", "$other"]);
    assert_eq!(
        named.map(String::as_str).collect::<BTreeSet<_>>(),
        expected.collect()
    );
    let name_of_place = slow["place"]["$i"][".validate"].as_str().expect("a rule");
    let name_of_place = name_of_place.strip_prefix("$i.matches(/^[0-7]$/) && ");
    assert_eq!(
        brief["pl"],
        json!({".validate": name_of_place.expect("the number first")})
    );
    let copies = brief.as_object().expect("the record's fields").iter();
    for (name, rule) in copies.filter(|(name, _)| !["pl", ".write"].contains(&name.as_str())) {
        assert_eq!(Some(rule), slow.get(name), "{name}");
    }
}

/// A slow record can go without the brief one, as programs from before that record leave. Everybody
/// else only removes a status, and only once the player has not renewed it for a day.
#[test]
fn the_rules_take_a_brief_record_only_beside_a_slow_one() {
    let rules = rules_file();
    let op = &rules["rules"]["ops"]["$code"];
    let write = |record: &str| op[record]["$uid"][".write"].as_str().expect("a rule");
    assert_eq!(write("brief"), write("vitals"));
    let in_op = "auth != null && root.child('ops').child($code).child('meta').exists()";
    let beside_slow = "(!newData.exists() || \
                       newData.parent().parent().child('roster').child($uid).exists())";
    let day_old = "data.child('seen').isNumber() && data.child('seen').val() < now - 86400000";
    let slow = "root.child('ops').child($code).child('roster').child($uid)";
    let slow_gone_or_old =
        format!("(!{slow}.exists() || {slow}.child('seen').val() < now - 86400000)");
    assert_eq!(
        write("roster"),
        format!("{in_op} && (auth.uid === $uid || (!newData.exists() && {day_old}))")
    );
    assert_eq!(
        write("brief"),
        format!(
            "{in_op} && ((auth.uid === $uid && {beside_slow}) || (!newData.exists() && \
             (!data.exists() || ({day_old})) && {slow_gone_or_old}))"
        )
    );
}

#[test]
fn the_rules_allow_the_very_fields_of_a_usage_record_that_the_stand_in_knows() {
    let rules = rules_file();
    let fields = &rules["rules"]["log"]["$sid"];
    let allowed = fields.as_object().expect("the record's fields").keys();
    let allowed: BTreeSet<&str> = allowed
        .map(String::as_str)
        .filter(|key| !key.starts_with(['.', '$']))
        .collect();
    assert_eq!(allowed, LOG.iter().map(|(name, _)| *name).collect());
    assert_eq!(fields["$other"][".validate"], false);
}

#[test]
fn the_health_step_is_a_whole_number_from_0_to_5() {
    let rules = rules_file();
    assert_eq!(
        rules["rules"]["ops"]["$code"]["roster"]["$uid"]["hb"][".validate"],
        "newData.isNumber() && newData.val() % 1 === 0 && newData.val() >= 0 && \
         newData.val() <= 5 && newData.getPriority() === null"
    );
    let taken = |hb: Value| rules::roster(&json!({"handle": "X", "lvl": "up", "hb": hb})).is_ok();
    assert!((0..=5).all(|step| taken(json!(step))));
    for refused in [json!(6), json!(-1), json!(2.5), json!("3")] {
        assert!(!taken(refused.clone()), "{refused}");
    }
}

/// The stand-in takes a `PATCH` as the real hub does.
#[tokio::test]
async fn a_patch_replaces_and_removes_the_fields_it_names_and_keeps_the_rest() {
    let hub = Hub::with_op().await;
    let write = |verb: &str, part: &str, mut body: Value| {
        body["seen"] = json!({".sv": "timestamp"});
        let path = format!("/ops/{CODE}/{part}/uid1.json");
        hub.data().answer("uid1", verb, &path, &body).0
    };
    let slow = || hub.op(CODE).expect("the op").roster["uid1"].clone();
    let fast = || hub.op(CODE).expect("the op").vitals["uid1"].clone();

    let missing = "there is no record to change";
    assert_eq!(write("PATCH", "roster", json!({"hb": 3})), 401, "{missing}");
    assert_eq!(write("PATCH", "vitals", json!({"hp": 3})), 401, "{missing}");

    let record = json!({"handle": "X", "lvl": "up", "ship": "A", "place": ["A", "B", "C"]});
    assert_eq!(write("PUT", "roster", record.clone()), 200);
    assert_eq!(write("PATCH", "roster", json!({})), 200, "a heartbeat");
    assert_eq!(slow(), record);
    let change = json!({"lvl": "low", "ship": null, "hb": 2, "place": ["D"]});
    assert_eq!(write("PATCH", "roster", change), 200);
    let record = json!({"handle": "X", "lvl": "low", "hb": 2, "place": ["D"]});
    assert_eq!(slow(), record);
    for refused in [
        json!({"handle": null}),
        json!({"lvl": null, "hb": 1}),
        json!({"hb": 6}),
        json!({"other": 1}),
    ] {
        assert_eq!(write("PATCH", "roster", refused.clone()), 401, "{refused}");
        assert_eq!(slow(), record);
    }

    assert_eq!(write("PUT", "vitals", json!({"hp": 9, "sf": [1, 2]})), 200);
    let change = json!({"hp": null, "o2": 5, "sf": [3]});
    assert_eq!(write("PATCH", "vitals", change), 200);
    assert_eq!(fast(), json!({"o2": 5, "sf": [3]}));
}

/// The ids that a new op gets (`OpPlan`) are the ones the rules take.
#[test]
fn the_rules_take_six_platoons_and_forty_eight_squads() {
    const PLATOON: &str = "matches(/^p[1-6]$/)";
    const SQUAD: &str = "matches(/^s([1-9]|[1-3][0-9]|4[0-8])$/)";
    let rules = rules_file();
    let op = &rules["rules"]["ops"]["$code"];
    let units = &op["units"]["$id"];
    for (what, node, platoon, squad) in [
        ("kind", &units["kind"], 1, 1),
        ("parent", &units["parent"], 1, 1),
        ("assigned unit", &op["assign"]["$uid"]["unit"], 0, 1),
    ] {
        let rule = node[".validate"].as_str().expect("a rule");
        let count = |pattern| rule.matches(pattern).count();
        assert_eq!(count(PLATOON), platoon, "{what}");
        assert_eq!(count(SQUAD), squad, "{what}");
        assert_eq!(count("matches("), platoon + squad, "{what}");
    }
}

/// Every value is checked for a priority, which would be a way to store any text.
#[test]
fn no_part_of_a_record_takes_a_priority() {
    fn check(path: &str, node: &Value) {
        let Some(node) = node.as_object() else { return };
        if let Some(rule) = node.get(".validate").and_then(Value::as_str) {
            assert!(rule.contains("newData.getPriority() === null"), "{path}");
        }
        for (key, child) in node.iter().filter(|(key, _)| !key.starts_with('.')) {
            check(&format!("{path}/{key}"), child);
        }
    }
    check("", &rules_file()["rules"]);
}
