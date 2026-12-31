//! The records' exact JSON.

use serde_json::{Value, json};
use vt_core::{
    AlarmLevel, Alarms, Contract, ContractEnd, ControlledVehicle, Countermeasures, CrewRole,
    EndedContract, Injury, Locomotion, MasterMode, OperatorMode, OutOfGame, PlayerState,
    QuantumState, Severity, Status, VehicleKind,
};
use vt_hub::{About, NoGame, RosterRecord, VitalsRecord, is_nonce};

const STATE_AT: u64 = 1_766_000_000_000;
const NOW: u64 = 1_766_000_100_000;
const DAY: u64 = 24 * 60 * 60 * 1000;

fn roster(status: &Status) -> Value {
    let record = RosterRecord::from_status(status, STATE_AT, NOW, "0.2.1", &About::default());
    serde_json::to_value(record).unwrap()
}

fn vitals(status: &Status) -> Value {
    serde_json::to_value(VitalsRecord::from_status(status)).unwrap()
}

#[test]
fn approach_only_comes_from_the_live_ship_pilot_outside_quantum() {
    let mut pilot = full();
    let vehicle = pilot.vehicle.as_mut().unwrap();
    vehicle.drop = Some(vt_core::DropReadings {
        landed: false,
        alt: Some(125),
        speed: Some(36),
        vsi: Some(-6),
        gear: Some(vt_core::Gear::Down),
        open: Some(false),
    });
    vehicle.landed = false;
    assert!(vitals(&pilot).get("drop").is_none());
    pilot.vehicle.as_mut().unwrap().quantum = QuantumState::Idle;
    assert_eq!(
        vitals(&pilot)["drop"],
        json!({"landed":false,"alt":125,"speed":36,"vsi":-6,"gear":"down","open":false})
    );
    pilot.crew_role = Some(CrewRole::Gunner);
    assert!(vitals(&pilot).get("drop").is_none());
    pilot.crew_role = Some(CrewRole::Pilot);
    pilot.seated_vehicle = Some(VehicleKind::Ground);
    assert!(vitals(&pilot).get("drop").is_none());
}

fn with_nonce(nonce: &str) -> About {
    About {
        nonce: Some(nonce.to_owned()),
        ..About::default()
    }
}

#[test]
fn the_program_s_own_fields_are_there_only_when_they_apply() {
    let about = |about: &About| {
        let record = RosterRecord::from_status(&Status::default(), 0, 0, "0.2.1", about);
        let record = serde_json::to_value(record).unwrap();
        ["gl", "ch", "id"].map(|field| record.get(field).cloned())
    };
    assert_eq!(about(&About::default()), [None, None, None]);
    for (why, text) in [
        (NoGame::Silent, "wait"),
        (NoGame::TelemetryOff, "notel"),
        (NoGame::Refused, "refused"),
        (NoGame::NotFound, "nogame"),
    ] {
        let no_game = About {
            no_game: Some(why),
            ..About::default()
        };
        assert_eq!(about(&no_game), [Some(json!(text)), None, None]);
    }
    let new = About {
        new_identity: true,
        ..About::default()
    };
    assert_eq!(about(&new), [None, None, Some(json!("new"))]);

    let longest = "x".repeat(24);
    let too_long = "x".repeat(25);
    for (name, shown) in [
        ("HOTFIX", Some("HOTFIX")),
        ("Tech-Preview_4.1 b", Some("TECH-PREVIEW_4.1 B")),
        (&longest, Some(&*longest.to_uppercase())),
        (&too_long, None),
        ("", None),
        ("LIVE (old)", None),
        ("\u{c9}SSAI", None),
        ("LIVE\n", None),
    ] {
        let channel = About {
            channel: Some(name.to_owned()),
            ..About::default()
        };
        assert_eq!(about(&channel), [None, shown.map(|s| json!(s)), None]);
    }
}

fn contract() -> Contract {
    Contract {
        id: Some("contract-1".into()),
        title: "Clear the bunker [150 REP]".into(),
        giver: Some("Invented Security".into()),
        objective: Some("Reach the lower level".into()),
        objectives_done: 3,
        objectives_total: 5,
        ends_at_ms: Some(NOW + 600_000),
    }
}

