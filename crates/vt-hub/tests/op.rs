//! The units a new op gets.

use std::collections::BTreeSet;

use vt_hub::{Assign, Lead, OpPlan, Role, Shape, UnitKind};

fn squads(plan: &OpPlan) -> Vec<(String, String, Option<String>, u8)> {
    let number = |id: &str| id[1..].parse::<u8>().unwrap();
    let mut squads: Vec<_> = plan
        .units
        .iter()
        .filter(|(_, unit)| unit.kind == UnitKind::Squad)
        .map(|(id, u)| (id.clone(), u.name.clone(), u.parent.clone(), u.order))
        .collect();
    squads.sort_by_key(|(id, ..)| number(id));
    squads
}

#[test]
fn a_squad_op_is_one_squad_without_a_platoon() {
    let plan = OpPlan::new(Shape::Squad, None, None, Some("  night run ")).unwrap();
    assert_eq!(plan.name.as_deref(), Some("NIGHT RUN"));
    assert_eq!(squads(&plan), [("s1".into(), "ALPHA".into(), None, 0)]);
    assert_eq!(plan.units.len(), 1);
}

#[test]
fn a_platoon_op_has_one_platoon_and_three_squads_unless_told() {
    let plan = OpPlan::new(Shape::Platoon, None, None, None).unwrap();
    assert_eq!(plan.name, None);
    assert_eq!(plan.units["p1"].name, "1ST PLATOON");
    assert_eq!(plan.units["p1"].kind, UnitKind::Platoon);
    let names: Vec<_> = squads(&plan)
        .into_iter()
        .map(|(_, name, ..)| name)
        .collect();
    assert_eq!(names, ["ALPHA", "BRAVO", "CHARLIE"]);
    let largest = OpPlan::new(Shape::Platoon, None, Some(8), None).unwrap();
    assert_eq!(squads(&largest).len(), 8);
}

#[test]
fn a_company_names_its_squads_across_the_platoons() {
    let plan = OpPlan::new(Shape::Company, None, None, None).unwrap();
    assert_eq!(plan.units.len(), 2 + 6);
    let last = ("s6".into(), "FOXTROT".into(), Some("p2".into()), 2);
    assert_eq!(squads(&plan)[5], last);

    let largest = OpPlan::new(Shape::Company, Some(6), Some(8), None).unwrap();
    assert_eq!(largest.units.len(), 6 + 48);
    assert_eq!(largest.units["p6"].name, "6TH PLATOON");
    assert_eq!(largest.units["p6"].order, 5);
    let last = ("s48".into(), "SQUAD 48".into(), Some("p6".into()), 7);
    assert_eq!(squads(&largest)[47], last);
}

#[test]
fn squads_after_the_alphabet_are_numbered() {
    let largest = OpPlan::new(Shape::Company, Some(6), Some(8), None).unwrap();
    let name = |id: &str| largest.units[id].name.as_str();
    assert_eq!(name("s16"), "PAPA");
    assert_eq!(name("s17"), "QUEBEC");
    assert_eq!(name("s26"), "ZULU");
    assert_eq!(name("s27"), "SQUAD 27");
    let names: BTreeSet<_> = largest.units.values().map(|unit| &unit.name).collect();
    assert_eq!(names.len(), largest.units.len(), "no name twice");
}

#[test]
fn counts_the_shape_does_not_have_are_refused() {
    for (shape, platoons, squads) in [
        (Shape::Squad, Some(2), None),
        (Shape::Squad, None, Some(2)),
        (Shape::Platoon, Some(2), None),
        (Shape::Platoon, None, Some(1)),
        (Shape::Platoon, None, Some(9)),
        (Shape::Company, Some(1), None),
        (Shape::Company, Some(7), None),
        (Shape::Company, None, Some(1)),
        (Shape::Company, Some(6), Some(9)),
    ] {
        assert!(OpPlan::new(shape, platoons, squads, None).is_err());
    }
}

#[test]
fn an_op_name_is_cut_to_forty_units_and_a_blank_one_is_none() {
    let plan = |name: &str| OpPlan::new(Shape::Squad, None, None, Some(name)).unwrap();
    let long = "a".repeat(50);
    assert_eq!(plan(&long).name, Some("A".repeat(40)));
    assert_eq!(plan("  ").name, None);
}

#[test]
fn an_assignment_knows_when_it_says_nothing() {
    assert!(Assign::default().is_empty());
    let lead = Assign {
        lead: Some(Lead::Company),
        ..Assign::default()
    };
    assert!(!lead.is_empty());
}

#[test]
fn each_of_the_eleven_roles_is_written_as_its_value() {
    let roles = [
        (Role::Member, "member"),
        (Role::Medic, "medic"),
        (Role::Marine, "marine"),
        (Role::Heavy, "heavy"),
        (Role::Sniper, "sniper"),
        (Role::Pilot, "pilot"),
        (Role::Copilot, "copilot"),
        (Role::Gunner, "gunner"),
        (Role::Engineer, "engineer"),
        (Role::Miner, "miner"),
        (Role::Salvager, "salvager"),
    ];
    for (role, value) in roles {
        let assign = Assign {
            role: Some(role),
            ..Assign::default()
        };
        assert_eq!(
            serde_json::to_value(&assign).unwrap(),
            serde_json::json!({ "role": value })
        );
    }
}

#[test]
fn each_lead_is_written_as_its_value() {
    let leads = [
        (Lead::Squad, "squad"),
        (Lead::Platoon, "platoon"),
        (Lead::Company, "company"),
    ];
    for (lead, value) in leads {
        let assign = Assign {
            lead: Some(lead),
            ..Assign::default()
        };
        assert_eq!(
            serde_json::to_value(&assign).unwrap(),
            serde_json::json!({ "lead": value })
        );
    }
}
