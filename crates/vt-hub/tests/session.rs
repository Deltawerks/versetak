//! The session against a mock hub on a local port.

use std::path::PathBuf;

use serde_json::{Value, json};
use tempfile::TempDir;
use vt_core::{
    Alarms, Contract, ControlledVehicle, Countermeasures, Injury, PlayerState, QuantumState,
    Severity, Status,
};
use vt_hub::{
    About, Assign, End, HubConfig, HubError, HubState, IdentityNews, IdentityStore, Lead, OpCode,
    OpPlan, OpState, Role, RosterRecord, Session, Shape, VitalsRecord, publish,
};
use wiremock::matchers::{method, path, path_regex, query_param};
use wiremock::{Mock, MockServer, Request, ResponseTemplate};

const CODE: &str = "K7QM2XPA9RTD";
const OP: &str = "/ops/K7QM2XPA9RTD.json";
const META: &str = "/ops/K7QM2XPA9RTD/meta.json";
const ENDED: &str = "/ended/K7QM2XPA9RTD.json";
const ROSTER: &str = "/ops/K7QM2XPA9RTD/roster/uid1.json";
const BRIEF: &str = "/ops/K7QM2XPA9RTD/brief/uid1.json";
const VITALS: &str = "/ops/K7QM2XPA9RTD/vitals/uid1.json";
// Characters that must be escaped in a query string.
const ID_1: &str = "canary-id+1/a=&b";
const ID_2: &str = "canary-id+2/a=&b";
const REFRESH_1: &str = "canary-refresh+1/a=&b";
const REFRESH_2: &str = "canary-refresh+2/a=&b";

struct Hub {
    server: MockServer,
    dir: TempDir,
}

impl Hub {
    async fn start() -> Hub {
        Hub {
            server: MockServer::start().await,
            dir: tempfile::tempdir().unwrap(),
        }
    }

    /// A hub that hands out `ID_1` at sign-up (lasting `expires_in`) and `ID_2` at refresh.
    async fn with_accounts(expires_in: &str) -> Hub {
        let hub = Hub::start().await;
        hub.on(
            "POST",
            "/v1/accounts:signUp",
            200,
            sign_up("uid1", expires_in),
        )
        .await;
        hub.on("POST", "/v1/token", 200, refreshed()).await;
        hub
    }

    async fn on(&self, verb: &str, at: &str, status: u16, body: Value) {
        Mock::given(method(verb))
            .and(path(at))
            .respond_with(ResponseTemplate::new(status).set_body_json(body))
            .mount(&self.server)
            .await;
    }

    /// Answers requests that carry the ID token `token`.
    async fn on_token(&self, verb: &str, at: &str, token: &str, status: u16) {
        Mock::given(method(verb))
            .and(path(at))
            .and(query_param("auth", token))
            .respond_with(ResponseTemplate::new(status).set_body_json(json!({"error": token})))
            .mount(&self.server)
            .await;
    }

    fn config(&self) -> HubConfig {
        HubConfig {
            api_key: "web-key".into(),
            database_url: self.server.uri(),
            view_url: "https://view.test".into(),
            auth_url: self.server.uri(),
            token_url: self.server.uri(),
        }
    }

    fn identity_file(&self) -> PathBuf {
        self.dir.path().join("VerseTAK").join("identity.json")
    }

    fn identity(&self) -> Value {
        serde_json::from_slice(&std::fs::read(self.identity_file()).unwrap()).unwrap()
    }

    async fn sign_in(&self) -> Result<Session, HubError> {
        Session::sign_in(self.config(), &IdentityStore::at(self.identity_file())).await
    }

    /// The requests so far as `(method, path)`.
    async fn calls(&self) -> Vec<(String, String)> {
        let call = |r: &Request| (r.method.to_string(), r.url.path().to_owned());
        self.requests().await.iter().map(call).collect()
    }

    async fn requests(&self) -> Vec<Request> {
        self.server.received_requests().await.unwrap()
    }

    async fn count(&self, at: &str) -> usize {
        self.calls().await.iter().filter(|(_, p)| p == at).count()
    }
}

fn sign_up(uid: &str, expires_in: &str) -> Value {
    json!({"idToken": ID_1, "refreshToken": REFRESH_1, "expiresIn": expires_in, "localId": uid})
}

fn refreshed() -> Value {
    json!({"id_token": ID_2, "refresh_token": REFRESH_2, "expires_in": "3600", "user_id": "uid1"})
}

fn op() -> OpCode {
    OpCode::parse(CODE).unwrap()
}

fn status() -> Status {
    Status {
        handle: Some("TESTPILOT".into()),
        health_pct: Some(52),
        state: PlayerState::Up,
        in_game: true,
        ..Status::default()
    }
}

