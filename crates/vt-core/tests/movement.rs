use vt_core::input::{Input, LogEvent, TelemetryFrame};
use vt_core::model::{Locomotion, VehicleKind};
use vt_core::reducer::{LOCOMOTION_DEBOUNCE_MS, Reducer, STALE_CHANNEL_MS};

const CHANNEL: &str = "Aegis Sabre Firebird : WINGMATE";

fn frame(locomotion: Locomotion) -> TelemetryFrame {
    TelemetryFrame {
        in_game: true,
        handle: Some("TESTPILOT".to_string()),
        health: None,
        oxygen: None,
        heart_rate_bpm: None,
        locomotion,
        place: Vec::new(),
        vehicle: None,
        events: Vec::new(),
        ..TelemetryFrame::default()
    }
}

fn at(locomotion: Locomotion, place: &[&str]) -> TelemetryFrame {
    TelemetryFrame {
        place: place.iter().map(|p| p.to_string()).collect(),
        ..frame(locomotion)
    }
}

fn seated(vehicle: Option<VehicleKind>) -> TelemetryFrame {
    TelemetryFrame {
        vehicle,
        ..frame(Locomotion::Seated)
    }
}

fn tel(f: TelemetryFrame) -> Input {
    Input::Telemetry(f)
}

fn log(e: LogEvent) -> Input {
    Input::Log(e)
}

const SHIP: &[&str] = &["Stanton", "Sabre Firebird"];
const ELSEWHERE: &[&str] = &["Stanton", "Port Olisar"];

#[test]
fn seated_applies_immediately_with_vehicle_kind() {
    let mut r = Reducer::new();
    r.apply(0, tel(frame(Locomotion::OnFoot)));
    let s = r
        .apply(10, tel(seated(Some(VehicleKind::Spaceship))))
        .unwrap();
    assert_eq!(s.locomotion, Locomotion::Seated);
    assert_eq!(s.seated_vehicle, Some(VehicleKind::Spaceship));
}

#[test]
fn leaving_seat_clears_vehicle_kind() {
    let mut r = Reducer::new();
    r.apply(0, tel(seated(Some(VehicleKind::Ground))));
    let s = r.apply(10, tel(frame(Locomotion::OnFoot))).unwrap();
    assert_eq!(s.locomotion, Locomotion::OnFoot);
    assert_eq!(s.seated_vehicle, None);
}

#[test]
fn seated_vehicle_follows_frame_while_seated() {
    let mut r = Reducer::new();
    r.apply(0, tel(seated(None)));
    assert_eq!(r.status().seated_vehicle, None);
    let s = r
        .apply(10, tel(seated(Some(VehicleKind::Gravlev))))
        .unwrap();
    assert_eq!(s.seated_vehicle, Some(VehicleKind::Gravlev));
}

#[test]
fn eva_flicker_under_1500ms_is_ignored() {
    let mut r = Reducer::new();
    r.apply(0, tel(frame(Locomotion::OnFoot)));
    assert_eq!(r.apply(0, tel(frame(Locomotion::Eva))), None);
    assert_eq!(r.apply(800, tel(frame(Locomotion::OnFoot))), None);
    assert_eq!(r.status().locomotion, Locomotion::OnFoot);
    // The cancelled change never applies later.
    assert_eq!(r.tick(800 + LOCOMOTION_DEBOUNCE_MS), None);
    assert_eq!(r.status().locomotion, Locomotion::OnFoot);
}

#[test]
fn eva_held_1500ms_applies() {
    let mut r = Reducer::new();
    r.apply(0, tel(frame(Locomotion::OnFoot)));
    assert_eq!(r.apply(100, tel(frame(Locomotion::Eva))), None);
    assert_eq!(r.apply(1_000, tel(frame(Locomotion::Eva))), None);
    let s = r
        .apply(100 + LOCOMOTION_DEBOUNCE_MS, tel(frame(Locomotion::Eva)))
        .unwrap();
    assert_eq!(s.locomotion, Locomotion::Eva);
}

#[test]
fn eva_held_applies_on_tick() {
    let mut r = Reducer::new();
    r.apply(0, tel(frame(Locomotion::OnFoot)));
    r.apply(100, tel(frame(Locomotion::Eva)));
    assert_eq!(r.tick(100 + LOCOMOTION_DEBOUNCE_MS - 1), None);
    let s = r.tick(100 + LOCOMOTION_DEBOUNCE_MS).unwrap();
    assert_eq!(s.locomotion, Locomotion::Eva);
}

#[test]
fn join_sets_channel() {
    let mut r = Reducer::new();
    let s = r
        .apply(0, log(LogEvent::ChannelJoined(CHANNEL.to_string())))
        .unwrap();
    assert_eq!(s.ship_channel.as_deref(), Some(CHANNEL));
}

#[test]
fn leave_of_same_channel_clears() {
    let mut r = Reducer::new();
    r.apply(0, log(LogEvent::ChannelJoined(CHANNEL.to_string())));
    let s = r
        .apply(10, log(LogEvent::ChannelLeft(CHANNEL.to_string())))
        .unwrap();
    assert_eq!(s.ship_channel, None);
}

#[test]
fn leave_of_other_channel_is_ignored() {
    let mut r = Reducer::new();
    r.apply(0, log(LogEvent::ChannelJoined(CHANNEL.to_string())));
    let other = "Drake Cutlass Black : TESTPILOT".to_string();
    assert_eq!(r.apply(10, log(LogEvent::ChannelLeft(other))), None);
    assert_eq!(r.status().ship_channel.as_deref(), Some(CHANNEL));
}