fn vehicle() -> ControlledVehicle {
    ControlledVehicle {
        name: "Anvil Valkyrie".into(),
        hull_pct: Some(92),
        shields_pct: Some(65),
        hydrogen_pct: Some(80),
        quantum_fuel_pct: Some(55),
        quantum: QuantumState::Traveling,
        quantum_destination: Some("Hurston".into()),
        quantum_eta_ms: Some(NOW + 42_000),
        landed: true,
        drop: None,
        master_mode: Some(MasterMode::Nav),
        shield_faces: vec![100, 60, 40, 60],
        countermeasures: Some(Countermeasures {
            decoys: 22,
            noise: 0,
        }),
        alarms: Alarms {
            missile: true,
            shields: AlarmLevel::Major,
            radar: AlarmLevel::Minor,
            ..Alarms::default()
        },
    }
}

fn full() -> Status {
    Status {
        handle: Some("TESTPILOT".into()),
        health_pct: Some(76),
        oxygen_pct: Some(100),
        heart_rate_bpm: Some(145),
        state: PlayerState::Up,
        locomotion: Locomotion::Seated,
        place: vec!["Stanton".into(), "microTech".into()],
        ship_channel: Some("Anvil Valkyrie : TESTPILOT".into()),
        seated_vehicle: Some(VehicleKind::Spaceship),
        shard: Some("shard_1".into()),
        in_game: true,
        crew_role: Some(CrewRole::Pilot),
        contract: Some(contract()),
        ended_contract: Some(EndedContract {
            title: "Test Haul [100 Rep]".into(),
            how: ContractEnd::Quit,
            at_ms: NOW - 30_000,
        }),
        body_temp_c: Some(36.5),
        radiation_rate: Some(0.31),
        food_pct: Some(70),
        water_pct: Some(15),
        intoxication: Some(2),
        vehicle: Some(vehicle()),
        out_of_game: None,
        operator: Some(OperatorMode::QuantumNavigation),
        seat: Some("Test Seat".into()),
        armistice: true,
        injuries: vec![Injury {
            part: "Left arm".into(),
            severity: Severity::Moderate,
            tier: 2,
            at_ms: NOW - 60_000,
        }],
        outside_temp_c: Some(-48),
        no_air: true,
        pressure_atm: Some(0.3),
        gravity_g: Some(1.1),
        server_fps: Some(28),
        ping_ms: Some(40),
    }
}

#[test]
fn a_full_status() {
    let record =
        RosterRecord::from_status(&full(), STATE_AT, NOW, "0.2.1", &with_nonce("nonce_0-1"));
    assert_eq!(
        serde_json::to_value(record).unwrap(),
        json!({
            "handle": "TESTPILOT",
            "lvl": "up",
            "hb": 4,
            "st_at": STATE_AT,
            "loco": "seated",
            "crew": "pilot",
            "place": ["Stanton", "microTech"],
            "ship": "Anvil Valkyrie : TESTPILOT",
            "veh": "spaceship",
            "shard": "shard_1",
            "ct": {
                "id": "contract-1",
                "t": "Clear the bunker [150 REP]",
                "g": "Invented Security",
                "o": "Reach the lower level",
                "n": 3,
                "m": 5,
                "end": NOW + 600_000,
            },
            "cq": {"t": "Test Haul [100 Rep]", "h": "q", "at": NOW - 30_000},
            "qt": {
                "n": "Anvil Valkyrie",
                "state": "traveling",
                "dest": "Hurston",
                "eta": NOW + 42_000,
            },
            "op": "qnav",
            "seat": "Test Seat",
            "arm": true,
            "ld": true,
            "mm": "nav",
            "inj": [{"p": "Left arm", "s": "moderate", "t": 2, "at": NOW - 60_000}],
            "jn": "nonce_0-1",
            "in_game": true,
            "ver": "0.2.1",
        })
    );
    // Compared as text: this is what goes out, and 0.31 must not turn into 0.3100000023841858.
    assert_eq!(
        serde_json::to_string(&VitalsRecord::from_status(&full())).unwrap(),
        r#"{"hp":76,"o2":100,"hr":145,"bt":36.5,"rad":0.31,"food":70,"water":15,"tox":2,"xt":-48,"air":false,"atm":0.3,"g":1.1,"hull":92,"sh":65,"sf":[100,60,40,60],"h2":80,"qf":55,"cm":{"d":22,"n":0},"al":{"m":1,"s":2,"r":1},"sv":28,"ping":40}"#
    );
}

