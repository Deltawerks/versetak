//! Where the hub is.

use serde::Deserialize;

use crate::client::HubError;
use crate::code::OpCode;

const AUTH_URL: &str = "https://identitytoolkit.googleapis.com";
const TOKEN_URL: &str = "https://securetoken.googleapis.com";
/// Marks a value in `hub.json` that nobody has filled in yet.
const PLACEHOLDER: &str = "REPLACE_ME";

/// The hub's addresses and its public web API key.
#[derive(Clone)]
pub struct HubConfig {
    pub api_key: String,
    pub database_url: String,
    pub view_url: String,
    pub auth_url: String,
    pub token_url: String,
}

/// The configuration the build script picked: `hub.json`, or `hub.example.json` without one.
const BUILT_IN: &str = include_str!(concat!(env!("OUT_DIR"), "/hub.json"));

/// The shape of `hub.json`.
#[derive(Deserialize)]
struct HubFile {
    api_key: String,
    database_url: String,
    view_url: String,
}

impl HubConfig {
    /// The values built into the program from `hub.json`. In a debug build, tests can put
    /// others in their place; see [`replacement`].
    pub fn embedded() -> Result<HubConfig, HubError> {
        HubConfig::read(BUILT_IN, replacement)
    }

    /// The link to an op that is given to others.
    pub fn invite_link(&self, op: &OpCode) -> String {
        format!("{}/#r={}", self.view_url, op.as_str())
    }

    /// An op's board, with this player marked as "me".
    pub fn board_link(&self, op: &OpCode, uid: &str) -> String {
        format!("{}&me={uid}", self.invite_link(op))
    }

    /// `other` gives the value to use for a field instead of the one in `json`, if any.
    fn read(json: &str, other: impl Fn(&str) -> Option<String>) -> Result<HubConfig, HubError> {
        let file: HubFile = serde_json::from_str(json)
            .map_err(|error| HubError::BadConfig(format!("hub.json: {error}")))?;
        let value = |field: &str, built_in: String| {
            let value = other(field).filter(|v| !v.is_empty()).unwrap_or(built_in);
            if value.contains(PLACEHOLDER) {
                return Err(HubError::BadConfig(format!("{field} is not set")));
            }
            Ok(value)
        };
        let url = |field: &str, built_in: String| {
            value(field, built_in).map(|url| url.trim_end_matches('/').to_owned())
        };
        Ok(HubConfig {
            api_key: value("api_key", file.api_key)?,
            database_url: url("database_url", file.database_url)?,
            view_url: url("view_url", file.view_url)?,
            auth_url: url("auth_url", AUTH_URL.to_owned())?,
            token_url: url("token_url", TOKEN_URL.to_owned())?,
        })
    }
}

/// The environment variable for a field, such as `VERSETAK_HUB_API_KEY` for `api_key`.
#[cfg(debug_assertions)]
fn replacement(field: &str) -> Option<String> {
    std::env::var(format!("VERSETAK_HUB_{}", field.to_ascii_uppercase())).ok()
}

/// A release build knows no other hub than its own.
#[cfg(not(debug_assertions))]
fn replacement(_field: &str) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const JSON: &str =
        r#"{"api_key":"key","database_url":"https://db.test/","view_url":"https://view.test"}"#;

    fn error(json: &str, other: impl Fn(&str) -> Option<String>) -> HubError {
        HubConfig::read(json, other)
            .err()
            .expect("a bad configuration")
    }

    #[test]
    fn the_file_and_the_defaults() {
        let config = HubConfig::read(JSON, |_| None).unwrap();
        assert_eq!(config.api_key, "key");
        assert_eq!(config.database_url, "https://db.test");
        assert_eq!(config.view_url, "https://view.test");
        assert_eq!(config.auth_url, "https://identitytoolkit.googleapis.com");
        assert_eq!(config.token_url, "https://securetoken.googleapis.com");
    }

    #[test]
    fn every_value_can_be_replaced_in_the_embedded_file() {
        let other = |field: &str| Some(format!("http://{field}/"));
        let config = HubConfig::read(BUILT_IN, other).unwrap();
        assert_eq!(config.api_key, "http://api_key/");
        assert_eq!(config.database_url, "http://database_url");
        assert_eq!(config.view_url, "http://view_url");
        assert_eq!(config.auth_url, "http://auth_url");
        assert_eq!(config.token_url, "http://token_url");
    }

    #[test]
    fn a_placeholder_left_in_place_names_its_field() {
        let json = JSON.replace("db.test", "REPLACE_ME.firebaseio.com");
        let HubError::BadConfig(text) = error(&json, |_| None) else {
            panic!("not BadConfig");
        };
        assert!(text.contains("database_url"), "{text}");
        let other = |field: &str| (field == "database_url").then(|| "http://x".into());
        assert!(HubConfig::read(&json, other).is_ok());
    }

    #[test]
    fn the_example_file_counts_as_not_configured() {
        let example = include_str!("../hub.example.json");
        let expected = HubError::BadConfig("api_key is not set".into());
        assert_eq!(error(example, |_| None), expected);
    }

    #[test]
    fn a_broken_file_is_a_bad_config() {
        assert!(matches!(error("{", |_| None), HubError::BadConfig(_)));
    }
}