fn seen() -> Value {
    json!({".sv": "timestamp"})
}

#[tokio::test]
async fn the_first_sign_in_signs_up_and_keeps_the_identity() {
    let hub = Hub::with_accounts("3600").await;
    let session = hub.sign_in().await.unwrap();
    assert_eq!(session.uid(), "uid1");
    assert!(session.is_new());
    let invite = format!("https://view.test/#r={CODE}");
    assert_eq!(session.invite_link(&op()), invite);
    assert_eq!(session.board_link(&op()), format!("{invite}&me=uid1"));

    let requests = hub.requests().await;
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].method.as_str(), "POST");
    assert_eq!(requests[0].url.path(), "/v1/accounts:signUp");
    assert_eq!(requests[0].url.query(), Some("key=web-key"));
    let body: Value = requests[0].body_json().unwrap();
    assert_eq!(body, json!({"returnSecureToken": true}));
    assert_eq!(
        hub.identity(),
        json!({"uid": "uid1", "refresh_token": REFRESH_1})
    );
}

#[tokio::test]
async fn the_next_sign_in_only_refreshes() {
    let hub = Hub::with_accounts("3600").await;
    hub.sign_in().await.unwrap();
    let session = hub.sign_in().await.unwrap();
    assert_eq!(session.uid(), "uid1");
    assert!(!session.is_new());
    assert_eq!(hub.count("/v1/accounts:signUp").await, 1);

    let requests = hub.requests().await;
    let refresh = requests.last().unwrap();
    assert_eq!(refresh.url.path(), "/v1/token");
    assert_eq!(refresh.url.query(), Some("key=web-key"));
    assert_eq!(
        String::from_utf8_lossy(&refresh.body),
        "grant_type=refresh_token&refresh_token=canary-refresh%2B1%2Fa%3D%26b"
    );
    // The refresh endpoint may hand out a new refresh token; the newest one is kept.
    assert_eq!(hub.identity()["refresh_token"], REFRESH_2);
}

/// Answers a refresh with this error code.
async fn refusing(hub: &Hub, code: &str) {
    let refusal = json!({"error": {"code": 400, "message": code}});
    hub.on("POST", "/v1/token", 400, refusal).await;
}

/// Keeps an identity as an earlier run would have.
fn store_identity(hub: &Hub) -> Value {
    std::fs::create_dir_all(hub.identity_file().parent().unwrap()).unwrap();
    let old = json!({"uid": "uid1", "refresh_token": "old"});
    std::fs::write(hub.identity_file(), old.to_string()).unwrap();
    old
}

#[tokio::test]
async fn an_identity_whose_account_is_gone_is_replaced_when_signing_in() {
    for code in [
        "TOKEN_EXPIRED",
        "USER_NOT_FOUND",
        "INVALID_REFRESH_TOKEN",
        "PROJECT_NUMBER_MISMATCH",
    ] {
        let hub = Hub::start().await;
        refusing(&hub, code).await;
        hub.on("POST", "/v1/accounts:signUp", 200, sign_up("uid9", "3600"))
            .await;
        store_identity(&hub);
        let (news, heard) = std::sync::mpsc::channel();
        let store = IdentityStore::at(hub.identity_file())
            .telling(move |told| news.send(told).unwrap_or_default());
        let resumed = Session::resume(hub.config(), &store).await.unwrap();
        assert!(resumed.is_none(), "{code}");
        let refused = IdentityNews::Refused {
            gone: true,
            error: HubError::NoIdentity(format!("HTTP 400, {code}")),
        };
        let uid = "uid1".to_owned();
        let told: Vec<IdentityNews> = heard.try_iter().collect();
        assert_eq!(told, [IdentityNews::Found { uid }, refused]);
        assert_eq!(hub.count("/v1/accounts:signUp").await, 0);

        assert_eq!(hub.sign_in().await.unwrap().uid(), "uid9");
        assert_eq!(hub.identity()["uid"], "uid9");
    }
}

#[tokio::test]
async fn a_damaged_identity_file_is_restored_from_the_copy_and_nobody_signs_up() {
    let hub = Hub::with_accounts("3600").await;
    hub.sign_in().await.unwrap();
    for damaged in ["", "\0\0\0"] {
        std::fs::write(hub.identity_file(), damaged).unwrap();
        let session = hub.sign_in().await.unwrap();
        assert_eq!((session.uid(), session.is_new()), ("uid1", false));
        assert_eq!(hub.identity()["uid"], "uid1", "the file is whole again");
    }
    assert_eq!(hub.count("/v1/accounts:signUp").await, 1);

    // With neither, somebody new takes the place, and that is told.
    std::fs::write(hub.identity_file(), "").unwrap();
    std::fs::remove_file(hub.identity_file().with_extension("copy.json")).unwrap();
    let (news, heard) = std::sync::mpsc::channel();
    let store = IdentityStore::at(hub.identity_file())
        .telling(move |told| news.send(told).unwrap_or_default());
    let session = Session::sign_in(hub.config(), &store).await.unwrap();
    assert!(session.is_new());
    let told: Vec<IdentityNews> = heard.try_iter().collect();
    let uid = "uid1".to_owned();
    let expected = [
        IdentityNews::Broken,
        IdentityNews::SignedUp { uid },
        IdentityNews::Replaced,
        IdentityNews::Saved,
    ];
    assert_eq!(told, expected);
}