#[test]
fn the_brief_record_has_the_slow_one_s_values() {
    const FIELDS: [&str; 12] = [
        "handle", "lvl", "hb", "st_at", "in_game", "gs", "shard", "jn", "id", "ship", "crew",
        "loco",
    ];
    let loading = Status {
        out_of_game: Some(OutOfGame::Loading),
        ..full()
    };
    for (status, new_identity, fields) in [
        (loading, true, 13),
        (full(), false, 11),
        (Status::default(), false, 5),
    ] {
        let about = About {
            new_identity,
            ..with_nonce("nonce_0-1")
        };
        let slow = RosterRecord::from_status(&status, STATE_AT, NOW, "0.2.1", &about);
        let brief = serde_json::to_value(slow.brief()).unwrap();
        let mut expected = serde_json::to_value(&slow).unwrap();
        let expected_fields = expected.as_object_mut().unwrap();
        let last = expected_fields
            .get("place")
            .and_then(|place| place.as_array()?.last().cloned());
        expected_fields.retain(|name, _| FIELDS.contains(&name.as_str()));
        expected_fields.extend(last.map(|last| ("pl".to_owned(), last)));
        assert_eq!(brief, expected);
        assert_eq!(brief.as_object().unwrap().len(), fields);
    }
}

#[test]
fn an_empty_status_sends_only_the_required_keys() {
    let required = json!({
        "handle": "?",
        "lvl": "unknown",
        "st_at": STATE_AT,
        "in_game": false,
        "ver": "0.2.1",
    });
    assert_eq!(roster(&Status::default()), required);
    assert_eq!(vitals(&Status::default()), json!({}));

    let blank = Status {
        handle: Some(String::new()),
        ship_channel: Some(String::new()),
        shard: Some(String::new()),
        contract: Some(Contract {
            title: String::new(),
            ..contract()
        }),
        vehicle: Some(ControlledVehicle {
            name: String::new(),
            ..ControlledVehicle::default()
        }),
        ..Status::default()
    };
    assert_eq!(roster(&blank), required, "a title and a name are required");
}

#[test]
fn a_contract_and_a_vehicle_with_only_what_they_need() {
    let status = Status {
        contract: Some(Contract {
            id: None,
            giver: None,
            objective: None,
            ends_at_ms: None,
            objectives_done: 120,
            objectives_total: 0,
            ..contract()
        }),
        vehicle: Some(ControlledVehicle {
            quantum: QuantumState::Off,
            quantum_destination: None,
            quantum_eta_ms: None,
            ..vehicle()
        }),
        ..Status::default()
    };
    let record = roster(&status);
    let ct = json!({"t": "Clear the bunker [150 REP]", "n": 99, "m": 0});
    assert_eq!(record["ct"], ct);
    assert_eq!(record["qt"], json!({"n": "Anvil Valkyrie", "state": "off"}));
}

#[test]
fn the_level_at_every_threshold() {
    let level = |state, health_pct| {
        let status = Status {
            state,
            health_pct,
            in_game: true,
            ..Status::default()
        };
        roster(&status)["lvl"].as_str().unwrap().to_owned()
    };
    for (health, expected) in [
        (0, "crit"),
        (19, "crit"),
        (20, "low"),
        (39, "low"),
        (40, "up"),
        (100, "up"),
    ] {
        assert_eq!(level(PlayerState::Up, Some(health)), expected, "{health}");
        assert_eq!(level(PlayerState::Unknown, Some(health)), expected);
        assert_eq!(level(PlayerState::Down, Some(health)), "down");
        assert_eq!(level(PlayerState::Dead, Some(health)), "dead");
    }
    assert_eq!(level(PlayerState::Up, None), "unknown");
    assert_eq!(level(PlayerState::Unknown, None), "unknown");
    assert_eq!(level(PlayerState::Down, None), "down");
    assert_eq!(level(PlayerState::Dead, None), "dead");
}

#[test]
fn the_health_step_at_every_edge() {
    let step = |state: &PlayerState, health_pct| {
        let status = Status {
            state: state.clone(),
            health_pct,
            in_game: true,
            ..Status::default()
        };
        roster(&status).get("hb").cloned()
    };
    for state in [
        PlayerState::Up,
        PlayerState::Down,
        PlayerState::Dead,
        PlayerState::Unknown,
    ] {
        for (health, expected) in [
            (0, 0),
            (1, 1),
            (20, 1),
            (21, 2),
            (40, 2),
            (41, 3),
            (60, 3),
            (61, 4),
            (80, 4),
            (81, 5),
            (100, 5),
            (255, 5),
        ] {
            assert_eq!(
                step(&state, Some(health)),
                Some(json!(expected)),
                "{health}"
            );
        }
        assert_eq!(step(&state, None), None, "not known");
    }
}

