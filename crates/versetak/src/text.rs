//! Text from a recording or from the game server, made safe to print on a terminal.

use std::borrow::Cow;

use vt_core::Status;

/// Renders every control character (C0, DEL and C1) as a Rust escape such as `\u{1b}`, so a
/// recording or a server message can't send escape sequences to the terminal. Other text is
/// left as it is.
pub fn escape_control(text: &str) -> Cow<'_, str> {
    if !text.chars().any(char::is_control) {
        return Cow::Borrowed(text);
    }
    let mut escaped = String::with_capacity(text.len() + 8);
    for c in text.chars() {
        if c.is_control() {
            escaped.extend(c.escape_default());
        } else {
            escaped.push(c);
        }
    }
    Cow::Owned(escaped)
}

/// A `Status` as one line of JSON that is safe to print: what serde_json writes, with DEL and
/// the C1 controls (U+0080 to U+009F) also written as `\u00XX` escapes. serde_json escapes only
/// C0. Those characters can only occur inside JSON strings, so the line stays valid JSON with
/// the same value.
pub(crate) fn status_json(status: &Status) -> String {
    let json = serde_json::to_string(status).unwrap_or_else(|e| format!("<{e}>"));
    match escape_json_controls(&json) {
        Cow::Borrowed(_) => json,
        Cow::Owned(escaped) => escaped,
    }
}

fn is_del_or_c1(c: char) -> bool {
    matches!(c, '\u{7f}'..='\u{9f}')
}

fn escape_json_controls(json: &str) -> Cow<'_, str> {
    if !json.chars().any(is_del_or_c1) {
        return Cow::Borrowed(json);
    }
    let mut escaped = String::with_capacity(json.len() + 8);
    for c in json.chars() {
        if is_del_or_c1(c) {
            escaped.push_str(&format!("\\u{:04x}", u32::from(c)));
        } else {
            escaped.push(c);
        }
    }
    Cow::Owned(escaped)
}

#[cfg(test)]
mod tests {
    use vt_core::Status;

    use super::{escape_control, status_json};

    #[test]
    fn status_json_escapes_del_and_c1_and_stays_valid_json() {
        let status = Status {
            ship_channel: Some("Aegis\u{9b}2J Sabre\u{7f} : WINGMATE \u{e9}".into()),
            ..Status::default()
        };
        let line = status_json(&status);
        assert!(!line.chars().any(char::is_control), "{line:?}");
        assert!(line.contains(r"Aegis\u009b2J Sabre\u007f"), "{line}");
        let back: serde_json::Value = serde_json::from_str(&line).expect("still valid JSON");
        assert_eq!(back, serde_json::to_value(&status).expect("value"));
    }

    #[test]
    fn control_characters_are_escaped_and_ordinary_text_is_kept() {
        assert_eq!(
            escape_control("a\u{1b}]0;x\u{7}b\u{1b}[2Jc\u{9b}d\u{7f}e"),
            r"a\u{1b}]0;x\u{7}b\u{1b}[2Jc\u{9b}d\u{7f}e"
        );
        assert_eq!(escape_control("tab\tnew\nline\r"), r"tab\tnew\nline\r");
        let plain = "Origin 890 Jump : O'BRIEN \"quoted\" \u{e9}\u{203a}";
        assert_eq!(escape_control(plain), plain);
        assert!(matches!(
            escape_control(plain),
            std::borrow::Cow::Borrowed(_)
        ));
    }
}