#[tokio::test]
async fn a_copy_that_cannot_be_written_is_told() {
    let hub = Hub::with_accounts("3600").await;
    // The second sign-in takes the newest refresh token, and the third finds nothing new.
    hub.sign_in().await.unwrap();
    hub.sign_in().await.unwrap();
    let copy = hub.identity_file().with_extension("copy.json");
    std::fs::remove_file(&copy).unwrap();
    std::fs::create_dir(&copy).unwrap();
    let (news, heard) = std::sync::mpsc::channel();
    let store = IdentityStore::at(hub.identity_file())
        .telling(move |told| news.send(told).unwrap_or_default());
    Session::sign_in(hub.config(), &store).await.unwrap();
    let told: Vec<IdentityNews> = heard.try_iter().collect();
    assert!(
        matches!(
            &told[..],
            [IdentityNews::Found { .. }, IdentityNews::NotCopied(_)]
        ),
        "{told:?}"
    );
    assert!(!format!("{told:?}").contains("canary"));
}

#[tokio::test]
async fn an_identity_file_that_cannot_be_read_signs_nobody_up() {
    let hub = Hub::with_accounts("3600").await;
    // A folder in its place is there and can never be read.
    std::fs::create_dir_all(hub.identity_file()).unwrap();
    let error = hub.sign_in().await.unwrap_err();
    assert_eq!(error, HubError::IdentityUnreadable);
    assert!(hub.requests().await.is_empty());
}

#[tokio::test]
async fn any_other_refusal_of_an_identity_signs_nobody_up() {
    for code in ["USER_DISABLED", "INVALID_GRANT_TYPE", "something else"] {
        let hub = Hub::start().await;
        refusing(&hub, code).await;
        let old = store_identity(&hub);
        let error = hub.sign_in().await.unwrap_err();
        assert!(matches!(error, HubError::NoIdentity(_)), "{error:?}");
        assert_eq!(hub.identity(), old);
        assert_eq!(hub.count("/v1/accounts:signUp").await, 0);
    }
}

#[tokio::test]
async fn an_account_that_goes_away_during_a_session_is_not_replaced() {
    // This token is already too old, so the first call asks for a new one.
    let hub = Hub::start().await;
    hub.on("POST", "/v1/accounts:signUp", 200, sign_up("uid1", "300"))
        .await;
    refusing(&hub, "USER_NOT_FOUND").await;
    let mut session = hub.sign_in().await.unwrap();
    let error = session.touch_vitals(&op()).await.unwrap_err();
    assert_eq!(error, HubError::SignedOut);
    assert_eq!(session.uid(), "uid1");
    assert_eq!(hub.count("/v1/accounts:signUp").await, 1);
    assert_eq!(hub.identity()["uid"], "uid1");
}

#[tokio::test]
async fn a_failed_refresh_keeps_the_stored_identity() {
    let hub = Hub::start().await;
    hub.on("POST", "/v1/token", 503, json!({})).await;
    std::fs::create_dir_all(hub.identity_file().parent().unwrap()).unwrap();
    let old = json!({"uid": "uid1", "refresh_token": "old"});
    std::fs::write(hub.identity_file(), old.to_string()).unwrap();

    let error = hub.sign_in().await.unwrap_err();
    assert!(matches!(error, HubError::NoIdentity(_)), "{error:?}");
    assert_eq!(hub.identity(), old);
    assert_eq!(hub.count("/v1/accounts:signUp").await, 0);
}

#[tokio::test]
async fn sign_up_turned_off_is_no_identity() {
    let hub = Hub::start().await;
    let off = json!({"error": {"code": 400, "message": "ADMIN_ONLY_OPERATION"}});
    hub.on("POST", "/v1/accounts:signUp", 400, off).await;
    let HubError::NoIdentity(reason) = hub.sign_in().await.unwrap_err() else {
        panic!("not NoIdentity");
    };
    assert!(reason.contains("ADMIN_ONLY_OPERATION"), "{reason}");
    assert!(!hub.identity_file().exists());
}

