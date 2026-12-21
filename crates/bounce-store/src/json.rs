//! Whether a string is JSON text, checked without recursion and without
//! building the value: a page may nest a megabyte of brackets.

/// True if `text` is exactly one JSON value (RFC 8259), with optional
/// whitespace around it. A `\u` escape may name a lone surrogate, as
/// `JSON.stringify` writes one for a string that holds one.
pub fn is_json(text: &str) -> bool {
    check(text.as_bytes()).is_some()
}

enum Expect {
    Value,
    /// A value, or the `]` of an empty array.
    ValueOrEnd,
    Key,
    /// A key, or the `}` of an empty object.
    KeyOrEnd,
    /// A `,` or the close of what we are in; at the top, the end.
    AfterValue,
}

fn check(b: &[u8]) -> Option<()> {
    // One byte per open container: `{` or `[`.
    let mut open: Vec<u8> = Vec::new();
    let mut expect = Expect::Value;
    let mut i = 0;
    loop {
        while matches!(b.get(i), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            i += 1;
        }
        let c = b.get(i).copied();
        match expect {
            Expect::Value | Expect::ValueOrEnd => match c? {
                b']' if matches!(expect, Expect::ValueOrEnd) => {
                    open.pop();
                    i += 1;
                    expect = Expect::AfterValue;
                }
                b'{' => {
                    open.push(b'{');
                    i += 1;
                    expect = Expect::KeyOrEnd;
                }
                b'[' => {
                    open.push(b'[');
                    i += 1;
                    expect = Expect::ValueOrEnd;
                }
                b'"' => {
                    i = string(b, i)?;
                    expect = Expect::AfterValue;
                }
                b'-' | b'0'..=b'9' => {
                    i = number(b, i)?;
                    expect = Expect::AfterValue;
                }
                _ => {
                    let word = [&b"true"[..], b"false", b"null"].into_iter().find(|w| b[i..].starts_with(w))?;
                    i += word.len();
                    expect = Expect::AfterValue;
                }
            },
            Expect::Key | Expect::KeyOrEnd => match c? {
                b'}' if matches!(expect, Expect::KeyOrEnd) => {
                    open.pop();
                    i += 1;
                    expect = Expect::AfterValue;
                }
                b'"' => {
                    i = string(b, i)?;
                    while matches!(b.get(i), Some(b' ' | b'\t' | b'\n' | b'\r')) {
                        i += 1;
                    }
                    if b.get(i) != Some(&b':') {
                        return None;
                    }
                    i += 1;
                    expect = Expect::Value;
                }
                _ => return None,
            },
            Expect::AfterValue => match (open.last(), c) {
                (None, None) => return Some(()),
                (Some(b'{'), Some(b',')) => {
                    i += 1;
                    expect = Expect::Key;
                }
                (Some(b'['), Some(b',')) => {
                    i += 1;
                    expect = Expect::Value;
                }
                (Some(b'{'), Some(b'}')) | (Some(b'['), Some(b']')) => {
                    open.pop();
                    i += 1;
                }
                _ => return None,
            },
        }
    }
}

/// The index after the string that opens at `b[i]`.
fn string(b: &[u8], mut i: usize) -> Option<usize> {
    i += 1;
    loop {
        match *b.get(i)? {
            b'"' => return Some(i + 1),
            b'\\' => match *b.get(i + 1)? {
                b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't' => i += 2,
                b'u' if b.get(i + 2..i + 6)?.iter().all(u8::is_ascii_hexdigit) => i += 6,
                _ => return None,
            },
            0..0x20 => return None,
            _ => i += 1,
        }
    }
}

/// The index after the number that starts at `b[i]`.
fn number(b: &[u8], mut i: usize) -> Option<usize> {
    let digits = |mut i: usize| {
        let start = i;
        while matches!(b.get(i), Some(b'0'..=b'9')) {
            i += 1;
        }
        (i > start).then_some(i)
    };
    if b.get(i) == Some(&b'-') {
        i += 1;
    }
    i = if b.get(i) == Some(&b'0') { i + 1 } else { digits(i)? };
    if b.get(i) == Some(&b'.') {
        i = digits(i + 1)?;
    }
    if matches!(b.get(i), Some(b'e' | b'E')) {
        i += 1;
        if matches!(b.get(i), Some(b'+' | b'-')) {
            i += 1;
        }
        i = digits(i)?;
    }
    Some(i)
}

#[cfg(test)]
mod tests {
    use super::is_json;

    #[test]
    fn accepts_json() {
        for ok in [
            "null", "true", "false", "0", "-0", "12", "-1.5e+10", "1E3", "0.0", "\"\"", "\"a\\n\\u00e9\\ud800\\/\"", "[]", "{}",
            " [ 1 , \"a\" , [ ] , { } , null ] ", "{\"a\":{\"b\":[1,2,{\"c\":null}]},\"d\":\"\"}", "\"é🦊\"", "\t1\r\n",
        ] {
            assert!(is_json(ok), "{ok:?}");
        }
    }

    #[test]
    fn rejects_everything_else() {
        for bad in [
            "", " ", "undefined", "NaN", "Infinity", "nul", "truefalse", "01", "1.", ".5", "-", "1e", "+1", "0x10", "'a'", "\"a",
            "\"\\x\"", "\"\\u12\"", "\"\t\"", "[", "]", "[1,]", "[,1]", "[1 2]", "{", "}", "{\"a\"}", "{\"a\":}", "{a:1}",
            "{\"a\":1,}", "{,}", "[}", "{]", "1 2", "[] []", "{\"a\":1}}", "// x\n1",
        ] {
            assert!(!is_json(bad), "{bad:?}");
        }
    }

    #[test]
    fn nesting_is_not_bounded_by_the_stack() {
        let deep = format!("{}{}", "[".repeat(500_000), "]".repeat(500_000));
        assert!(is_json(&deep));
        assert!(!is_json(&deep[1..]));
    }
}
