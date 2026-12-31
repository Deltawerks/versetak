//! The signed-in session: the anonymous identity's tokens and the REST calls to the op database.
//!
//! The ID token travels in the query string, so nothing here puts a request's address, an answer's
//! body or a transport error's own text into a [`HubError`].

use std::collections::BTreeMap;
use std::fmt;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use reqwest::header::CONTENT_TYPE;
use reqwest::redirect::{Attempt, Policy};
use reqwest::{Client, Method, RequestBuilder, StatusCode, Url};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tokio::time::{Instant, timeout};

use crate::code::OpCode;
use crate::config::HubConfig;
use crate::identity::{Identity, IdentityNews, IdentityStore, Stored};
use crate::op::{Assign, OpMeta, OpPlan, Unit, UnitKind};
use crate::record::{BriefWrite, RosterRecord, VitalsRecord, changes, join_claim};
use crate::usage::{Note, UsageId};

/// How long one HTTP request may take, and also one call of the session with any token refresh and
/// second try it needs.
pub(crate) const REQUEST_LIMIT: Duration = Duration::from_secs(4);
/// How long before its end a token counts as expired.
const EXPIRY_MARGIN: Duration = Duration::from_secs(5 * 60);
/// How long after a token was made "Permission denied" is taken at its word. With an older one the
/// database might mean the token, so that is renewed first.
const TRUSTED_FOR: Duration = Duration::from_secs(5 * 60);
/// The lifetime assumed when the answer's own is unreadable. A wrong guess only costs a `401`.
const USUAL_LIFETIME: Duration = Duration::from_secs(60 * 60);
/// How often a database request may be sent on.
const REDIRECTS: usize = 5;
/// How many codes are tried for a new op.
const CODE_ATTEMPTS: usize = 3;

/// Why the hub could not be used. Never holds a token.
#[derive(Debug, Clone, PartialEq)]
pub enum HubError {
    /// The hub could not be reached; the text is a short reason.
    Offline(String),
    /// The hub did not answer in time, so nobody knows whether the call arrived.
    TimedOut,
    /// The database's rules do not allow the call.
    Refused,
    /// There is no identity to sign in with, and none could be made.
    NoIdentity(String),
    /// The stored identity is gone for good: nobody can sign in with it again.
    SignedOut,
    /// There is an identity file and it could not be read. Signing up instead would replace a
    /// player who may be in an op.
    IdentityUnreadable,
    /// The hub's address or key is missing or unreadable.
    BadConfig(String),
    /// Any other HTTP status that is not a success.
    Server(u16),
    /// The answer is not what the hub should send.
    Unreadable,
}

/// The reason of [`HubError::Offline`] when nothing can have been sent.
const NOT_CONNECTED: &str = "could not connect";

impl HubError {
    /// Whether the hub answered, and the answer was no: to the write, or to the player's sign-in.
    /// Then the connection is not what is wrong.
    pub fn is_rejection(&self) -> bool {
        match self {
            HubError::Refused | HubError::SignedOut => true,
            HubError::Server(status) => (400..500).contains(status),
            HubError::NoIdentity(reason) => reason.starts_with("HTTP 4"),
            _ => false,
        }
    }

    /// Whether a write that ended so may have reached the database all the same, now or later.
    pub(crate) fn may_have_arrived(&self) -> bool {
        match self {
            HubError::TimedOut => true,
            HubError::Offline(reason) => reason != NOT_CONNECTED,
            HubError::Server(status) => *status >= 500,
            // The hub answered that it did not take the write, or it was never sent.
            HubError::Refused
            | HubError::NoIdentity(_)
            | HubError::SignedOut
            | HubError::IdentityUnreadable
            | HubError::BadConfig(_)
            | HubError::Unreadable => false,
        }
    }
}

impl fmt::Display for HubError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            HubError::Offline(reason) => write!(f, "no connection to the hub ({reason})"),
            HubError::TimedOut => write!(f, "no connection to the hub (timed out)"),
            HubError::Refused => write!(f, "the hub refused the request"),
            HubError::NoIdentity(reason) => write!(f, "could not sign in to the hub ({reason})"),
            HubError::SignedOut => write!(f, "the hub no longer knows this identity"),
            HubError::IdentityUnreadable => write!(f, "the identity file could not be read"),
            HubError::BadConfig(reason) => write!(f, "the hub is not configured ({reason})"),
            HubError::Server(status) => write!(f, "the hub answered with HTTP {status}"),
            HubError::Unreadable => write!(f, "the hub's answer could not be read"),
        }
    }
}