/// Bodies of the requests after the sign-in, with method and path.
async fn written(hub: &Hub) -> Vec<(String, String, Value)> {
    let body = |r: &Request| serde_json::from_slice(&r.body).unwrap_or(Value::Null);
    let brief = |r: &Request| (r.method.to_string(), r.url.path().to_owned(), body(r));
    hub.requests().await[1..].iter().map(brief).collect()
}

fn request(verb: &str, path: &str, body: Value) -> (String, String, Value) {
    (verb.to_owned(), path.to_owned(), body)
}

#[tokio::test]
async fn a_record_is_written_whole_with_seen() {
    let hub = Hub::with_accounts("3600").await;
    hub.on_token("PUT", ROSTER, ID_1, 200).await;
    hub.on_token("PUT", VITALS, ID_1, 200).await;
    let mut session = hub.sign_in().await.unwrap();
    let roster = RosterRecord::from_status(&status(), 5, 6, "0.2.1", &About::default());
    let vitals = VitalsRecord::from_status(&status());
    session.put_roster(&op(), &roster).await.unwrap();
    session.put_vitals(&op(), &vitals).await.unwrap();

    let mut slow = serde_json::to_value(&roster).unwrap();
    slow["seen"] = seen();
    assert_eq!(
        written(&hub).await,
        [
            request("PUT", ROSTER, slow),
            request("PUT", VITALS, json!({"hp": 52, "seen": seen()})),
        ]
    );
    assert_eq!(
        hub.requests().await[1].url.query(),
        Some("auth=canary-id%2B1%2Fa%3D%26b&print=silent"),
        "the token is escaped"
    );
}

#[tokio::test]
async fn a_change_is_one_patch_with_each_changed_field_whole_and_seen() {
    let hub = Hub::with_accounts("3600").await;
    hub.on_token("PATCH", ROSTER, ID_1, 200).await;
    hub.on_token("PATCH", VITALS, ID_1, 200).await;
    let mut session = hub.sign_in().await.unwrap();
    let contract = |done| Contract {
        id: None,
        title: "Clear the bunker".into(),
        giver: None,
        objective: None,
        objectives_done: done,
        objectives_total: 5,
        ends_at_ms: None,
    };
    let injury = |tier| Injury {
        part: "Head".into(),
        severity: Severity::Minor,
        tier,
        at_ms: 7,
    };
    let vehicle = |quantum, face, decoys, hit| ControlledVehicle {
        name: "Test Cutter".into(),
        quantum,
        shield_faces: vec![100, face],
        countermeasures: Some(Countermeasures { decoys, noise: 4 }),
        alarms: Alarms {
            missile: true,
            hit,
            ..Alarms::default()
        },
        ..ControlledVehicle::default()
    };
    let held = Status {
        place: vec!["Stanton".into(), "Daymar".into(), "Cave".into()],
        contract: Some(contract(1)),
        injuries: vec![injury(3), injury(2)],
        vehicle: Some(vehicle(QuantumState::Idle, 60, 9, false)),
        ..status()
    };
    let next = Status {
        place: vec!["Stanton".into(), "Hurston".into()],
        contract: Some(contract(2)),
        injuries: vec![injury(3), injury(1)],
        vehicle: Some(vehicle(QuantumState::Aligning, 40, 8, true)),
        ..status()
    };
    let slow = |status| RosterRecord::from_status(status, 5, 6, "0.2.1", &About::default());
    let fast = VitalsRecord::from_status;
    for (from, to) in [(&held, &next), (&next, &status())] {
        session
            .change_roster(&op(), &slow(from), &slow(to))
            .await
            .unwrap();
        session
            .change_vitals(&op(), &fast(from), &fast(to))
            .await
            .unwrap();
    }
    let hurt = |tier| json!({"p": "Head", "s": "minor", "t": tier, "at": 7});
    let changed = json!({
        "place": ["Stanton", "Hurston"],
        "ct": {"t": "Clear the bunker", "n": 2, "m": 5},
        "qt": {"n": "Test Cutter", "state": "aligning"},
        "inj": [hurt(3), hurt(1)],
        "seen": seen(),
    });
    let changed_fast = json!({
        "sf": [100, 40], "cm": {"d": 8, "n": 4}, "al": {"m": 1, "h": 1}, "seen": seen(),
    });
    let gone = json!({"place": null, "ct": null, "qt": null, "inj": null, "seen": seen()});
    let gone_fast = json!({"sf": null, "cm": null, "al": null, "seen": seen()});
    assert_eq!(
        written(&hub).await,
        [
            request("PATCH", ROSTER, changed),
            request("PATCH", VITALS, changed_fast),
            request("PATCH", ROSTER, gone),
            request("PATCH", VITALS, gone_fast),
        ]
    );
}