#[test]
fn the_level_is_unknown_out_of_the_game_whatever_came_before() {
    for state in [PlayerState::Up, PlayerState::Down, PlayerState::Dead] {
        let status = Status {
            state,
            health_pct: Some(50),
            in_game: false,
            ..full()
        };
        assert_eq!(roster(&status)["lvl"], "unknown");
        assert_eq!(roster(&status).get("hb"), None);
    }
}

#[test]
fn an_arrival_is_sent_only_when_it_is_ahead_and_within_a_day() {
    let eta = |quantum_eta_ms| {
        let status = Status {
            vehicle: Some(ControlledVehicle {
                quantum_eta_ms,
                ..vehicle()
            }),
            ..full()
        };
        roster(&status)["qt"].get("eta").and_then(Value::as_u64)
    };
    for sent in [NOW + 1, NOW + DAY] {
        assert_eq!(eta(Some(sent)), Some(sent));
    }
    for left_out in [0, NOW - 1, NOW, NOW + DAY + 1, u64::MAX] {
        assert_eq!(eta(Some(left_out)), None, "{left_out}");
    }
    assert_eq!(eta(None), None);
}

#[test]
fn only_the_pilot_speaks_for_a_vehicle() {
    for (role, speaks) in [
        (Some(CrewRole::Pilot), true),
        (None, true),
        (Some(CrewRole::Gunner), false),
        (Some(CrewRole::Crew), false),
    ] {
        let status = Status {
            crew_role: role.clone(),
            ..full()
        };
        let roster = roster(&status);
        for key in ["qt", "ld", "mm"] {
            assert_eq!(roster.get(key).is_some(), speaks, "{role:?} {key}");
        }
        assert!(roster.get("op").is_some() && roster.get("seat").is_some());
        let vitals = vitals(&status);
        for key in ["hull", "sh", "sf", "h2", "qf", "cm", "al"] {
            assert_eq!(vitals.get(key).is_some(), speaks, "{role:?} {key}");
        }
    }
}

#[test]
fn vitals_stay_within_their_limits() {
    let status = Status {
        health_pct: Some(255),
        oxygen_pct: Some(101),
        heart_rate_bpm: Some(301),
        body_temp_c: Some(140.0),
        radiation_rate: Some(2e9),
        food_pct: Some(105),
        water_pct: Some(105),
        intoxication: Some(9),
        vehicle: Some(ControlledVehicle {
            hull_pct: Some(101),
            shields_pct: Some(101),
            hydrogen_pct: Some(101),
            quantum_fuel_pct: Some(101),
            shield_faces: vec![101, 0],
            countermeasures: Some(Countermeasures {
                decoys: 1000,
                noise: 5,
            }),
            alarms: Alarms::default(),
            ..vehicle()
        }),
        outside_temp_c: Some(2001),
        pressure_atm: Some(101.0),
        gravity_g: Some(21.0),
        server_fps: Some(501),
        ping_ms: Some(5010),
        ..Status::default()
    };
    assert_eq!(
        vitals(&status),
        json!({
            "hp": 100, "o2": 100, "hr": 300, "bt": 100.0, "rad": 1_000_000.0, "food": 100,
            "water": 100, "tox": 3, "hull": 100, "sh": 100, "h2": 100, "qf": 100, "xt": 2000,
            "atm": 100.0, "g": 20.0, "sf": [100, 0], "cm": {"d": 999, "n": 5}, "sv": 500,
            "ping": 5000,
        })
    );
    let nothing = Status {
        heart_rate_bpm: Some(0),
        radiation_rate: Some(0.0),
        intoxication: Some(0),
        ..Status::default()
    };
    assert_eq!(
        vitals(&nothing),
        json!({"hr": 0}),
        "a stopped heart is not unknown; no radiation and sober are left out"
    );
}

