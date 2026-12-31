//! The `versetak://` links. Any web page can offer one, so nothing but the listed forms passes.

use std::fmt;

use vt_hub::OpCode;

const SCHEME: &str = "versetak://";
/// Longer than any link with its code's dashes in place.
const LONGEST: usize = 100;

/// What a link asks for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Link {
    Join(Join),
    Leave,
    Open,
}

/// An op to share with, and the nonce by which the page that made the link knows this player.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Join {
    pub op: OpCode,
    pub nonce: Option<String>,
}

impl Link {
    /// Reads `versetak://join/{code}` with an optional `?n={nonce}`, `versetak://leave` or
    /// `versetak://open`. Of what a browser may do to a link, a slash at the end of the path and
    /// another case of the scheme are accepted.
    pub fn parse(text: &str) -> Option<Link> {
        if text.len() > LONGEST {
            return None;
        }
        let scheme = text.get(..SCHEME.len())?;
        if !scheme.eq_ignore_ascii_case(SCHEME) {
            return None;
        }
        let (path, query) = match text[SCHEME.len()..].split_once('?') {
            Some((path, query)) => (path, Some(query)),
            None => (&text[SCHEME.len()..], None),
        };
        match (path.strip_suffix('/').unwrap_or(path), query) {
            ("leave", None) => Some(Link::Leave),
            ("open", None) => Some(Link::Open),
            (path, query) => {
                let op = strict_code(path.strip_prefix("join/")?)?;
                let nonce = match query {
                    None => None,
                    Some(query) => {
                        let nonce = query.strip_prefix("n=")?;
                        vt_hub::is_nonce(nonce).then_some(())?;
                        Some(nonce.to_owned())
                    }
                };
                Some(Link::Join(Join { op, nonce }))
            }
        }
    }
}

impl fmt::Display for Link {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Link::Leave => write!(f, "{SCHEME}leave"),
            Link::Open => write!(f, "{SCHEME}open"),
            Link::Join(Join { op, nonce }) => {
                write!(f, "{SCHEME}join/{}", op.as_str())?;
                nonce.iter().try_for_each(|nonce| write!(f, "?n={nonce}"))
            }
        }
    }
}