#[tokio::test]
async fn heartbeats_are_seen_alone_and_leaving_is_one_request() {
    let hub = Hub::with_accounts("3600").await;
    for at in [ROSTER, VITALS, OP] {
        hub.on_token("PATCH", at, ID_1, 200).await;
    }
    let mut session = hub.sign_in().await.unwrap();
    session.touch_roster(&op()).await.unwrap();
    session.touch_vitals(&op()).await.unwrap();
    session.leave(&op()).await.unwrap();
    let beat = json!({"seen": seen()});
    let leave = json!({"roster/uid1": null, "vitals/uid1": null, "brief/uid1": null});
    assert_eq!(
        written(&hub).await,
        [
            request("PATCH", ROSTER, beat.clone()),
            request("PATCH", VITALS, beat),
            request("PATCH", OP, leave),
        ]
    );
}

#[tokio::test]
async fn an_op_is_open_ended_or_was_never_there() {
    let hub = Hub::with_accounts("3600").await;
    let meta = json!({"created": 1, "by": "uid2", "shape": "platoon", "name": "NIGHT RUN"});
    hub.on("GET", META, 200, meta).await;
    for (code, ended) in [("000000000000", json!(true)), ("111111111111", Value::Null)] {
        let meta = format!("/ops/{code}/meta.json");
        hub.on("GET", &meta, 200, Value::Null).await;
        hub.on("GET", &format!("/ended/{code}.json"), 200, ended)
            .await;
    }
    let mut session = hub.sign_in().await.unwrap();
    let meta = session.op_meta(&op()).await.unwrap().unwrap();
    assert_eq!(meta.shape, Shape::Platoon);
    assert_eq!(meta.name.as_deref(), Some("NIGHT RUN"));
    assert_eq!(session.op_state(&op()).await, Ok(OpState::Open));
    assert_eq!(hub.count(ENDED).await, 0);

    let ended = OpCode::parse("000000000000").unwrap();
    assert_eq!(session.op_meta(&ended).await, Ok(None));
    assert_eq!(session.op_state(&ended).await, Ok(OpState::Ended));
    let missing = OpCode::parse("111111111111").unwrap();
    assert_eq!(session.op_state(&missing).await, Ok(OpState::Missing));
}

#[tokio::test]
async fn an_op_the_program_does_not_understand_is_an_error() {
    let hub = Hub::with_accounts("3600").await;
    hub.on("GET", META, 200, json!({"shape": "battalion"}))
        .await;
    let mut session = hub.sign_in().await.unwrap();
    assert_eq!(session.op_meta(&op()).await, Err(HubError::Unreadable));
}

/// Answers the first `times` requests to create an op with `status`.
async fn creating(hub: &Hub, status: u16, times: u64) {
    Mock::given(method("PATCH"))
        .and(path_regex(r"^/ops/[0-9A-Z]{12}\.json$"))
        .respond_with(ResponseTemplate::new(status).set_body_json(json!({})))
        .up_to_n_times(times)
        .mount(&hub.server)
        .await;
}

#[tokio::test]
async fn an_op_is_created_with_all_its_units_in_one_request() {
    let hub = Hub::with_accounts("3600").await;
    creating(&hub, 200, 1).await;
    let mut session = hub.sign_in().await.unwrap();
    let plan = OpPlan::new(Shape::Platoon, None, Some(2), Some("Night run")).unwrap();
    let code = session.create_op(&plan).await.unwrap();
    let body = json!({
        "meta": {"created": seen(), "by": "uid1", "shape": "platoon", "name": "NIGHT RUN"},
        "units/p1": {"kind": "platoon", "name": "1ST PLATOON", "order": 0},
        "units/s1": {"kind": "squad", "name": "ALPHA", "parent": "p1", "order": 0},
        "units/s2": {"kind": "squad", "name": "BRAVO", "parent": "p1", "order": 1},
    });
    let path = format!("/ops/{}.json", code.as_str());
    assert_eq!(written(&hub).await, [request("PATCH", &path, body)]);
}