impl std::error::Error for HubError {}

/// Whether an op can be joined.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpState {
    Open,
    /// Its creator ended it. Its code is never used again.
    Ended,
    /// There never was one with this code.
    Missing,
}

/// A signed-in player. The ID token is renewed as needed by the calls themselves. A clone is the
/// same player with its own copy of the tokens, and the traffic of both is counted together.
#[derive(Clone)]
pub struct Session {
    http: Clients,
    config: HubConfig,
    store: IdentityStore,
    identity: Identity,
    id_token: String,
    good_until: Instant,
    /// When the token was made.
    renewed: Instant,
    limit: Duration,
    new: bool,
    traffic: Arc<Traffic>,
}

/// The bytes of the bodies that went to the database and came from it, in calls that it answered.
#[derive(Default)]
struct Traffic {
    received: AtomicU64,
    sent: AtomicU64,
}

impl Traffic {
    fn count(&self, sent: usize, received: usize) {
        let bytes = |length| u64::try_from(length).unwrap_or(u64::MAX);
        self.sent.fetch_add(bytes(sent), Ordering::Relaxed);
        self.received.fetch_add(bytes(received), Ordering::Relaxed);
    }
}

impl fmt::Debug for Session {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Session")
            .field("uid", &self.identity.uid)
            .finish_non_exhaustive()
    }
}

/// An identity with a fresh ID token.
struct Grant {
    identity: Identity,
    id_token: String,
    good_until: Instant,
}

