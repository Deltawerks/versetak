//! Printing that cannot fail. The standard macros panic when the stream is a pipe whose reader
//! has gone, and nothing printed is worth ending a session for.

/// `eprintln!`, ignoring a stderr that cannot be written to.
macro_rules! say {
    ($($message:tt)*) => {{
        use std::io::Write as _;
        let _ = writeln!(std::io::stderr().lock(), $($message)*);
    }};
}

/// `println!`, ignoring a stdout that cannot be written to.
macro_rules! tell {
    ($($message:tt)*) => {{
        use std::io::Write as _;
        let _ = writeln!(std::io::stdout().lock(), $($message)*);
    }};
}
