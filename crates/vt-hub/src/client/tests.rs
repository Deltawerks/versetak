//! The time limit, against a slow mock hub.

use wiremock::matchers::method;
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::*;

/// A signed-in session whose every later request is answered after `delay` with `status`.
async fn slow_session(limit: Duration, delay: Duration, status: u16) -> (MockServer, Session) {
    let server = MockServer::start().await;
    let hub = HubConfig {
        api_key: "web-key".into(),
        database_url: server.uri(),
        view_url: server.uri(),
        auth_url: server.uri(),
        token_url: server.uri(),
    };
    let account = json!({
        "idToken": "id", "refreshToken": "refresh", "expiresIn": "3600", "localId": "uid1",
        "id_token": "id", "refresh_token": "refresh", "expires_in": "3600", "user_id": "uid1",
    });
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_json(account))
        .mount(&server)
        .await;
    for verb in ["GET", "PUT", "PATCH"] {
        let answer = ResponseTemplate::new(status).set_body_json(Value::Null);
        Mock::given(method(verb))
            .respond_with(answer.set_delay(delay))
            .mount(&server)
            .await;
    }
    let dir = tempfile::tempdir().unwrap();
    let store = IdentityStore::at(dir.path().join("identity.json"));
    let session = Session::sign_in_within(limit, hub, &store).await.unwrap();
    (server, session)
}

#[tokio::test]
async fn a_request_that_hangs_is_given_up() {
    let limit = Duration::from_millis(500);
    let (_server, mut session) = slow_session(limit, Duration::from_secs(60), 200).await;
    let op = OpCode::generate();
    let started = Instant::now();
    assert_eq!(session.touch_vitals(&op).await, Err(HubError::TimedOut));
    assert!(started.elapsed() < Duration::from_secs(10));
}

/// How a write to `database_url` fails.
async fn failure(database_url: String) -> HubError {
    let limit = Duration::from_secs(5);
    let (_server, mut session) = slow_session(limit, Duration::ZERO, 200).await;
    session.config.database_url = database_url;
    let touched = session.touch_vitals(&OpCode::generate()).await;
    touched.unwrap_err()
}

#[tokio::test]
async fn a_write_may_have_arrived_unless_it_was_not_sent_or_was_answered() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    // Takes each request and hangs up without an answer.
    let hub = tokio::spawn(async move {
        loop {
            let (stream, _) = listener.accept().await.unwrap();
            stream.readable().await.unwrap();
            let _ = stream.try_read(&mut [0; 4096]);
        }
    });
    let error = failure(address.clone()).await;
    assert!(matches!(error, HubError::Offline(_)), "{error:?}");
    assert!(error.may_have_arrived());
    hub.abort();
    assert!(hub.await.unwrap_err().is_cancelled());
    // Now nothing listens there.
    let error = failure(address).await;
    assert!(matches!(error, HubError::Offline(_)), "{error:?}");
    assert!(!error.may_have_arrived());

    for arrived in [
        HubError::TimedOut,
        HubError::Server(500),
        HubError::Server(503),
    ] {
        assert!(arrived.may_have_arrived(), "{arrived}");
    }
    for not in [
        HubError::Refused,
        HubError::Server(400),
        HubError::Server(429),
        HubError::NoIdentity("HTTP 503".into()),
    ] {
        assert!(!not.may_have_arrived(), "{not}");
    }
}

#[tokio::test]
async fn a_call_is_limited_as_a_whole() {
    // Each request is within the limit; the refusal, refresh and second try together are not.
    let limit = Duration::from_millis(1000);
    let (_server, mut session) = slow_session(limit, Duration::from_millis(700), 401).await;
    let op = OpCode::generate();
    let status = vt_core::Status::default();
    let roster = RosterRecord::from_status(&status, 0, 0, "0.2.1", &crate::About::default());
    let vitals = VitalsRecord::from_status(&status);
    let late = Err(HubError::TimedOut);
    assert_eq!(session.put_roster(&op, &roster).await, late);
    assert_eq!(session.put_vitals(&op, &vitals).await, late);
    assert_eq!(session.touch_roster(&op).await, late);
    assert_eq!(session.leave(&op).await, late);
    assert_eq!(session.end_op(&op).await, late);
    assert_eq!(session.op_meta(&op).await, Err(HubError::TimedOut));
}