impl Grant {
    fn new(uid: String, refresh_token: String, id_token: String, expires_in: &str) -> Grant {
        let lifetime = expires_in
            .parse()
            .map_or(USUAL_LIFETIME, Duration::from_secs);
        Grant {
            identity: Identity { uid, refresh_token },
            id_token,
            good_until: Instant::now() + lifetime.saturating_sub(EXPIRY_MARGIN),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignUpAnswer {
    id_token: String,
    refresh_token: String,
    expires_in: String,
    local_id: String,
}

#[derive(Deserialize)]
struct RefreshAnswer {
    id_token: String,
    refresh_token: String,
    expires_in: String,
    user_id: String,
}

/// One database call: method, path below the database URL, JSON body.
type Call = (Method, String, Option<Value>);

/// One client for each kind of request, because they differ in where they may be sent on to.
#[derive(Clone)]
struct Clients {
    /// For the identity service. Its requests carry the key and the refresh token and are never
    /// sent on.
    sign_in: Client,
    /// For the database.
    database: Client,
}

impl Session {
    /// Loads the stored identity, or signs up anonymously and stores the new one, and gets a fresh
    /// ID token. Nobody is signed up while there is a file that cannot be read.
    pub async fn sign_in(config: HubConfig, store: &IdentityStore) -> Result<Session, HubError> {
        Session::sign_in_within(REQUEST_LIMIT, config, store).await
    }

    async fn sign_in_within(
        limit: Duration,
        config: HubConfig,
        store: &IdentityStore,
    ) -> Result<Session, HubError> {
        let session = Session::resume_within(limit, config.clone(), store).await?;
        match session {
            Some(session) => Ok(session),
            None => Session::sign_up_within(limit, config, store).await,
        }
    }

    /// Signs in with the stored identity; `None` when there is none or the hub says that its
    /// account is gone. Never signs up.
    pub async fn resume(
        config: HubConfig,
        store: &IdentityStore,
    ) -> Result<Option<Session>, HubError> {
        Session::resume_within(REQUEST_LIMIT, config, store).await
    }

    async fn resume_within(
        limit: Duration,
        config: HubConfig,
        store: &IdentityStore,
    ) -> Result<Option<Session>, HubError> {
        let Some(Stored {
            identity,
            from_copy,
        }) = store.load().await?
        else {
            return Ok(None);
        };
        let http = clients(limit, &config)?;
        let grant = match refresh(&http.sign_in, &config, &identity).await? {
            Refreshed::Granted(grant) => grant,
            Refreshed::Refused { gone, error } => {
                store.tell(IdentityNews::Refused {
                    gone,
                    error: error.clone(),
                });
                return if gone { Ok(None) } else { Err(error) };
            }
        };
        if from_copy || grant.identity != identity {
            store.save(&grant.identity);
        } else {
            store.back_up(&identity);
        }
        Ok(Some(Session::new(http, config, store, grant, limit, false)))
    }

    /// Signs up as somebody new and stores that identity in place of any other.
    pub async fn sign_up(config: HubConfig, store: &IdentityStore) -> Result<Session, HubError> {
        Session::sign_up_within(REQUEST_LIMIT, config, store).await
    }

    async fn sign_up_within(
        limit: Duration,
        config: HubConfig,
        store: &IdentityStore,
    ) -> Result<Session, HubError> {
        let http = clients(limit, &config)?;
        let grant = sign_up(&http.sign_in, &config).await?;
        let uid = grant.identity.uid.clone();
        store.tell(IdentityNews::SignedUp { uid });
        if store.has_files() {
            store.tell(IdentityNews::Replaced);
        }
        // If it cannot be stored the player still gets to play.
        store.save(&grant.identity);
        Ok(Session::new(http, config, store, grant, limit, true))
    }

    fn new(
        http: Clients,
        config: HubConfig,
        store: &IdentityStore,
        grant: Grant,
        limit: Duration,
        new: bool,
    ) -> Session {
        Session {
            http,
            config,
            store: store.clone(),
            identity: grant.identity,
            id_token: grant.id_token,
            good_until: grant.good_until,
            renewed: Instant::now(),
            limit,
            new,
            traffic: Arc::default(),
        }
    }

    /// The player's id in every op.
    pub fn uid(&self) -> &str {
        &self.identity.uid
    }

    /// Whether signing in made this identity, instead of using a stored one.
    pub fn is_new(&self) -> bool {
        self.new
    }

    /// The op's shape and name; `None` when there is no op with this code.
    pub async fn op_meta(&mut self, op: &OpCode) -> Result<Option<OpMeta>, HubError> {
        self.get(format!("/ops/{}/meta.json", op.as_str())).await
    }

    /// Whether the op is there, and if not, whether it was ended. Both questions together take no
    /// longer than one call.
    pub async fn op_state(&mut self, op: &OpCode) -> Result<OpState, HubError> {
        within(self.limit, async {
            if self.op_meta(op).await?.is_some() {
                return Ok(OpState::Open);
            }
            let ended: Option<bool> = self.get(format!("/ended/{}.json", op.as_str())).await?;
            Ok(match ended {
                Some(true) => OpState::Ended,
                _ => OpState::Missing,
            })
        })
        .await
    }

    /// Writes the player's whole slow record.
    pub async fn put_roster(&mut self, op: &OpCode, record: &RosterRecord) -> Result<(), HubError> {
        self.write_seen(Method::PUT, op, "roster", json!(record))
            .await
    }

    /// Writes the player's whole fast record. The hub takes it only beside a slow one.
    pub async fn put_vitals(&mut self, op: &OpCode, record: &VitalsRecord) -> Result<(), HubError> {
        self.write_seen(Method::PUT, op, "vitals", json!(record))
            .await
    }

    /// Turns the slow record that the hub holds into `record` by writing only what differs.
    pub async fn change_roster(
        &mut self,
        op: &OpCode,
        held: &RosterRecord,
        record: &RosterRecord,
    ) -> Result<(), HubError> {
        let changes = json!(changes(held, record));
        self.write_seen(Method::PATCH, op, "roster", changes).await
    }

    /// The same for the fast record.
    pub async fn change_vitals(
        &mut self,
        op: &OpCode,
        held: &VitalsRecord,
        record: &VitalsRecord,
    ) -> Result<(), HubError> {
        let changes = json!(changes(held, record));
        self.write_seen(Method::PATCH, op, "vitals", changes).await
    }

    /// Says that the slow record still holds.
    pub async fn touch_roster(&mut self, op: &OpCode) -> Result<(), HubError> {
        self.write_seen(Method::PATCH, op, "roster", json!({}))
            .await
    }

    /// Says that the fast record still holds.
    pub async fn touch_vitals(&mut self, op: &OpCode) -> Result<(), HubError> {
        self.write_seen(Method::PATCH, op, "vitals", json!({}))
            .await
    }

    async fn write_seen(
        &mut self,
        method: Method,
        op: &OpCode,
        record: &str,
        mut body: Value,
    ) -> Result<(), HubError> {
        body["seen"] = server_time();
        self.call(|uid| {
            let path = format!("/ops/{}/{record}/{uid}.json", op.as_str());
            (method.clone(), path, Some(body.clone()))
        })
        .await?;
        Ok(())
    }

    /// Writes the player's brief record. Like [`Session::note_usage`] this sends one request and
    /// never renews the token.
    pub(crate) async fn write_brief(&self, op: &OpCode, write: BriefWrite) -> Result<(), HubError> {
        let (method, mut body) = match write {
            BriefWrite::Whole(record) => (Method::PUT, json!(record)),
            BriefWrite::Change(changes) => (Method::PATCH, json!(changes)),
        };
        body["seen"] = server_time();
        let path = format!("/ops/{}/brief/{}.json", op.as_str(), self.uid());
        self.write_once((method, path, Some(body))).await
    }

    /// Removes all of the player's records, also from a hub that does not know the brief one.
    pub async fn leave(&mut self, op: &OpCode) -> Result<(), HubError> {
        match self.remove(op, true).await {
            Err(HubError::Refused) => self.remove(op, false).await,
            result => result,
        }
    }

    /// Removes the player's records in one step, the brief one only if `brief`: a hub that does not
    /// know it refuses the whole step.
    pub(crate) async fn remove(&mut self, op: &OpCode, brief: bool) -> Result<(), HubError> {
        let call = |uid: &str| {
            let mut body = json!({format!("roster/{uid}"): null, format!("vitals/{uid}"): null});
            if brief {
                body[format!("brief/{uid}")] = Value::Null;
            }
            (Method::PATCH, op_path(op), Some(body))
        };
        self.call(call).await?;
        Ok(())
    }

    /// Writes the usage record of one time of sharing: whole at first, later only what changes.
    ///
    /// This sends one request and never renews the token, which the player's own records keep good.
    /// So only a missing permission is [`HubError::Refused`] here, and a token that is not good any
    /// more is a failure like any other.
    pub(crate) async fn note_usage(
        &self,
        id: &UsageId,
        op: &OpCode,
        note: Note,
    ) -> Result<(), HubError> {
        let mut body = json!({
            "t1": server_time(),
            "rx": self.traffic.received.load(Ordering::Relaxed),
            "tx": self.traffic.sent.load(Ordering::Relaxed),
        });
        let method = match note {
            Note::Whole { callsign, version } => {
                body["u"] = json!(self.uid());
                body["k"] = json!("p");
                body["op"] = json!(op.as_str());
                body["n"] = json!(callsign);
                body["v"] = json!(version);
                body["t0"] = server_time();
                Method::PUT
            }
            Note::Change { callsign } => {
                if let Some(callsign) = callsign {
                    body["n"] = json!(callsign);
                }
                Method::PATCH
            }
        };
        let path = format!("/log/{}.json", id.as_str());
        self.write_once((method, path, Some(body))).await
    }

    /// Sends a write once, with the token as it is.
    async fn write_once(&self, call: Call) -> Result<(), HubError> {
        let (status, answer) = within(self.limit, self.send(call)).await?;
        match status {
            status if status.is_success() => Ok(()),
            StatusCode::UNAUTHORIZED if is_denied(&answer) => Err(HubError::Refused),
            status => Err(HubError::Server(status.as_u16())),
        }
    }

    /// The op's board, with this player marked as "me".
    pub fn board_link(&self, op: &OpCode) -> String {
        self.config.board_link(op, self.uid())
    }

    /// The link to give to others.
    pub fn invite_link(&self, op: &OpCode) -> String {
        self.config.invite_link(op)
    }

    /// Creates an op with all its units in one request and returns its code. For the developer's
    /// commands; players create ops on the site.
    pub async fn create_op(&mut self, plan: &OpPlan) -> Result<OpCode, HubError> {
        for _ in 0..CODE_ATTEMPTS {
            let op = OpCode::generate();
            let write = |uid: &str| {
                let mut meta = json!({"created": server_time(), "by": uid, "shape": plan.shape});
                if let Some(name) = &plan.name {
                    meta["name"] = json!(name);
                }
                let mut body = json!({"meta": meta});
                for (id, unit) in &plan.units {
                    body[format!("units/{id}")] = json!(unit);
                }
                (Method::PATCH, op_path(&op), Some(body))
            };
            match self.call(write).await {
                Ok(_) => return Ok(op),
                // The code belongs to another op, or to one that has ended.
                Err(HubError::Refused) => {}
                Err(error) => {
                    // It may have been created all the same, and nobody would know its code.
                    let _ = self.end_op(&op).await;
                    return Err(error);
                }
            }
        }
        Err(HubError::Refused)
    }

    /// Writes where a member belongs. The hub takes it only while that member's slow record is
    /// there.
    pub async fn set_assign(
        &mut self,
        op: &OpCode,
        uid: &str,
        assign: &Assign,
    ) -> Result<(), HubError> {
        let path = format!("/ops/{}/assign/{uid}.json", op.as_str());
        self.call(|_| (Method::PUT, path.clone(), Some(json!(assign))))
            .await?;
        Ok(())
    }

    /// Exists for the simulated op, whose members have no board; the program of a player never calls
    /// it. Makes this identity the page that made the join link with `nonce` and acts for its own
    /// player, as pressing SHARE MY STATUS makes a board. The hub takes it only while the player's
    /// slow record is there.
    pub async fn be_own_page(&mut self, op: &OpCode, nonce: &str) -> Result<(), HubError> {
        let key = join_claim(nonce).ok_or(HubError::Refused)?;
        let whole = |uid: &str| {
            let body = json!({
                format!("claims/{key}"): {"by": uid, "slot": "0"},
                format!("slots/{uid}/0"): key,
                format!("pages/{uid}"): uid,
            });
            (Method::PATCH, op_path(op), Some(body))
        };
        match self.call(whole).await {
            // A claim is made once and for good, so an earlier run may have made it.
            Err(HubError::Refused) => {
                let page = |uid: &str| {
                    let path = format!("/ops/{}/pages/{uid}.json", op.as_str());
                    (Method::PUT, path, Some(json!(uid)))
                };
                self.call(page).await.map(drop)
            }
            result => result.map(drop),
        }
    }

    /// The op's units with their ids in board order: the platoons, then the squads platoon by
    /// platoon.
    pub async fn units(&mut self, op: &OpCode) -> Result<Vec<(String, Unit)>, HubError> {
        let units: Option<BTreeMap<String, Unit>> =
            self.get(format!("/ops/{}/units.json", op.as_str())).await?;
        let units = units.unwrap_or_default();
        let place = |id: &str, unit: &Unit| {
            let platoon = unit.parent.as_ref().and_then(|parent| units.get(parent));
            let number = id.get(1..).and_then(|n| n.parse::<u8>().ok());
            let squad = unit.kind == UnitKind::Squad;
            (squad, platoon.map(|p| p.order), unit.order, number)
        };
        let mut sorted: Vec<_> = units.clone().into_iter().collect();
        sorted.sort_by_key(|(id, unit)| place(id, unit));
        Ok(sorted)
    }

    /// Deletes the op with the invites of its party and marks its code as used up, in one step. Only
    /// its creator may.
    pub async fn end_op(&mut self, op: &OpCode) -> Result<(), HubError> {
        let code = op.as_str();
        let body = json!({
            format!("ops/{code}"): null,
            format!("partyInvites/{code}"): null,
            format!("ended/{code}"): true,
        });
        self.call(|_| (Method::PATCH, "/.json".to_owned(), Some(body.clone())))
            .await?;
        Ok(())
    }

    /// Reads a value; `None` when there is nothing.
    async fn get<T: DeserializeOwned>(&mut self, path: String) -> Result<Option<T>, HubError> {
        let body = self.call(|_| (Method::GET, path.clone(), None)).await?;
        serde_json::from_slice(&body).map_err(|_| HubError::Unreadable)
    }

    /// Sends a call and returns the answer's body, all within the limit. `call` is given the
    /// uid.
    async fn call(&mut self, call: impl Fn(&str) -> Call) -> Result<Vec<u8>, HubError> {
        within(self.limit, self.call_with_retry(call)).await
    }

    /// A `401` can mean an expired token, so it gets one refresh and one more try, unless the
    /// database says that there is no permission and the token is as good as new.
    async fn call_with_retry(&mut self, call: impl Fn(&str) -> Call) -> Result<Vec<u8>, HubError> {
        if Instant::now() >= self.good_until {
            self.refresh().await?;
        }
        let (mut status, mut body) = self.send(call(self.uid())).await?;
        let is_final = is_denied(&body) && self.renewed.elapsed() < TRUSTED_FOR;
        if status == StatusCode::UNAUTHORIZED && !is_final {
            self.refresh().await?;
            (status, body) = self.send(call(self.uid())).await?;
        }
        match status {
            StatusCode::UNAUTHORIZED => Err(HubError::Refused),
            status if status.is_success() => Ok(body),
            status => Err(HubError::Server(status.as_u16())),
        }
    }

    /// Every call to the database passes through here. The answer to a write is never read, so the
    /// database is asked to send none: it then answers a write that it took with `204`.
    async fn send(&self, (method, path, body): Call) -> Result<(StatusCode, Vec<u8>), HubError> {
        let silent = method != Method::GET;
        let mut request = self
            .http
            .database
            .request(method, format!("{}{path}", self.config.database_url))
            .query(&[("auth", &self.id_token)]);
        if silent {
            request = request.query(&[("print", "silent")]);
        }
        let mut sent = 0;
        if let Some(body) = body {
            let body = body.to_string();
            sent = body.len();
            request = request.header(CONTENT_TYPE, "application/json").body(body);
        }
        let (status, body) = answer(request).await?;
        self.traffic.count(sent, body.len());
        Ok((status, body))
    }

    /// Gets a new ID token. An account that is gone is [`HubError::SignedOut`] here: somebody new
    /// would leave this player's records behind in the op.
    async fn refresh(&mut self) -> Result<(), HubError> {
        let grant = match refresh(&self.http.sign_in, &self.config, &self.identity).await? {
            Refreshed::Granted(grant) => grant,
            Refreshed::Refused { gone, error } => {
                self.store.tell(IdentityNews::Refused {
                    gone,
                    error: error.clone(),
                });
                return Err(if gone { HubError::SignedOut } else { error });
            }
        };
        if grant.identity != self.identity {
            self.store.save(&grant.identity);
        }
        self.identity = grant.identity;
        self.id_token = grant.id_token;
        self.good_until = grant.good_until;
        self.renewed = Instant::now();
        Ok(())
    }
}

/// Gives up on `work` after `limit`.
async fn within<T>(
    limit: Duration,
    work: impl Future<Output = Result<T, HubError>>,
) -> Result<T, HubError> {
    match timeout(limit, work).await {
        Ok(result) => result,
        Err(_) => Err(HubError::TimedOut),
    }
}

fn clients(limit: Duration, config: &HubConfig) -> Result<Clients, HubError> {
    let client = |redirect: Policy, addresses: &[&str]| {
        Client::builder()
            .timeout(limit)
            .https_only(!addresses.iter().all(|address| is_local_test(address)))
            .redirect(redirect)
            // A redirect would otherwise repeat the address, token included, in `Referer`.
            .referer(false)
            .build()
            .map_err(offline)
    };
    // An answer that would send a request on to anywhere else is taken as the answer.
    let to_firebase = Policy::custom(|attempt: Attempt| {
        if is_firebase(attempt.url()) && attempt.previous().len() <= REDIRECTS {
            attempt.follow()
        } else {
            attempt.stop()
        }
    });
    Ok(Clients {
        sign_in: client(Policy::none(), &[&config.auth_url, &config.token_url])?,
        database: client(to_firebase, &[&config.database_url])?,
    })
}

/// Whether this is a place where Firebase keeps its databases, over HTTPS.
fn is_firebase(url: &Url) -> bool {
    let host = url.host_str().unwrap_or_default();
    let ours = host.ends_with(".firebaseio.com") || host.ends_with(".firebasedatabase.app");
    url.scheme() == "https" && ours && url.port().is_none()
}

/// Whether the address is that of a test's stand-in for the hub on this PC, which speaks plain HTTP.
#[cfg(debug_assertions)]
fn is_local_test(address: &str) -> bool {
    address.starts_with("http://127.0.0.1:")
}

/// A release build speaks HTTPS only.
#[cfg(not(debug_assertions))]
fn is_local_test(_address: &str) -> bool {
    false
}

async fn sign_up(http: &Client, config: &HubConfig) -> Result<Grant, HubError> {
    let request = http
        .post(format!("{}/v1/accounts:signUp", config.auth_url))
        .query(&[("key", &config.api_key)])
        .json(&json!({"returnSecureToken": true}));
    let (status, body) = answer(request).await?;
    let a: SignUpAnswer = granted(status, &body)?;
    Ok(Grant::new(
        a.local_id,
        a.refresh_token,
        a.id_token,
        &a.expires_in,
    ))
}

/// The identity service's answer to a stored identity.
enum Refreshed {
    Granted(Grant),
    Refused {
        /// Whether the account can never be used again.
        gone: bool,
        error: HubError,
    },
}

/// The answers to a refresh that mean the account is gone, or was never in this project. A
/// disabled account is not among them.
const GONE: [&str; 4] = [
    "TOKEN_EXPIRED",
    "USER_NOT_FOUND",
    "INVALID_REFRESH_TOKEN",
    "PROJECT_NUMBER_MISMATCH",
];

/// A new ID token for `identity`.
async fn refresh(
    http: &Client,
    config: &HubConfig,
    identity: &Identity,
) -> Result<Refreshed, HubError> {
    let request = http
        .post(format!("{}/v1/token", config.token_url))
        .query(&[("key", &config.api_key)])
        .form(&[
            ("grant_type", "refresh_token"),
            ("refresh_token", &identity.refresh_token),
        ]);
    let (status, body) = answer(request).await?;
    let a: RefreshAnswer = match granted(status, &body) {
        Ok(answer) => answer,
        Err(error) if status == StatusCode::BAD_REQUEST => {
            let gone = error_code(&body).is_some_and(|code| GONE.contains(&code.as_str()));
            return Ok(Refreshed::Refused { gone, error });
        }
        Err(error) => return Err(error),
    };
    Ok(Refreshed::Granted(Grant::new(
        a.user_id,
        a.refresh_token,
        a.id_token,
        &a.expires_in,
    )))
}

/// Reads an answer of the identity service.
fn granted<'a, T: Deserialize<'a>>(status: StatusCode, body: &'a [u8]) -> Result<T, HubError> {
    if !status.is_success() {
        let code = error_code(body).map_or(String::new(), |code| format!(", {code}"));
        let reason = format!("HTTP {}{code}", status.as_u16());
        return Err(HubError::NoIdentity(reason));
    }
    // The parser's own message can quote the answer, and the answer holds tokens.
    serde_json::from_slice(body).map_err(|_| HubError::NoIdentity("unreadable answer".to_owned()))
}

/// The error code in an identity service answer, such as `ADMIN_ONLY_OPERATION`. Anything that
/// does not look like a code is left out, because it could repeat what was sent.
fn error_code(body: &[u8]) -> Option<String> {
    let body: Value = serde_json::from_slice(body).ok()?;
    let code = body["error"]["message"].as_str()?;
    let is_code = code.len() <= 48 && code.chars().all(|c| c.is_ascii_uppercase() || c == '_');
    is_code.then(|| code.to_owned())
}

async fn answer(request: RequestBuilder) -> Result<(StatusCode, Vec<u8>), HubError> {
    let response = request.send().await.map_err(offline)?;
    let status = response.status();
    let body = response.bytes().await.map_err(offline)?;
    Ok((status, body.to_vec()))
}

/// A fixed reason per kind of failure: the error's own text can hold the address.
fn offline(error: reqwest::Error) -> HubError {
    if error.is_timeout() {
        return HubError::TimedOut;
    }
    let reason = if error.is_connect() {
        NOT_CONNECTED
    } else {
        "request failed"
    };
    HubError::Offline(reason.to_owned())
}

/// Whether a `401` of the database is about its rules. The other reason is the token.
fn is_denied(body: &[u8]) -> bool {
    let body: Value = serde_json::from_slice(body).unwrap_or_default();
    body["error"] == "Permission denied"
}

fn op_path(op: &OpCode) -> String {
    format!("/ops/{}.json", op.as_str())
}

/// Asks the database to fill in its own clock.
fn server_time() -> Value {
    json!({".sv": "timestamp"})
}

#[cfg(test)]
mod tests;
