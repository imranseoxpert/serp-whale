//! Small helpers that keep JavaScript semantics where ports read loosely-typed JSON:
//! `a ?? b`, `String(x)`, `Number(x)`, and copying only the keys that are present (JS omits
//! `undefined` fields from JSON, but keeps `null`).

use serde_json::{Map, Value};

/// `a ?? b` over JSON (missing and null both fall through).
pub fn or<'a>(a: &'a Value, b: &'a Value) -> &'a Value {
    if a.is_null() { b } else { a }
}

/// JS `String(v)` for a value that is known to be present.
pub fn string(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::String(s) => s.clone(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => number_to_string(n.as_f64().unwrap_or(0.0)),
        Value::Array(a) => a
            .iter()
            .map(|x| {
                if x.is_null() {
                    String::new()
                } else {
                    string(x)
                }
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

/// `String(v ?? d)`
pub fn str_or(v: &Value, d: &str) -> String {
    if v.is_null() {
        d.to_string()
    } else {
        string(v)
    }
}

/// `v as string ?? null`: the string, or None for null/missing (non-strings are stringified).
pub fn opt_str(v: &Value) -> Option<String> {
    if v.is_null() { None } else { Some(string(v)) }
}

/// JS number → string (integers without `.0`).
pub fn number_to_string(f: f64) -> String {
    if f.is_nan() {
        "NaN".into()
    } else if f.is_infinite() {
        if f > 0.0 {
            "Infinity".into()
        } else {
            "-Infinity".into()
        }
    } else if f.fract() == 0.0 && f.abs() < 1e21 {
        format!("{}", f as i64)
    } else {
        format!("{f}")
    }
}

/// JS `Number(v)` (NaN for non-numeric).
pub fn number(v: &Value) -> f64 {
    match v {
        Value::Null => 0.0,
        Value::Bool(b) => *b as i64 as f64,
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                0.0
            } else {
                t.parse::<f64>().unwrap_or(f64::NAN)
            }
        }
        _ => f64::NAN,
    }
}

/// `Number(v ?? d)` as JSON (NaN → null, integral → integer).
pub fn num_or(v: &Value, d: f64) -> Value {
    crate::db::num(if v.is_null() { d } else { number(v) })
}

/// Copy only the keys present in `src` (null included), in the given order.
pub fn pick(src: &Value, keys: &[&str]) -> Value {
    let mut m = Map::new();
    for k in keys {
        if let Some(v) = src.get(*k) {
            m.insert((*k).to_string(), v.clone());
        }
    }
    Value::Object(m)
}

/// `arr ?? []` as a slice.
pub fn arr(v: &Value) -> &[Value] {
    v.as_array().map(|a| a.as_slice()).unwrap_or(&[])
}

/// Insert `k: v` unless `v` is None (JS `undefined`).
pub fn put(m: &mut Map<String, Value>, k: &str, v: Option<Value>) {
    if let Some(v) = v {
        m.insert(k.to_string(), v);
    }
}

/// JS `x.toFixed(d)`: exact decimal value, ties rounded away from zero (Rust's `{:.d}` rounds ties to even).
pub fn to_fixed(x: f64, d: usize) -> String {
    if !x.is_finite() {
        return number_to_string(x);
    }
    if x.abs() >= 1e21 {
        return number_to_string(x);
    }
    let neg = x < 0.0;
    // 60 fractional digits are enough to see the exact tie for any d we use.
    let exact = format!("{:.60}", x.abs());
    let (int_part, frac) = exact.split_once('.').unwrap_or((exact.as_str(), ""));
    let mut digits: Vec<u8> = int_part
        .bytes()
        .chain(frac.bytes().take(d))
        .map(|b| b - b'0')
        .collect();
    let round_up = frac.as_bytes().get(d).is_some_and(|b| *b >= b'5');
    if round_up {
        let mut i = digits.len();
        loop {
            if i == 0 {
                digits.insert(0, 1);
                break;
            }
            i -= 1;
            if digits[i] == 9 {
                digits[i] = 0;
            } else {
                digits[i] += 1;
                break;
            }
        }
    }
    let s: String = digits.iter().map(|b| (b + b'0') as char).collect();
    let (ip, fp) = s.split_at(s.len() - d);
    let body = if d == 0 {
        ip.to_string()
    } else {
        format!("{ip}.{fp}")
    };
    if neg { format!("-{body}") } else { body }
}

/// `Number(x.toFixed(d))` as JSON.
pub fn fixed_num(x: f64, d: usize) -> Value {
    crate::db::num(to_fixed(x, d).parse().unwrap_or(x))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn js_semantics() {
        assert_eq!(string(&json!(3.0)), "3");
        assert_eq!(string(&json!(0.5)), "0.5");
        assert_eq!(str_or(&Value::Null, ""), "");
        assert!(number(&json!("x")).is_nan());
        assert_eq!(
            pick(&json!({"a":1,"c":null}), &["a", "b", "c"]),
            json!({"a":1,"c":null})
        );
        assert_eq!(to_fixed(0.25, 1), "0.3");
        assert_eq!(to_fixed(1.005, 2), "1.00");
        assert_eq!(to_fixed(2.5, 0), "3");
        assert_eq!(to_fixed(-1.25, 1), "-1.3");
        assert_eq!(to_fixed(9.995, 2), "9.99");
        assert_eq!(to_fixed(99.96, 1), "100.0");
        assert_eq!(to_fixed(-0.04, 1), "-0.0");
        assert_eq!(to_fixed(-0.0, 2), "0.00");
        assert_eq!(to_fixed(1e-7, 3), "0.000");
    }
}