#[tokio::test]
async fn a_code_that_is_taken_is_replaced_twice_at_most() {
    let plan = OpPlan::new(Shape::Squad, None, None, None).unwrap();
    // Each refusal is asked for twice, because it could also mean an expired token.
    let hub = Hub::with_accounts("3600").await;
    creating(&hub, 401, 4).await;
    creating(&hub, 200, 1).await;
    let mut session = hub.sign_in().await.unwrap();
    let code = session.create_op(&plan).await.unwrap();
    let mut paths: Vec<_> = hub
        .calls()
        .await
        .into_iter()
        .map(|(_, path)| path)
        .collect();
    paths.retain(|path| path.starts_with("/ops/"));
    assert_eq!(paths.len(), 5);
    assert!(paths[4].contains(code.as_str()));
    assert!(paths[0] != paths[2] && paths[2] != paths[4]);

    let hub = Hub::with_accounts("3600").await;
    creating(&hub, 401, 99).await;
    let mut session = hub.sign_in().await.unwrap();
    assert_eq!(session.create_op(&plan).await, Err(HubError::Refused));
    let calls = hub.calls().await;
    let tried = calls.iter().filter(|(_, path)| path.starts_with("/ops/"));
    assert_eq!(tried.count(), 6);
}

#[tokio::test]
async fn an_op_that_may_have_been_created_without_an_answer_is_ended() {
    let hub = Hub::with_accounts("3600").await;
    creating(&hub, 503, 1).await;
    hub.on("PATCH", "/.json", 200, json!({})).await;
    let mut session = hub.sign_in().await.unwrap();
    let plan = OpPlan::new(Shape::Squad, None, None, None).unwrap();
    assert_eq!(session.create_op(&plan).await, Err(HubError::Server(503)));
    assert_eq!(hub.count("/.json").await, 1);
}

#[tokio::test]
async fn ending_an_op_deletes_it_with_its_invites_and_marks_its_code_in_one_request() {
    let hub = Hub::with_accounts("3600").await;
    hub.on_token("PATCH", "/.json", ID_1, 200).await;
    let mut session = hub.sign_in().await.unwrap();
    session.end_op(&op()).await.unwrap();
    let body = json!({
        "ops/K7QM2XPA9RTD": null,
        "partyInvites/K7QM2XPA9RTD": null,
        "ended/K7QM2XPA9RTD": true,
    });
    assert_eq!(written(&hub).await, [request("PATCH", "/.json", body)]);
}

const CLAIM: &str = "c-1234567890ABCDEF";
/// The key of that claim, as the board makes it.
const CLAIM_KEY: &str = "br48T_fIsL4xprZ5h-LwzGZT6VAod8kr";

#[tokio::test]
async fn a_simulated_member_is_its_own_page_in_one_request() {
    let hub = Hub::with_accounts("3600").await;
    hub.on_token("PATCH", OP, ID_1, 200).await;
    let mut session = hub.sign_in().await.unwrap();
    session.be_own_page(&op(), CLAIM).await.unwrap();
    let body = json!({
        format!("claims/{CLAIM_KEY}"): {"by": "uid1", "slot": "0"},
        "slots/uid1/0": CLAIM_KEY,
        "pages/uid1": "uid1",
    });
    assert_eq!(written(&hub).await, [request("PATCH", OP, body)]);
}

#[tokio::test]
async fn a_simulated_member_who_made_its_claim_before_only_names_its_player() {
    let hub = Hub::with_accounts("3600").await;
    let page = "/ops/K7QM2XPA9RTD/pages/uid1.json";
    hub.on("PATCH", OP, 401, json!({"error": "Permission denied"}))
        .await;
    hub.on("PUT", page, 200, json!("uid1")).await;
    let mut session = hub.sign_in().await.unwrap();
    session.be_own_page(&op(), CLAIM).await.unwrap();
    let last = written(&hub).await.pop();
    assert_eq!(last, Some(request("PUT", page, json!("uid1"))));

    // Only a link of a board's form can be claimed.
    let writes = written(&hub).await.len();
    let refused = session.be_own_page(&op(), "nonce_0-1").await;
    assert_eq!(refused, Err(HubError::Refused));
    assert_eq!(written(&hub).await.len(), writes);
}

#[tokio::test]
async fn a_member_is_assigned_with_only_what_is_known() {
    let hub = Hub::with_accounts("3600").await;
    let at = "/ops/K7QM2XPA9RTD/assign/uid7.json";
    hub.on("PUT", at, 200, json!({})).await;
    let mut session = hub.sign_in().await.unwrap();
    let full = Assign {
        unit: Some("s2".into()),
        role: Some(Role::Pilot),
        lead: Some(Lead::Platoon),
    };
    let role_only = Assign {
        role: Some(Role::Medic),
        ..Assign::default()
    };
    session.set_assign(&op(), "uid7", &full).await.unwrap();
    session.set_assign(&op(), "uid7", &role_only).await.unwrap();
    let full = json!({"unit": "s2", "role": "pilot", "lead": "platoon"});
    assert_eq!(
        written(&hub).await,
        [
            request("PUT", at, full),
            request("PUT", at, json!({"role": "medic"})),
        ]
    );
}