#[tokio::test]
async fn asking_how_an_op_stands_is_limited_as_a_whole() {
    // The two questions are each within the limit; together they are not.
    let limit = Duration::from_millis(1000);
    let (_server, mut session) = slow_session(limit, Duration::from_millis(700), 200).await;
    let state = session.op_state(&OpCode::generate()).await;
    assert_eq!(state, Err(HubError::TimedOut));
}

fn denied() -> ResponseTemplate {
    ResponseTemplate::new(401).set_body_json(json!({"error": "Permission denied"}))
}

/// A write that is denied so often and then taken, with a token of this age: how it ended, how often
/// it was sent, and how many tokens there were.
async fn denied_times(times: u64, age: Duration) -> (Result<(), HubError>, usize, usize) {
    let answers = [
        Mock::given(method("PATCH"))
            .respond_with(denied())
            .up_to_n_times(times),
        Mock::given(method("PATCH")).respond_with(silent()),
    ];
    let ([server, sign_in], mut session) = session_on(answers.into()).await;
    session.renewed = Instant::now().checked_sub(age).unwrap();
    let touched = session.touch_vitals(&OpCode::generate()).await;
    let count = async |server: &MockServer| server.received_requests().await.unwrap().len();
    (touched, count(&server).await, count(&sign_in).await)
}

#[tokio::test]
async fn a_missing_permission_is_believed_with_a_new_token_only() {
    let (new, old) = (Duration::ZERO, TRUSTED_FOR);
    let refused = Err(HubError::Refused);
    assert_eq!(denied_times(1, new).await, (refused.clone(), 1, 1));
    assert_eq!(
        denied_times(1, old).await,
        (Ok(()), 2, 2),
        "it was the token"
    );
    assert_eq!(denied_times(9, old).await, (refused, 2, 2), "it was not");
}

#[tokio::test]
async fn after_a_renewal_the_next_refusal_costs_no_other_one() {
    let write = Mock::given(method("PATCH")).respond_with(denied());
    let ([_server, sign_in], mut session) = session_on(vec![write]).await;
    session.renewed = Instant::now().checked_sub(TRUSTED_FOR).unwrap();
    for _ in 0..3 {
        let touched = session.touch_vitals(&OpCode::generate()).await;
        assert_eq!(touched, Err(HubError::Refused));
    }
    assert_eq!(sign_in.received_requests().await.unwrap().len(), 2);
}

#[tokio::test]
async fn a_401_whose_renewal_finds_the_account_gone_is_the_end_of_the_sign_in() {
    let expired = json!({"error": "Auth token is expired"});
    let answer = ResponseTemplate::new(401).set_body_json(expired);
    let write = Mock::given(method("PATCH")).respond_with(answer);
    let ([server, _sign_in], mut session) = session_on(vec![write]).await;
    let gone = MockServer::start().await;
    let refusal = json!({"error": {"message": "USER_NOT_FOUND"}});
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(400).set_body_json(refusal))
        .mount(&gone)
        .await;
    session.config.token_url = gone.uri();
    let touched = session.touch_vitals(&OpCode::generate()).await;
    assert_eq!(touched, Err(HubError::SignedOut));
    assert_eq!(server.received_requests().await.unwrap().len(), 1);
}

#[tokio::test]
async fn a_request_that_is_sent_on_elsewhere_goes_nowhere() {
    let elsewhere = MockServer::start().await;
    let sent_on =
        || ResponseTemplate::new(307).insert_header("location", format!("{}/x", elsewhere.uri()));
    let write = Mock::given(method("PATCH")).respond_with(sent_on());
    let ([_server, _sign_in], mut session) = session_on(vec![write]).await;
    let touched = session.touch_vitals(&OpCode::generate()).await;
    assert_eq!(touched, Err(HubError::Server(307)));

    let sign_in = MockServer::start().await;
    let post = Mock::given(method("POST")).respond_with(sent_on());
    post.mount(&sign_in).await;
    session.config.token_url = sign_in.uri();
    let renewed = session.refresh().await;
    assert_eq!(renewed, Err(HubError::NoIdentity("HTTP 307".into())));
    assert_eq!(sign_in.received_requests().await.unwrap().len(), 1);
    assert!(elsewhere.received_requests().await.unwrap().is_empty());
}

#[test]
fn the_database_may_only_send_on_to_firebase_over_https() {
    let taken = |url: &str| is_firebase(&Url::parse(url).unwrap());
    assert!(taken("https://s-1.firebaseio.com/ops.json?auth=x"));
    assert!(taken(
        "https://db.europe-west1.firebasedatabase.app/ops.json"
    ));
    for other in [
        "http://s-1.firebaseio.com/",
        "https://s-1.firebaseio.com:8443/",
        "https://firebaseio.com.test/",
        "https://notfirebaseio.com/",
        "https://hub.test/x.firebaseio.com",
        "https://x.firebaseio.com@hub.test/",
        "http://127.0.0.1:80/",
    ] {
        assert!(!taken(other), "{other}");
    }
}

