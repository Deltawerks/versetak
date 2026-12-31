//! Op codes: how they are made, read and shown.

use std::fmt;

/// The symbols a code is made of: digits and capitals without I, L, O and U.
const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const LENGTH: usize = 12;

/// An op's 12-character code, which is also its id in the database.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OpCode(String);

impl OpCode {
    /// A new random code. The code is the only thing that keeps strangers out of an op, so it
    /// comes from the operating system's random generator.
    ///
    /// # Panics
    /// If the operating system cannot supply random bytes.
    pub fn generate() -> OpCode {
        OpCode(random::<LENGTH>())
    }

    /// Reads a code as a person types it: case, spaces and dashes do not matter, `O` is read as
    /// `0`, and `I` and `L` as `1`. `None` when the text is not a code.
    pub fn parse(text: &str) -> Option<OpCode> {
        let mut code = String::with_capacity(LENGTH);
        for c in text.chars().filter(|c| !c.is_whitespace() && *c != '-') {
            let c = match c.to_ascii_uppercase() {
                'O' => '0',
                'I' | 'L' => '1',
                c => c,
            };
            if code.len() == LENGTH || !c.is_ascii() || !ALPHABET.contains(&(c as u8)) {
                return None;
            }
            code.push(c);
        }
        (code.len() == LENGTH).then_some(OpCode(code))
    }

    /// The 12 characters without dashes.
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// So many random symbols from the operating system's generator.
///
/// # Panics
/// If the operating system cannot supply random bytes.
pub(crate) fn random<const N: usize>() -> String {
    let mut bytes = [0u8; N];
    getrandom::fill(&mut bytes).expect("the operating system supplies random bytes");
    // 256 is a multiple of 32, so the remainder favours no symbol.
    let symbol = |byte: &u8| ALPHABET[usize::from(*byte) % ALPHABET.len()] as char;
    bytes.iter().map(symbol).collect()
}

impl fmt::Display for OpCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}-{}-{}", &self.0[..4], &self.0[4..8], &self.0[8..])
    }
}