#[test]
fn stale_channel_cleared_after_60s_on_foot_elsewhere() {
    let mut r = Reducer::new();
    r.apply(0, tel(at(Locomotion::OnFoot, SHIP)));
    r.apply(0, log(LogEvent::ChannelJoined(CHANNEL.to_string())));
    r.apply(1_000, tel(at(Locomotion::OnFoot, ELSEWHERE)));
    assert_eq!(r.tick(1_000 + STALE_CHANNEL_MS - 1), None);
    assert_eq!(r.status().ship_channel.as_deref(), Some(CHANNEL));
    let s = r.tick(1_000 + STALE_CHANNEL_MS).unwrap();
    assert_eq!(s.ship_channel, None);
}

#[test]
fn stale_rule_does_not_fire_while_seated() {
    let mut r = Reducer::new();
    r.apply(0, tel(at(Locomotion::OnFoot, SHIP)));
    r.apply(0, log(LogEvent::ChannelJoined(CHANNEL.to_string())));
    let mut f = at(Locomotion::Seated, ELSEWHERE);
    f.vehicle = Some(VehicleKind::Spaceship);
    r.apply(1_000, tel(f));
    assert_eq!(r.tick(1_000 + STALE_CHANNEL_MS * 2), None);
    assert_eq!(r.status().ship_channel.as_deref(), Some(CHANNEL));
}

#[test]
fn stale_timer_restarts_when_back_at_join_place() {
    let mut r = Reducer::new();
    r.apply(0, tel(at(Locomotion::OnFoot, SHIP)));
    r.apply(0, log(LogEvent::ChannelJoined(CHANNEL.to_string())));
    r.apply(1_000, tel(at(Locomotion::OnFoot, ELSEWHERE)));
    r.apply(30_000, tel(at(Locomotion::OnFoot, SHIP)));
    r.apply(40_000, tel(at(Locomotion::OnFoot, ELSEWHERE)));
    // 60 s after the first departure, but only 21 s after the second.
    assert_eq!(r.tick(1_000 + STALE_CHANNEL_MS), None);
    assert_eq!(r.status().ship_channel.as_deref(), Some(CHANNEL));
    let s = r.tick(40_000 + STALE_CHANNEL_MS).unwrap();
    assert_eq!(s.ship_channel, None);
}

#[test]
fn join_with_empty_place_remembers_first_place_seen() {
    let mut r = Reducer::new();
    r.apply(0, tel(frame(Locomotion::OnFoot)));
    r.apply(0, log(LogEvent::ChannelJoined(CHANNEL.to_string())));
    r.apply(1_000, tel(at(Locomotion::OnFoot, SHIP)));
    assert_eq!(r.tick(1_000 + STALE_CHANNEL_MS * 2), None);
    r.apply(200_000, tel(at(Locomotion::OnFoot, ELSEWHERE)));
    assert!(r.tick(200_000 + STALE_CHANNEL_MS).is_some());
    assert_eq!(r.status().ship_channel, None);
}

#[test]
fn shard_is_recorded() {
    let mut r = Reducer::new();
    let s = r
        .apply(
            0,
            log(LogEvent::Shard("pub_use1b_12345678_100".to_string())),
        )
        .unwrap();
    assert_eq!(s.shard.as_deref(), Some("pub_use1b_12345678_100"));
}

#[test]
fn log_handle_does_not_override_telemetry_handle() {
    let mut r = Reducer::new();
    r.apply(0, tel(frame(Locomotion::OnFoot)));
    assert_eq!(
        r.apply(10, log(LogEvent::Handle("WINGMATE".to_string()))),
        None
    );
    assert_eq!(r.status().handle.as_deref(), Some("TESTPILOT"));
}

#[test]
fn log_handle_applies_until_telemetry_supplies_one() {
    let mut r = Reducer::new();
    let s = r
        .apply(0, log(LogEvent::Handle("WINGMATE".to_string())))
        .unwrap();
    assert_eq!(s.handle.as_deref(), Some("WINGMATE"));
    let s = r.apply(10, tel(frame(Locomotion::OnFoot))).unwrap();
    assert_eq!(s.handle.as_deref(), Some("TESTPILOT"));
}

#[test]
fn log_reset_clears_channel_and_shard() {
    let mut r = Reducer::new();
    r.apply(0, log(LogEvent::ChannelJoined(CHANNEL.to_string())));
    r.apply(
        0,
        log(LogEvent::Shard("pub_use1b_12345678_100".to_string())),
    );
    let s = r.apply(10, Input::LogReset).unwrap();
    assert_eq!(s.ship_channel, None);
    assert_eq!(s.shard, None);
}

#[test]
fn debounce_near_the_end_of_time_does_not_overflow() {
    let mut r = Reducer::new();
    r.apply(u64::MAX - 2, tel(frame(Locomotion::OnFoot)));
    r.apply(u64::MAX - 1, tel(frame(Locomotion::Eva)));
    r.apply(u64::MAX - 1, tel(frame(Locomotion::Eva)));
    r.tick(u64::MAX - 1);
    r.tick(u64::MAX);
    // `since + debounce` saturates at u64::MAX, so the change applies at the very last instant.
    assert_eq!(r.status().locomotion, Locomotion::Eva);
}

#[test]
fn telemetry_lost_cancels_a_pending_locomotion_change() {
    let mut r = Reducer::new();
    r.apply(0, tel(frame(Locomotion::OnFoot)));
    r.apply(100, tel(frame(Locomotion::Eva)));
    r.apply(200, Input::TelemetryLost);
    r.tick(100 + LOCOMOTION_DEBOUNCE_MS + 1);
    assert_eq!(
        r.status().locomotion,
        Locomotion::OnFoot,
        "an unconfirmed change must not apply after the stream is gone"
    );
}