#[tokio::test]
async fn plain_http_is_for_a_test_s_own_hub_only() {
    let server = MockServer::start().await;
    // The same server under a name that is no test's.
    let named = server.uri().replace("127.0.0.1", "localhost");
    let hub = |url: &str| HubConfig {
        api_key: "web-key".into(),
        database_url: url.into(),
        view_url: url.into(),
        auth_url: url.into(),
        token_url: url.into(),
    };
    for (url, arrives) in [(&named, 0), (&server.uri(), 1)] {
        let http = clients(REQUEST_LIMIT, &hub(url)).unwrap();
        for client in [http.sign_in, http.database] {
            assert_eq!(client.get(url).send().await.is_ok(), arrives == 1, "{url}");
        }
        let seen = server.received_requests().await.unwrap().len();
        assert_eq!(seen, 2 * arrives, "{url}");
    }
}

/// A signed-in session on a hub that answers by `answers`, in this order. The first server is the
/// database, the second signs in; both have to be kept, as a dropped one goes to another test.
async fn session_on(answers: Vec<Mock>) -> ([MockServer; 2], Session) {
    let (sign_in, mut session) = slow_session(REQUEST_LIMIT, Duration::ZERO, 200).await;
    let server = MockServer::start().await;
    for answer in answers {
        answer.mount(&server).await;
    }
    session.config.database_url = server.uri();
    ([server, sign_in], session)
}

fn whole() -> Note {
    Note::Whole {
        callsign: "TESTPILOT".into(),
        version: "0.2.1".into(),
    }
}

fn silent() -> ResponseTemplate {
    ResponseTemplate::new(204)
}

#[tokio::test]
async fn the_usage_record_is_whole_at_first_and_then_only_what_changes() {
    let writes = [
        Mock::given(method("PUT")).respond_with(silent()),
        Mock::given(method("PATCH")).respond_with(silent()),
    ];
    let ([server, _sign_in], session) = session_on(writes.into()).await;
    let (id, op) = (UsageId::new(), OpCode::generate());
    session.note_usage(&id, &op, whole()).await.unwrap();
    for callsign in [None, Some("OTHER".to_owned())] {
        let change = Note::Change { callsign };
        session.note_usage(&id, &op, change).await.unwrap();
    }

    let requests = server.received_requests().await.unwrap();
    let path = format!("/log/{}.json", id.as_str());
    let told = |n: usize| {
        assert_eq!(requests[n].url.path(), path);
        assert_eq!(requests[n].url.query(), Some("auth=id&print=silent"));
        let body: Value = requests[n].body_json().unwrap();
        (requests[n].method.to_string(), body)
    };
    let now = || json!({".sv": "timestamp"});
    let first = json!({
        "u": "uid1", "k": "p", "op": op.as_str(), "n": "TESTPILOT", "v": "0.2.1",
        "t0": now(), "t1": now(), "rx": 0, "tx": 0,
    });
    assert_eq!(told(0), ("PUT".into(), first));
    let sent = requests[0].body.len();
    let second = json!({"t1": now(), "rx": 0, "tx": sent});
    assert_eq!(told(1), ("PATCH".into(), second));
    let sent = sent + requests[1].body.len();
    let third = json!({"t1": now(), "rx": 0, "tx": sent, "n": "OTHER"});
    assert_eq!(told(2), ("PATCH".into(), third));
}

#[test]
fn a_usage_id_is_20_letters_and_digits_and_new_each_time() {
    let ids: std::collections::BTreeSet<String> = (0..100)
        .map(|_| UsageId::new().as_str().to_owned())
        .collect();
    assert_eq!(ids.len(), 100);
    let taken = |id: &String| id.len() == 20 && id.bytes().all(|b| b.is_ascii_alphanumeric());
    assert!(ids.iter().all(taken), "{ids:?}");
}

