//! Port of src/lib/util.ts (server-side helpers).

use futures::{Future, StreamExt, stream};
use serde_json::Value;

/// `domainOf(url)`: hostname without `www.`, lowercased.
pub fn domain_of(u: &str) -> String {
    let with_scheme = if u.starts_with("http") {
        u.to_string()
    } else {
        format!("https://{u}")
    };
    match url::Url::parse(&with_scheme)
        .ok()
        .and_then(|x| x.host_str().map(|h| h.to_string()))
    {
        Some(h) => h.strip_prefix("www.").unwrap_or(&h).to_lowercase(),
        None => {
            let s = u
                .strip_prefix("https://")
                .or_else(|| u.strip_prefix("http://"))
                .unwrap_or(u);
            let s = s.strip_prefix("www.").unwrap_or(s);
            s.split('/').next().unwrap_or("").to_lowercase()
        }
    }
}

pub fn clean_domain(input: &str) -> String {
    domain_of(input.trim())
}

pub fn matches_domain(u: &str, domain: &str, include_subdomains: bool) -> bool {
    let h = domain_of(u);
    let d = clean_domain(domain);
    h == d || (include_subdomains && h.ends_with(&format!(".{d}")))
}

/// Unique trimmed non-empty lines, first occurrence order.
pub fn parse_lines(s: &str) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    s.split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l).trim().to_string())
        .filter(|l| !l.is_empty() && seen.insert(l.clone()))
        .collect()
}

pub fn chunk<T: Clone>(arr: &[T], n: usize) -> Vec<Vec<T>> {
    arr.chunks(n.max(1)).map(|c| c.to_vec()).collect()
}

pub fn slug(s: &str) -> String {
    let lower = s.to_lowercase();
    let mut out = String::new();
    let mut dash = false;
    for ch in lower.chars() {
        if ch.is_ascii_lowercase() || ch.is_ascii_digit() {
            out.push(ch);
            dash = false;
        } else if !dash {
            out.push('-');
            dash = true;
        }
    }
    let out = out.strip_prefix('-').unwrap_or(&out).to_string();
    out.strip_suffix('-').unwrap_or(&out).to_string()
}

pub fn today_iso() -> String {
    chrono::Utc::now().format("%Y-%m-%d").to_string()
}

pub fn days_ago_iso(n: i64) -> String {
    (chrono::Utc::now() - chrono::Duration::days(n))
        .format("%Y-%m-%d")
        .to_string()
}

/// `normUrl`: host without www + path without trailing slashes, lowercased.
pub fn norm_url(u: Option<&str>) -> String {
    let Some(u) = u.filter(|s| !s.is_empty()) else {
        return String::new();
    };
    match url::Url::parse(u) {
        Ok(x) => {
            let host = x.host_str().unwrap_or("");
            let host = host.strip_prefix("www.").unwrap_or(host).to_lowercase();
            format!("{}{}", host, x.path().trim_end_matches('/')).to_lowercase()
        }
        Err(_) => u.to_lowercase(),
    }
}

/// `pMap`: run `f` over items with bounded concurrency, results in input order.
pub async fn p_map<T, R, F, Fut>(items: Vec<T>, concurrency: usize, f: F) -> Vec<R>
where
    F: Fn(T, usize) -> Fut,
    Fut: Future<Output = R>,
{
    stream::iter(items.into_iter().enumerate().map(|(i, t)| f(t, i)))
        .buffered(concurrency.max(1))
        .collect()
        .await
}

/// JS `Number(v)` for request values, with a default for NaN.
pub fn num(v: &Value, d: f64) -> f64 {
    let n = match v {
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) if s.trim().is_empty() => 0.0,
        Value::String(s) => s.trim().parse::<f64>().unwrap_or(f64::NAN),
        Value::Bool(b) => *b as i64 as f64,
        Value::Null => 0.0,
        _ => f64::NAN,
    };
    if n.is_finite() { n } else { d }
}

/// `toCsv(rows, columns?)`
pub fn to_csv(rows: &[Value], columns: Option<&[String]>) -> String {
    if rows.is_empty() {
        return String::new();
    }
    let cols: Vec<String> = match columns {
        Some(c) => c.to_vec(),
        None => {
            let mut v: Vec<String> = Vec::new();
            for r in rows {
                if let Some(o) = r.as_object() {
                    for k in o.keys() {
                        if !v.contains(k) {
                            v.push(k.clone());
                        }
                    }
                }
            }
            v
        }
    };
    let esc = |v: Option<&Value>| -> String {
        let s = match v {
            None | Some(Value::Null) => return String::new(),
            Some(Value::String(s)) => s.clone(),
            Some(v @ (Value::Object(_) | Value::Array(_))) => v.to_string(),
            Some(v) => v.to_string(),
        };
        if s.contains(['"', ',', '\n', '\r']) {
            format!("\"{}\"", s.replace('"', "\"\""))
        } else {
            s
        }
    };
    let mut lines = vec![cols.join(",")];
    for r in rows {
        lines.push(
            cols.iter()
                .map(|c| esc(r.get(c)))
                .collect::<Vec<_>>()
                .join(","),
        );
    }
    lines.join("\n")
}

/// JS truthiness of a JSON value.
pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn domains() {
        assert_eq!(domain_of("https://WWW.Example.com/a"), "example.com");
        assert_eq!(domain_of("example.com/x"), "example.com");
        assert!(matches_domain(
            "https://blog.example.com/",
            "example.com",
            true
        ));
        assert!(!matches_domain(
            "https://blog.example.com/",
            "example.com",
            false
        ));
    }
    #[test]
    fn lines_and_slug() {
        assert_eq!(parse_lines("a\r\n b \n\na\n"), vec!["a", "b"]);
        assert_eq!(slug("  Hello, World! "), "hello-world");
        assert_eq!(norm_url(Some("https://www.A.com/Path/?q=1")), "a.com/path");
    }
}