#[test]
fn the_seat_s_modes_the_menu_and_the_master_modes_have_their_words() {
    for (mode, word) in [
        (OperatorMode::Flight, "flight"),
        (OperatorMode::Combat, "combat"),
        (OperatorMode::Turret, "turret"),
        (OperatorMode::Missile, "missile"),
        (OperatorMode::Scan, "scan"),
        (OperatorMode::Mining, "mining"),
        (OperatorMode::QuantumNavigation, "qnav"),
        (OperatorMode::Refuel, "refuel"),
        (OperatorMode::Salvage, "salvage"),
    ] {
        let status = Status {
            operator: Some(mode),
            ..Status::default()
        };
        assert_eq!(roster(&status)["op"], word);
    }
    for (out_of_game, word) in [(OutOfGame::Menu, "menu"), (OutOfGame::Loading, "load")] {
        let status = Status {
            out_of_game: Some(out_of_game),
            ..Status::default()
        };
        assert_eq!(roster(&status)["gs"], word);
    }
    for (mode, word) in [
        (MasterMode::Nav, "nav"),
        (MasterMode::Scm, "scm"),
        (MasterMode::Stealth, "stealth"),
    ] {
        let status = Status {
            vehicle: Some(ControlledVehicle {
                master_mode: Some(mode),
                landed: false,
                ..vehicle()
            }),
            ..Status::default()
        };
        assert_eq!(roster(&status)["mm"], word);
        assert_eq!(roster(&status).get("ld"), None, "flying is not said");
    }
}

#[test]
fn every_alarm_has_its_letter_and_a_level_only_where_there_are_two() {
    let alarms = |on, level| Alarms {
        missile: on,
        hit: on,
        proximity: on,
        power: level,
        weapons: level,
        thrusters: level,
        shields: level,
        cooling: level,
        quantum_drive: level,
        radar: level,
    };
    let of = |alarms| {
        let status = Status {
            vehicle: Some(ControlledVehicle {
                alarms,
                ..vehicle()
            }),
            ..Status::default()
        };
        vitals(&status).get("al").cloned()
    };
    for (level, n) in [(AlarmLevel::Minor, 1), (AlarmLevel::Major, 2)] {
        let all = json!({
            "m": 1, "h": 1, "x": 1, "p": n, "w": n, "t": n, "s": n, "c": n, "q": n, "r": n,
        });
        assert_eq!(of(alarms(true, level)), Some(all));
    }
    assert_eq!(of(alarms(false, AlarmLevel::None)), None);
}

#[test]
fn injuries_go_out_as_they_are_and_at_most_four() {
    let injury = |n: u64| Injury {
        part: format!("Part {n}"),
        severity: Severity::Minor,
        tier: 3,
        at_ms: n,
    };
    let status = Status {
        injuries: (1..=5).map(injury).collect(),
        ..Status::default()
    };
    let sent = |n: u64| json!({"p": format!("Part {n}"), "s": "minor", "t": 3, "at": n});
    let expected: Vec<_> = (1..=4).map(sent).collect();
    assert_eq!(roster(&status)["inj"], json!(expected));
    let severe = Injury {
        severity: Severity::Severe,
        ..injury(1)
    };
    let nameless = Injury {
        part: "\n".into(),
        ..injury(2)
    };
    let status = Status {
        injuries: vec![nameless, severe],
        ..Status::default()
    };
    let expected = json!([{"p": "Part 1", "s": "severe", "t": 3, "at": 1}]);
    assert_eq!(roster(&status)["inj"], expected);
}

#[test]
fn a_seat_and_a_body_part_are_cleaned() {
    let of = |text: &str| {
        let status = Status {
            seat: Some(text.to_owned()),
            injuries: vec![Injury {
                part: text.to_owned(),
                severity: Severity::Minor,
                tier: 1,
                at_ms: 1,
            }],
            ..Status::default()
        };
        let record = roster(&status);
        let part = record.pointer("/inj/0/p").cloned();
        (record.get("seat").cloned(), part)
    };
    let same = |text: &str| (Some(json!(text)), Some(json!(text)));
    assert_eq!(of(" Pilot\u{1b}\u{9b} Seat\n"), same("Pilot Seat"));
    assert_eq!(of("\t \u{7f}"), (None, None));
    // No space is left where the text was cut.
    let long = format!("{} {}", "x".repeat(23), "y".repeat(40));
    let (seat, part) = of(&long);
    assert_eq!(seat, Some(json!(long[..32])));
    assert_eq!(part, Some(json!("x".repeat(23))));
}