#[tokio::test]
async fn only_a_missing_permission_is_a_refusal_of_the_usage_record() {
    for (status, reason, error) in [
        (401, "Permission denied", HubError::Refused),
        (401, "Auth token is expired", HubError::Server(401)),
        (503, "Permission denied", HubError::Server(503)),
    ] {
        let answer = ResponseTemplate::new(status).set_body_json(json!({"error": reason}));
        let write = Mock::given(method("PUT")).respond_with(answer);
        let ([server, _sign_in], session) = session_on(vec![write]).await;
        let (id, op) = (UsageId::new(), OpCode::generate());
        let noted = session.note_usage(&id, &op, whole());
        assert_eq!(noted.await, Err(error), "{status} {reason}");
        // Neither a second try nor a new token.
        assert_eq!(server.received_requests().await.unwrap().len(), 1);
    }
}

#[tokio::test]
async fn the_bodies_of_database_calls_are_counted_and_those_of_signing_in_are_not() {
    let answers = [
        Mock::given(method("GET")).respond_with(ResponseTemplate::new(200).set_body_string("null")),
        Mock::given(method("PATCH")).respond_with(silent()),
        Mock::given(method("PUT")).respond_with(ResponseTemplate::new(503).set_body_string("off")),
    ];
    let ([server, _sign_in], mut session) = session_on(answers.into()).await;
    let count = |session: &Session| {
        let traffic = &session.traffic;
        (
            traffic.received.load(Ordering::Relaxed),
            traffic.sent.load(Ordering::Relaxed),
        )
    };
    assert_eq!(count(&session), (0, 0), "after signing in");
    let op = OpCode::generate();
    assert_eq!(session.op_meta(&op).await, Ok(None));
    assert_eq!(count(&session), (4, 0));
    session.touch_vitals(&op).await.unwrap();
    let beat = r#"{"seen":{".sv":"timestamp"}}"#.len() as u64;
    assert_eq!(count(&session), (4, beat));

    // Failures were sent and answered too, and a clone counts with the others.
    let assign = Assign::default();
    let mut clone = session.clone();
    clone.set_assign(&op, "uid1", &assign).await.unwrap_err();
    assert_eq!(count(&session), (7, beat + 2));
    session.refresh().await.unwrap();
    assert_eq!(
        count(&session),
        (7, beat + 2),
        "a new token is no database call"
    );

    // What never left is not counted, and nothing goes down.
    drop(server);
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    session.config.database_url = format!("http://{}", listener.local_addr().unwrap());
    drop(listener);
    session.touch_vitals(&op).await.unwrap_err();
    assert_eq!(count(&session), (7, beat + 2));
}

fn brief() -> crate::BriefRecord {
    let status = vt_core::Status::default();
    RosterRecord::from_status(&status, 5, 5, "0.2.1", &crate::About::default()).brief()
}

#[tokio::test]
async fn the_brief_record_is_written_with_seen_and_its_bytes_are_counted() {
    let writes = [
        Mock::given(method("PUT")).respond_with(silent()),
        Mock::given(method("PATCH")).respond_with(silent()),
    ];
    let ([server, _sign_in], session) = session_on(writes.into()).await;
    let op = OpCode::generate();
    let whole = BriefWrite::Whole(brief());
    let change = json!({"hb": 2, "gs": null}).as_object().unwrap().clone();
    for write in [whole, BriefWrite::Change(change)] {
        session.write_brief(&op, write).await.unwrap();
    }
    let requests = server.received_requests().await.unwrap();
    let path = format!("/ops/{}/brief/uid1.json", op.as_str());
    let told = requests.iter().map(|request| {
        assert_eq!(request.url.path(), path);
        assert_eq!(request.url.query(), Some("auth=id&print=silent"));
        (request.method.as_str(), request.body_json().unwrap())
    });
    let seen = || json!({".sv": "timestamp"});
    let whole =
        json!({"handle": "?", "lvl": "unknown", "st_at": 5, "in_game": false, "seen": seen()});
    let change = json!({"hb": 2, "gs": null, "seen": seen()});
    let expected: [(&str, Value); 2] = [("PUT", whole), ("PATCH", change)];
    assert_eq!(told.collect::<Vec<_>>(), expected);
    let bytes: usize = requests.iter().map(|request| request.body.len()).sum();
    let sent = session.traffic.sent.load(Ordering::Relaxed);
    assert_eq!(sent, bytes as u64);
}

