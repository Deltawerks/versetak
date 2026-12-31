//! The contract that the player last quit or failed, as the game's log tells it.

use vt_core::{ContractEnd, EndedContract, Input, LogEvent, Reducer, TelemetryFrame};

fn title(id: &str, title: &str) -> Input {
    Input::Log(LogEvent::ContractTitle {
        id: id.into(),
        title: title.into(),
    })
}

fn end(id: &str, player: &str, how: ContractEnd) -> Input {
    Input::Log(LogEvent::ContractEnded {
        id: id.into(),
        player: player.into(),
        how,
    })
}

fn quit(id: &str) -> Input {
    end(id, "TESTPILOT", ContractEnd::Quit)
}

fn frame(handle: Option<&str>) -> Input {
    Input::Telemetry(TelemetryFrame {
        in_game: true,
        handle: handle.map(str::to_owned),
        ..TelemetryFrame::default()
    })
}

fn ended(r: &Reducer) -> Option<(&str, ContractEnd, u64)> {
    let contract = r.status().ended_contract.as_ref();
    contract.map(|c| (c.title.as_str(), c.how, c.at_ms))
}

#[test]
fn a_contract_that_was_quit_has_its_title_and_time_and_a_newer_one_replaces_it() {
    let mut r = Reducer::new();
    assert_eq!(r.apply(1, title("a", "Test Haul")), None);
    r.apply(2, title("b", "Test Hunt"));
    let status = r.apply(5_000, quit("a")).expect("a change");
    assert_eq!(
        status.ended_contract,
        Some(EndedContract {
            title: "Test Haul".into(),
            how: ContractEnd::Quit,
            at_ms: 5_000,
        })
    );
    r.apply(6_000, end("b", "TESTPILOT", ContractEnd::Failed));
    assert_eq!(ended(&r), Some(("Test Hunt", ContractEnd::Failed, 6_000)));
}

#[test]
fn an_unknown_title_and_one_with_an_unfilled_name_change_nothing() {
    let mut r = Reducer::new();
    r.apply(1, title("a", "Hunt Down ~mission(TargetName)"));
    r.apply(2, title("b", "Test Haul"));
    assert_eq!(r.apply(3, quit("a")), None);
    assert_eq!(r.apply(4, quit("unknown")), None);
    r.apply(5, quit("b"));
    assert_eq!(r.apply(6, quit("a")), None, "the one before stays");
}

#[test]
fn a_whole_title_is_not_replaced_by_one_with_an_unfilled_name() {
    for told in [
        ["Hunt Down TESTTARGET", "Hunt Down ~mission(TargetName)"],
        ["Hunt Down ~mission(TargetName)", "Hunt Down TESTTARGET"],
    ] {
        let mut r = Reducer::new();
        for name in told {
            r.apply(1, title("a", name));
        }
        r.apply(2, quit("a"));
        let whole = Some(("Hunt Down TESTTARGET", ContractEnd::Quit, 2));
        assert_eq!(ended(&r), whole, "{told:?}");
    }
}

#[test]
fn an_end_from_before_the_handle_was_known_stays_when_another_handle_is_learned() {
    let mut r = Reducer::new();
    r.apply(1, title("a", "Test Haul"));
    r.apply(2, title("b", "Test Hunt"));
    r.apply(3, end("a", "WINGMATE", ContractEnd::Quit));
    r.apply(4, frame(Some("TESTPILOT")));
    let taken = Some(("Test Haul", ContractEnd::Quit, 3));
    assert_eq!(ended(&r), taken, "it is not looked at again");
    r.apply(5, end("b", "WINGMATE", ContractEnd::Quit));
    assert_eq!(ended(&r), taken, "from now on the handle counts");
}

#[test]
fn only_this_player_s_own_end_counts_once_the_handle_is_known() {
    for known in [
        frame(Some("TestPilot")),
        Input::Log(LogEvent::Handle("TestPilot".into())),
    ] {
        let mut r = Reducer::new();
        r.apply(1, known);
        r.apply(2, title("a", "Test Haul"));
        assert_eq!(r.apply(3, end("a", "WINGMATE", ContractEnd::Quit)), None);
        assert!(r.apply(4, quit("a")).is_some(), "whatever the case");
    }
}

#[test]
fn the_titles_of_the_newest_64_missions_are_kept() {
    let mut r = Reducer::new();
    for n in 0..64 {
        r.apply(n, title(&n.to_string(), &format!("Test {n}")));
    }
    // Told again, a mission is one of the newest and takes no second place.
    r.apply(64, title("0", "Test again"));
    r.apply(65, title("64", "Test 64"));
    assert_eq!(r.apply(66, quit("1")), None, "the oldest is gone");
    for (id, name) in [("0", "Test again"), ("2", "Test 2"), ("64", "Test 64")] {
        r.apply(67, quit(id));
        assert_eq!(ended(&r), Some((name, ContractEnd::Quit, 67)));
    }
}

#[test]
fn it_and_the_titles_outlast_a_lost_connection_but_not_a_restarted_game() {
    let mut r = Reducer::new();
    r.apply(1, frame(Some("TESTPILOT")));
    r.apply(2, title("a", "Test Haul"));
    r.apply(3, title("b", "Test Hunt"));
    r.apply(4, quit("a"));
    let kept = Some(("Test Haul", ContractEnd::Quit, 4));
    r.apply(5, Input::TelemetryLost);
    assert_eq!(ended(&r), kept);
    // The menu first, then the game.
    r.apply(6, Input::Telemetry(TelemetryFrame::default()));
    r.apply(7, frame(None));
    r.tick(100_000_000);
    assert_eq!(ended(&r), kept);
    r.apply(8, quit("b"));
    assert_eq!(ended(&r), Some(("Test Hunt", ContractEnd::Quit, 8)));

    r.apply(9, Input::LogReset);
    assert_eq!(ended(&r), None);
    assert_eq!(r.apply(10, quit("a")), None, "the titles are gone too");
}