#[tokio::test]
async fn units_come_in_board_order() {
    let hub = Hub::with_accounts("3600").await;
    let squad = |parent, order| json!({"kind": "squad", "name": "X", "title": "HEAVY", "parent": parent, "order": order});
    let platoon = |order| json!({"kind": "platoon", "name": "Y", "order": order});
    let units = json!({
        "p1": platoon(1), "p2": platoon(0),
        "s1": squad("p1", 0), "s10": squad("p2", 1), "s2": squad("p1", 1), "s9": squad("p2", 1),
    });
    let at = "/ops/K7QM2XPA9RTD/units.json";
    hub.on("GET", at, 200, units).await;
    let mut session = hub.sign_in().await.unwrap();
    let units = session.units(&op()).await.unwrap();
    let ids: Vec<&str> = units.iter().map(|(id, _)| id.as_str()).collect();
    assert_eq!(ids, ["p2", "p1", "s9", "s10", "s1", "s2"]);
    assert_eq!(units[2].1.title.as_deref(), Some("HEAVY"));
}

#[tokio::test]
async fn a_401_refreshes_the_token_and_tries_once_more() {
    let hub = Hub::with_accounts("3600").await;
    hub.on_token("PATCH", VITALS, ID_1, 401).await;
    hub.on_token("PATCH", VITALS, ID_2, 200).await;
    let mut session = hub.sign_in().await.unwrap();
    session.touch_vitals(&op()).await.unwrap();
    assert_eq!(hub.count("/v1/token").await, 1);
    assert_eq!(hub.count(VITALS).await, 2);
    // The new token is kept for the next call.
    session.touch_vitals(&op()).await.unwrap();
    assert_eq!(hub.count("/v1/token").await, 1);
    assert_eq!(hub.count(VITALS).await, 3);
}

#[tokio::test]
async fn a_missing_permission_is_a_refusal_at_once() {
    let hub = Hub::with_accounts("3600").await;
    hub.on("PATCH", VITALS, 401, json!({"error": "Permission denied"}))
        .await;
    let mut session = hub.sign_in().await.unwrap();
    assert_eq!(session.touch_vitals(&op()).await, Err(HubError::Refused));
    assert_eq!(hub.count("/v1/token").await, 0, "no new token");
    assert_eq!(hub.count(VITALS).await, 1);

    // For any other reason it is one after a second try.
    let hub = Hub::with_accounts("3600").await;
    hub.on(
        "PATCH",
        VITALS,
        401,
        json!({"error": "Auth token is expired"}),
    )
    .await;
    let mut session = hub.sign_in().await.unwrap();
    assert_eq!(session.touch_vitals(&op()).await, Err(HubError::Refused));
    assert_eq!(hub.count("/v1/token").await, 1);
    assert_eq!(hub.count(VITALS).await, 2);
}

#[tokio::test]
async fn an_old_token_is_refreshed_before_the_next_call() {
    // Five minutes is the safety margin, so this token is already too old.
    let hub = Hub::with_accounts("300").await;
    hub.on("PATCH", VITALS, 200, json!({})).await;
    let mut session = hub.sign_in().await.unwrap();
    session.touch_vitals(&op()).await.unwrap();
    session.touch_vitals(&op()).await.unwrap();

    let paths: Vec<_> = hub.calls().await.into_iter().map(|(_, p)| p).collect();
    assert_eq!(paths, ["/v1/accounts:signUp", "/v1/token", VITALS, VITALS]);
    let requests = hub.requests().await;
    assert_eq!(
        requests[2].url.query(),
        Some("auth=canary-id%2B2%2Fa%3D%26b&print=silent")
    );
}

#[tokio::test]
async fn other_failures_carry_their_status() {
    let hub = Hub::with_accounts("3600").await;
    hub.on("PATCH", VITALS, 503, json!({})).await;
    let mut session = hub.sign_in().await.unwrap();
    assert_eq!(
        session.touch_vitals(&op()).await,
        Err(HubError::Server(503))
    );
}

/// An address on this PC where nothing listens.
fn nowhere() -> String {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    format!("http://{}", listener.local_addr().unwrap())
}

#[tokio::test]
async fn no_connection_is_offline() {
    let hub = Hub::with_accounts("3600").await;
    let store = IdentityStore::at(hub.identity_file());
    let mut config = hub.config();
    config.auth_url = nowhere();
    let error = Session::sign_in(config, &store).await.unwrap_err();
    assert!(matches!(error, HubError::Offline(_)), "{error:?}");

    let mut config = hub.config();
    config.database_url = nowhere();
    let mut session = Session::sign_in(config, &store).await.unwrap();
    let error = session.touch_vitals(&op()).await.unwrap_err();
    assert!(matches!(error, HubError::Offline(_)), "{error:?}");
}