/// A code in exactly its own symbols, dashes aside: unlike [`OpCode::parse`], which reads what
/// people type, this takes no lower case, no spaces and no look-alikes.
pub(crate) fn strict_code(text: &str) -> Option<OpCode> {
    let op = OpCode::parse(text)?;
    (op.as_str() == text.replace('-', "")).then_some(op)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn join(nonce: Option<&str>) -> Option<Link> {
        Some(Link::Join(Join {
            op: OpCode::parse("K7QM2XPA9RTD").expect("a code"),
            nonce: nonce.map(str::to_owned),
        }))
    }

    #[test]
    fn every_accepted_form() {
        for text in [
            "versetak://join/K7QM2XPA9RTD",
            "versetak://join/K7QM-2XPA-9RTD",
            "versetak://join/K7QM2XPA9RTD/",
            "VerseTAK://join/K7QM-2XPA-9RTD",
        ] {
            assert_eq!(Link::parse(text), join(None), "{text}");
        }
        let longest = "abcdefghijklmnopqrstuvwxyz_-0189";
        for nonce in ["Ab3_-xYz", longest] {
            for path in ["K7QM2XPA9RTD", "K7QM-2XPA-9RTD", "K7QM-2XPA-9RTD/"] {
                let text = format!("versetak://join/{path}?n={nonce}");
                assert_eq!(Link::parse(&text), join(Some(nonce)), "{text}");
            }
        }
        for (text, link) in [
            ("versetak://leave", Link::Leave),
            ("versetak://leave/", Link::Leave),
            ("VERSETAK://open", Link::Open),
            ("versetak://open/", Link::Open),
        ] {
            assert_eq!(Link::parse(text), Some(link), "{text}");
        }
    }

    #[test]
    fn everything_else_is_refused() {
        let long_nonce = format!("versetak://join/K7QM2XPA9RTD?n={}", "a".repeat(33));
        let long = format!("versetak://join/{}", "-".repeat(5000));
        let dashes = format!("versetak://join/K7QM2XPA9RTD{}", "-".repeat(100));
        for text in [
            "",
            "versetak",
            "versetak:",
            "versetak:/",
            "versetak://",
            "versetak:///",
            "versetak:join/K7QM2XPA9RTD",
            "versetak:/join/K7QM2XPA9RTD",
            "versetak:///join/K7QM2XPA9RTD",
            // Other schemes.
            "https://join/K7QM2XPA9RTD",
            "file://join/K7QM2XPA9RTD",
            "versetak2://join/K7QM2XPA9RTD",
            "xversetak://leave",
            // Other words and extra parts.
            "versetak://JOIN/K7QM2XPA9RTD",
            "versetak://Leave",
            "versetak://quit",
            "versetak://unregister",
            "versetak://leave//",
            "versetak://leave/now",
            "versetak://leave?",
            "versetak://open?n=abcdefgh",
            "versetak://open#x",
            "versetak://join",
            "versetak://join/",
            "versetak://join//K7QM2XPA9RTD",
            "versetak://join/K7QM2XPA9RTD//",
            "versetak://join/K7QM2XPA9RTD/x",
            "versetak://join/../K7QM2XPA9RTD",
            "versetak://join/K7QM2XPA9RTD#x",
            "versetak://user@join/K7QM2XPA9RTD",
            "versetak://join:80/K7QM2XPA9RTD",
            // Bad codes.
            "versetak://join/K7QM2XPA9RT",
            "versetak://join/K7QM2XPA9RTDD",
            "versetak://join/k7qm2xpa9rtd",
            "versetak://join/K7QM2XPA9RTO",
            "versetak://join/K7QM2XPA9RTI",
            "versetak://join/K7QM2XPA9RTL",
            "versetak://join/K7QM2XPA9RTU",
            "versetak://join/K7QM 2XPA 9RTD",
            "versetak://join/K7QM_2XPA_9RTD",
            "versetak://join/K7QM2XPA9RT\u{c9}",
            "versetak://join/K7QM\u{2013}2XPA\u{2013}9RTD",
            // Bad nonces and other queries.
            "versetak://join/K7QM2XPA9RTD?",
            "versetak://join/K7QM2XPA9RTD?n",
            "versetak://join/K7QM2XPA9RTD?n=",
            "versetak://join/K7QM2XPA9RTD?n=abcdefg",
            "versetak://join/K7QM2XPA9RTD?n=abcd.efgh",
            "versetak://join/K7QM2XPA9RTD?n=abcdefg\u{e9}",
            "versetak://join/K7QM2XPA9RTD?n=abcdefgh/",
            "versetak://join/K7QM2XPA9RTD?n=abcdefgh&n=abcdefgh",
            "versetak://join/K7QM2XPA9RTD?n=abcdefgh?n=abcdefgh",
            "versetak://join/K7QM2XPA9RTD?N=abcdefgh",
            "versetak://join/K7QM2XPA9RTD?u=s1",
            "versetak://join/K7QM2XPA9RTD?p=abcdefgh",
            "versetak://join/K7QM2XPA9RTD?n=abcdefgh&p=abcdefgh",
            "versetak://join/K7QM2XPA9RTD?p=abcdefgh&n=abcdefgh",
            "versetak://join/K7QM2XPA9RTD?u=s1&n=abcdefgh",
            // Quotes, spaces, escapes, control characters.
            "\"versetak://leave\"",
            "versetak://leave\"",
            "versetak://leave\" unregister",
            "versetak://leave unregister",
            " versetak://leave",
            "versetak://leave ",
            "versetak://leave\n",
            "versetak://leave\0",
            "versetak://join/K7QM2XPA9RTD --record",
            "versetak://join/%4B7QM2XPA9RTD",
            "versetak://join%2FK7QM2XPA9RTD",
            "versetak://join/K7QM2XPA9RTD%20",
            "versetak://join/K7QM2XPA9RTD?n=abcdefgh%00",
            "versetak%3A//leave",
            "\u{fffd}ersetak://leave",
            // Over-long.
            &long_nonce,
            &long,
            &dashes,
        ] {
            assert_eq!(Link::parse(text), None, "{text:?}");
        }
    }

    #[test]
    fn a_link_is_written_as_it_is_read() {
        for link in [
            Some(Link::Leave),
            Some(Link::Open),
            join(None),
            join(Some("nonce-12")),
        ] {
            let text = link.as_ref().expect("a link").to_string();
            assert_eq!(Link::parse(&text), link, "{text}");
        }
    }
}