/// Every text at `text`.
fn wordy(text: &str) -> Status {
    let some = || Some(text.to_owned());
    Status {
        handle: some(),
        ship_channel: some(),
        shard: some(),
        place: vec![text.to_owned(); 10],
        contract: Some(Contract {
            id: some(),
            title: text.to_owned(),
            giver: some(),
            objective: some(),
            ..contract()
        }),
        vehicle: Some(ControlledVehicle {
            name: text.to_owned(),
            quantum_destination: some(),
            ..vehicle()
        }),
        ..Status::default()
    }
}

/// Where each text is, and its limit.
const TEXTS: [(&str, usize); 11] = [
    ("/handle", 40),
    ("/ship", 120),
    ("/shard", 80),
    ("/place/0", 80),
    ("/place/7", 80),
    ("/ct/id", 80),
    ("/ct/t", 100),
    ("/ct/g", 80),
    ("/ct/o", 160),
    ("/qt/n", 80),
    ("/qt/dest", 80),
];

#[test]
fn every_text_is_cut_to_its_limit_in_utf16_units() {
    let accents = roster(&wordy(&"\u{e9}".repeat(300)));
    for (at, limit) in TEXTS {
        let text = accents.pointer(at).expect(at);
        assert_eq!(text, &"\u{e9}".repeat(limit), "{at}");
    }
    // Two units each, after one `A`, so an odd one would be split at every limit.
    let rockets = roster(&wordy(&format!("A{}", "\u{1F680}".repeat(300))));
    for (at, limit) in TEXTS {
        let text = rockets.pointer(at).expect(at);
        let expected = format!("A{}", "\u{1F680}".repeat((limit - 1) / 2));
        assert_eq!(text, &expected, "{at}");
    }
    let record =
        RosterRecord::from_status(&Status::default(), 0, 0, &"9".repeat(21), &About::default());
    assert_eq!(serde_json::to_value(record).unwrap()["ver"], "9".repeat(20));
}

#[test]
fn place_keeps_the_eight_outermost_names() {
    let names: Vec<String> = (0..10).map(|n| format!("P{n}")).collect();
    let status = Status {
        place: names.clone(),
        ..Status::default()
    };
    assert_eq!(roster(&status)["place"], json!(names[..8]));
}

#[test]
fn only_a_board_link_carries_its_claim_key_on_the_slow_record() {
    let slow = |nonce| {
        let record =
            RosterRecord::from_status(&Status::default(), 0, 0, "0.2.10", &with_nonce(nonce));
        serde_json::to_value(record).unwrap()
    };
    assert_eq!(
        slow("c-1234567890ABCDEF")["jk"],
        "br48T_fIsL4xprZ5h-LwzGZT6VAod8kr"
    );
    assert!(slow("nonce_0-1").get("jk").is_none());
    assert!(slow("c-1234567890ABCDE_").get("jk").is_none());
}

#[test]
fn a_nonce_is_eight_to_thirty_two_plain_characters() {
    let longest = "a".repeat(32);
    for good in ["abcdEF09", "a_b-c_d-", &longest] {
        assert!(is_nonce(good), "{good}");
    }
    let too_long = "a".repeat(33);
    for bad in [
        "",
        "abcdefg",
        &too_long,
        "abcd efgh",
        "abcdefg\u{e9}",
        "abcd/efgh",
    ] {
        assert!(!is_nonce(bad), "{bad}");
        let record = RosterRecord::from_status(&Status::default(), 0, 0, "0.2.1", &with_nonce(bad));
        assert_eq!(serde_json::to_value(record).unwrap().get("jn"), None);
    }
}

/// The contract's name, giver and objective in the record when the game says `text` for each.
fn contract_texts(text: &str) -> [Option<String>; 3] {
    let texts = |title: &str| {
        let status = Status {
            contract: Some(Contract {
                title: title.into(),
                giver: Some(text.into()),
                objective: Some(text.into()),
                ..contract()
            }),
            ..Status::default()
        };
        let record = roster(&status);
        ["t", "g", "o"].map(|key| record["ct"][key].as_str().map(str::to_owned))
    };
    // Without a name there is no contract at all, so the other two are looked at beside another.
    let [name, ..] = texts(text);
    let [_, giver, objective] = texts("Another");
    [name, giver, objective]
}

