//! Op codes: generated, read from a person, shown.

use std::collections::HashSet;

use vt_hub::OpCode;

const ALPHABET: &str = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

#[test]
fn generated_codes_are_twelve_characters_of_the_alphabet() {
    let mut seen = HashSet::new();
    for _ in 0..2000 {
        let code = OpCode::generate();
        assert_eq!(code.as_str().len(), 12);
        assert!(code.as_str().chars().all(|c| ALPHABET.contains(c)));
        seen.extend(code.as_str().chars());
    }
    assert_eq!(seen.len(), 32, "every symbol turns up");
}

#[test]
fn generated_codes_differ_and_read_back() {
    let code = OpCode::generate();
    assert_ne!(code, OpCode::generate());
    assert_eq!(OpCode::parse(&code.to_string()), Some(code));
}

#[test]
fn case_spaces_and_dashes_do_not_matter() {
    let code = OpCode::parse("k7qm-2xpa 9rtd").unwrap();
    assert_eq!(Some(&code), OpCode::parse("K7QM2XPA9RTD").as_ref());
    assert_eq!(code.as_str(), "K7QM2XPA9RTD");
    assert_eq!(OpCode::parse(" K7QM-2XPA-9RTD\r\n"), Some(code));
}

#[test]
fn lookalike_letters_read_as_digits() {
    let code = OpCode::parse("OIL0-0000-0000").unwrap();
    assert_eq!(code.as_str(), "011000000000");
    assert_eq!(OpCode::parse("oil000000000"), Some(code));
}

#[test]
fn anything_else_is_not_a_code() {
    for text in [
        "",
        "K7QM-2XPA-9RT",
        "K7QM-2XPA-9RTDD",
        "U7QM-2XPA-9RTD",
        "K7QM/2XPA/9RTD",
        "\u{e9}7QM-2XPA-9RTD",
    ] {
        assert_eq!(OpCode::parse(text), None, "{text:?}");
    }
}

#[test]
fn shown_in_groups_of_four() {
    let code = OpCode::parse("K7QM2XPA9RTD").unwrap();
    assert_eq!(code.to_string(), "K7QM-2XPA-9RTD");
}