#[tokio::test]
async fn a_refused_brief_record_is_asked_once_costs_no_token_and_its_answer_is_counted() {
    for (reason, error) in [
        ("Permission denied", HubError::Refused),
        ("Auth token is expired", HubError::Server(401)),
    ] {
        let body = json!({"error": reason});
        let length = body.to_string().len() as u64;
        let answer = ResponseTemplate::new(401).set_body_json(body);
        let write = Mock::given(method("PUT")).respond_with(answer);
        let ([server, sign_in], session) = session_on(vec![write]).await;
        let op = OpCode::generate();
        let write = session.write_brief(&op, BriefWrite::Whole(brief()));
        assert_eq!(write.await, Err(error), "{reason}");
        assert_eq!(server.received_requests().await.unwrap().len(), 1);
        let signed_in = sign_in.received_requests().await.unwrap().len();
        assert_eq!(signed_in, 1, "no new token");
        assert_eq!(session.traffic.received.load(Ordering::Relaxed), length);
    }
}

#[tokio::test]
async fn leaving_a_hub_that_does_not_know_the_brief_record_removes_the_other_two() {
    let denied = ResponseTemplate::new(401).set_body_json(json!({"error": "Permission denied"}));
    let answers = [
        Mock::given(method("PATCH"))
            .respond_with(denied)
            .up_to_n_times(1),
        Mock::given(method("PATCH")).respond_with(silent()),
    ];
    let ([server, sign_in], mut session) = session_on(answers.into()).await;
    session.leave(&OpCode::generate()).await.unwrap();
    let requests = server.received_requests().await.unwrap();
    let bodies: Vec<Value> = requests.iter().map(|r| r.body_json().unwrap()).collect();
    let all = json!({"roster/uid1": null, "vitals/uid1": null, "brief/uid1": null});
    let two = json!({"roster/uid1": null, "vitals/uid1": null});
    assert_eq!(bodies, [all, two]);
    assert_eq!(sign_in.received_requests().await.unwrap().len(), 1);
}

#[tokio::test]
async fn an_expired_token_on_a_leave_is_renewed_and_all_three_records_go() {
    let expired = json!({"error": "Auth token is expired"});
    let answers = [
        Mock::given(method("PATCH"))
            .respond_with(ResponseTemplate::new(401).set_body_json(expired))
            .up_to_n_times(1),
        Mock::given(method("PATCH")).respond_with(silent()),
    ];
    let ([server, sign_in], mut session) = session_on(answers.into()).await;
    session.remove(&OpCode::generate(), true).await.unwrap();
    let requests = server.received_requests().await.unwrap();
    let bodies: Vec<Value> = requests.iter().map(|r| r.body_json().unwrap()).collect();
    let all = json!({"roster/uid1": null, "vitals/uid1": null, "brief/uid1": null});
    assert_eq!(bodies, [all.clone(), all]);
    let signed_in = sign_in.received_requests().await.unwrap().len();
    assert_eq!(signed_in, 2, "with a new token");
}

#[tokio::test]
async fn every_write_asks_for_no_answer_and_takes_204_and_no_read_does() {
    let answers = [
        Mock::given(method("GET")).respond_with(ResponseTemplate::new(200).set_body_string("null")),
        Mock::given(method("PUT")).respond_with(silent()),
        Mock::given(method("PATCH")).respond_with(silent()),
    ];
    let ([server, _sign_in], mut session) = session_on(answers.into()).await;
    let op = OpCode::generate();
    let status = vt_core::Status::default();
    let roster = RosterRecord::from_status(&status, 0, 0, "0.2.1", &crate::About::default());
    let vitals = VitalsRecord::from_status(&status);
    session.put_roster(&op, &roster).await.unwrap();
    session.put_vitals(&op, &vitals).await.unwrap();
    session.change_roster(&op, &roster, &roster).await.unwrap();
    session.change_vitals(&op, &vitals, &vitals).await.unwrap();
    session.touch_roster(&op).await.unwrap();
    session.touch_vitals(&op).await.unwrap();
    let brief = BriefWrite::Whole(roster.brief());
    session.write_brief(&op, brief).await.unwrap();
    session.leave(&op).await.unwrap();
    let plan = OpPlan::new(crate::Shape::Squad, None, None, None).unwrap();
    session.create_op(&plan).await.unwrap();
    let assign = Assign::default();
    session.set_assign(&op, "uid1", &assign).await.unwrap();
    let claimed = session.be_own_page(&op, "c-1234567890ABCDEF");
    claimed.await.unwrap();
    session.end_op(&op).await.unwrap();
    session.op_state(&op).await.unwrap();
    session.units(&op).await.unwrap();

    let requests = server.received_requests().await.unwrap();
    assert_eq!(requests.len(), 12 + 3);
    for request in requests {
        let silent = request.url.query() == Some("auth=id&print=silent");
        assert_eq!(silent, request.method.as_str() != "GET", "{}", request.url);
    }
}