#[test]
fn placeholders_that_the_game_left_unfilled_are_taken_out_of_a_contract_s_texts() {
    for (text, shown) in [
        (
            "Find Remaining Data Packets %ls",
            "Find Remaining Data Packets",
        ),
        ("Bring %ls to the depot", "Bring to the depot"),
        ("Bring %s to %ls.", "Bring to."),
        ("Destroy %d , then %s : return", "Destroy, then: return"),
        ("Data Packets: %d/%d", "Data Packets"),
        ("Data Packets (%d/%d)", "Data Packets"),
        ("Search the wreck - %ls", "Search the wreck"),
        ("%ls: Search the wreck", "Search the wreck"),
        ("Travel %dkm", "Travel"),
        ("Travel %dkm to the site", "Travel to the site"),
        ("Within %.1fkm of it", "Within of it"),
        ("Wait %ds", "Wait"),
        ("Wait %1$ds, then %02dm.", "Wait, then."),
        ("Travel %d km", "Travel km"),
        ("收集%d个数据包", "收集个数据包"),
        ("Find the %lss", "Find the s"),
        ("Deliver 50%done", "Deliver 50%done"),
        ("Collect 50% of %ls", "Collect 50% of"),
        ("Bay 4 %s", "Bay 4"),
    ] {
        let shown = Some(shown.to_owned());
        assert_eq!(
            contract_texts(text),
            [(); 3].map(|()| shown.clone()),
            "{text}"
        );
    }
    for kind in [
        "%ls", "%s", "%S", "%d", "%i", "%u", "%f", "%1$s", "%2$ls", "%02d", "%.1f", "%5.2f",
        "%-8s", "%lu",
    ] {
        let text = format!("Find {kind} now");
        let shown = Some("Find now".to_owned());
        assert_eq!(
            contract_texts(&text),
            [(); 3].map(|()| shown.clone()),
            "{kind}"
        );
        for only in [
            kind.to_owned(),
            format!(" {kind}. "),
            format!("{kind} - {kind}"),
        ] {
            assert_eq!(contract_texts(&only), [None, None, None], "{only}");
        }
    }
}

#[test]
fn a_percent_sign_that_stands_for_itself_stays() {
    for text in [
        "50% of the cargo",
        "100 %",
        "Fill it to 100%",
        "Deliver 50% stims, 20% food",
        "At 5%: leave",
        "100%.",
        "50%safe",
        "100%% done",
        "Untouched  spaces , and an end -",
    ] {
        let same = Some(text.to_owned());
        assert_eq!(
            contract_texts(text),
            [(); 3].map(|()| same.clone()),
            "{text}"
        );
    }
}

#[test]
fn a_quit_or_failed_contract_is_only_in_the_slow_record_and_cleaned_like_the_tracked_one() {
    let with = |title: &str, how| Status {
        ended_contract: Some(EndedContract {
            title: title.into(),
            how,
            at_ms: 1_766_000_050_000,
        }),
        ..Status::default()
    };
    let quit = with("Test Haul", ContractEnd::Quit);
    let slow = RosterRecord::from_status(&quit, STATE_AT, NOW, "0.2.1", &About::default());
    assert_eq!(serde_json::to_value(slow.brief()).unwrap().get("cq"), None);
    assert_eq!(vitals(&quit), json!({}));
    let text = serde_json::to_string(&slow).unwrap();
    let cq = r#""cq":{"t":"Test Haul","h":"q","at":1766000050000}"#;
    assert!(text.contains(cq), "{text}");
    let failed = roster(&with("Test Haul", ContractEnd::Failed));
    assert_eq!(failed["cq"]["h"], "f");

    let long = "\u{1F680}".repeat(300);
    for title in ["Find Data Packets %ls", "Data Packets (%d/%d)", &long] {
        let [tracked, ..] = contract_texts(title);
        let ended = roster(&with(title, ContractEnd::Quit));
        assert_eq!(ended["cq"]["t"].as_str(), tracked.as_deref(), "{title}");
    }
    for nothing in ["", "%ls"] {
        assert_eq!(roster(&with(nothing, ContractEnd::Quit)).get("cq"), None);
    }
}

#[test]
fn a_placeholder_is_taken_out_before_the_text_is_cut() {
    let name = "x".repeat(97);
    let [shown, ..] = contract_texts(&format!("{name} %ls ab"));
    assert_eq!(shown, Some(format!("{name} ab")));
}