#[tokio::test]
async fn no_token_reaches_any_text() {
    let mut texts = Vec::new();
    let mut note = |error: HubError| texts.push(format!("{error} {error:?}"));

    // Refused and failing calls whose answers repeat the token.
    let hub = Hub::with_accounts("3600").await;
    hub.on_token("PATCH", VITALS, ID_1, 401).await;
    hub.on_token("PATCH", VITALS, ID_2, 401).await;
    hub.on_token("PATCH", OP, ID_2, 500).await;
    let mut session = hub.sign_in().await.unwrap();
    note(session.touch_vitals(&op()).await.unwrap_err());
    note(session.leave(&op()).await.unwrap_err());
    let debug = format!("{session:?} {:?}", IdentityStore::at(hub.identity_file()));

    // No connection, with the token in the address.
    let mut config = hub.config();
    config.database_url = nowhere();
    let store = IdentityStore::at(hub.identity_file());
    let mut session = Session::sign_in(config, &store).await.unwrap();
    note(session.touch_vitals(&op()).await.unwrap_err());

    // An identity service that repeats the refresh token, readable and not.
    for (status, body) in [
        (500, json!({"error": {"message": REFRESH_2}})),
        (200, json!({"id_token": ID_2, "refresh_token": REFRESH_2})),
    ] {
        let echo = Hub::start().await;
        echo.on("POST", "/v1/token", status, body).await;
        let error = Session::sign_in(echo.config(), &store).await.unwrap_err();
        assert!(matches!(error, HubError::NoIdentity(_)), "{error:?}");
        note(error);
    }

    texts.push(debug);
    assert_eq!(texts.len(), 6);
    for text in texts {
        assert!(!text.contains("canary"), "{text}");
        assert!(!text.contains("auth="), "{text}");
    }
}

#[tokio::test]
async fn publishing_writes_both_records_and_leaves_at_the_end() {
    let hub = Hub::with_accounts("3600").await;
    hub.on("PUT", ROSTER, 200, json!({})).await;
    hub.on("PUT", VITALS, 200, json!({})).await;
    hub.on("PATCH", OP, 200, Value::Null).await;
    // This hub's rules know neither the usage log nor the brief record.
    let denied = json!({"error": "Permission denied"});
    Mock::given(path_regex("^/log/|/brief/"))
        .respond_with(ResponseTemplate::new(401).set_body_json(denied))
        .mount(&hub.server)
        .await;
    let session = hub.sign_in().await.unwrap();
    let (_status, status) = tokio::sync::watch::channel(status());
    let (_about, about) = tokio::sync::watch::channel(About {
        nonce: Some("nonce-0001".to_owned()),
        new_identity: session.is_new(),
        ..About::default()
    });
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let (states, mut state) = tokio::sync::mpsc::unbounded_channel();
    // Spawned, as the program does it: the loop has to be `Send`.
    let task = tokio::spawn(publish(
        session,
        op(),
        status,
        about,
        "0.2.1",
        async move {
            let _ = stopped.await;
        },
        move |state| states.send(state).unwrap(),
    ));
    assert_eq!(state.recv().await, Some(HubState::Connected));
    while hub.count(VITALS).await == 0 || hub.count(BRIEF).await == 0 {
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    stop.send(()).unwrap();
    assert_eq!(task.await.unwrap(), End::Left);

    let is_note = |(_, path, _): &(String, String, Value)| path.starts_with("/log/");
    let (notes, calls): (Vec<_>, Vec<_>) = written(&hub).await.into_iter().partition(is_note);
    let is_brief = |(_, path, _): &(String, String, Value)| path == BRIEF;
    let (briefs, calls): (Vec<_>, Vec<_>) = calls.into_iter().partition(is_brief);
    let [(verb, _, brief)] = &briefs[..] else {
        panic!("offered once and refused: {briefs:?}");
    };
    assert_eq!((verb.as_str(), &brief["jn"]), ("PUT", &json!("nonce-0001")));
    let [(verb, _, note)] = &notes[..] else {
        panic!("offered once and refused: {notes:?}");
    };
    assert_eq!((verb.as_str(), &note["n"]), ("PUT", &json!("TESTPILOT")));
    assert_eq!(hub.count("/v1/token").await, 0, "no new token for that");
    let [(_, roster, record), (_, vitals, _), (_, leave, _)] = &calls[..] else {
        panic!("{calls:?}");
    };
    assert_eq!([roster, vitals, leave], [ROSTER, VITALS, OP]);
    assert_eq!(record["handle"], "TESTPILOT");
    assert_eq!(record["jn"], "nonce-0001");
    assert_eq!(record["id"], "new", "signed up in this session");
    assert!(record["st_at"].as_u64().unwrap() > 1_700_000_000_000);
}
