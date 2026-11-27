//! SQLite access. Port of src/lib/db.ts: same file, same schema (ADR-007).
//! One shared connection behind a mutex, like the original's global better-sqlite3 handle.

use anyhow::{Context, Result};
use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{Connection, Params};
use serde_json::{Map, Value};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};

pub type Row = Map<String, Value>;

static DB: OnceLock<Mutex<Connection>> = OnceLock::new();
static DATA_DIR: OnceLock<PathBuf> = OnceLock::new();

const SCHEMA: &str = include_str!("schema.sql");

/// Open (or create) `<data_dir>/seo-forge.sqlite`. Safe to call once per process.
pub fn init(data_dir: &Path) -> Result<()> {
    let abs = std::path::absolute(data_dir).unwrap_or_else(|_| data_dir.to_path_buf());
    let data_dir = abs.as_path();
    std::fs::create_dir_all(data_dir).with_context(|| format!("create {}", data_dir.display()))?;
    let path = data_dir.join("seo-forge.sqlite");
    let conn = Connection::open(&path).with_context(|| format!("open {}", path.display()))?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.busy_timeout(std::time::Duration::from_secs(10))?;
    conn.execute_batch(SCHEMA)?;
    register_regexp(&conn)?;
    let c: i64 = conn.query_row("SELECT COUNT(*) FROM workspaces", [], |r| r.get(0))?;
    if c == 0 {
        conn.execute(
            "INSERT INTO workspaces (name, position) VALUES ('Default', 0)",
            [],
        )?;
    }
    let _ = DATA_DIR.set(data_dir.to_path_buf());
    let _ = DB.set(Mutex::new(conn));
    Ok(())
}

pub fn data_dir() -> PathBuf {
    DATA_DIR
        .get()
        .cloned()
        .unwrap_or_else(|| PathBuf::from("data"))
}

pub fn db_path() -> PathBuf {
    data_dir().join("seo-forge.sqlite")
}

/// `REGEXP` for GSC filters: JS `new RegExp(pattern, "i").test(value)`, 0 on a bad pattern.
fn register_regexp(conn: &Connection) -> Result<()> {
    use rusqlite::functions::FunctionFlags;
    use std::collections::HashMap;
    static CACHE: OnceLock<Mutex<HashMap<String, Option<fancy_regex::Regex>>>> = OnceLock::new();
    conn.create_scalar_function(
        "REGEXP",
        2,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |ctx| {
            let pattern = ctx
                .get::<Option<String>>(0)?
                .unwrap_or_else(|| "null".into());
            let value = ctx
                .get::<Option<String>>(1)
                .unwrap_or(None)
                .unwrap_or_default();
            let mut cache = CACHE
                .get_or_init(Default::default)
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let re = cache
                .entry(pattern.clone())
                .or_insert_with(|| fancy_regex::Regex::new(&format!("(?i){pattern}")).ok());
            Ok(re
                .as_ref()
                .map(|r| r.is_match(&value).unwrap_or(false) as i64)
                .unwrap_or(0))
        },
    )?;
    Ok(())
}

/// The shared connection. Never hold the guard across an `.await`.
pub fn conn() -> MutexGuard<'static, Connection> {
    // INFALLIBLE: init() runs before the server accepts requests; a poisoned lock is recovered.
    DB.get()
        .expect("db::init not called")
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

/// JS-compatible number: integral floats print as integers, like better-sqlite3 + JSON.stringify.
pub fn num(f: f64) -> Value {
    if f.is_finite() && f.fract() == 0.0 && f.abs() < 9.007_199_254_740_992e15 {
        Value::from(f as i64)
    } else {
        serde_json::Number::from_f64(f)
            .map(Value::Number)
            .unwrap_or(Value::Null)
    }
}

fn cell(v: ValueRef<'_>) -> Value {
    match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => Value::from(i),
        ValueRef::Real(f) => num(f),
        ValueRef::Text(t) => Value::String(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(b) => serde_json::json!({ "type": "Buffer", "data": b }),
    }
}

/// All rows as JSON objects (column order kept).
pub fn all<P: Params>(sql: &str, p: P) -> Result<Vec<Value>> {
    let c = conn();
    let mut st = c.prepare_cached(sql)?;
    let names: Vec<String> = st.column_names().map(|s| s.to_string()).collect();
    let mut rows = st.query(p)?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let mut m = Map::with_capacity(names.len());
        for (i, n) in names.iter().enumerate() {
            m.insert(n.clone(), cell(r.get_ref(i)?));
        }
        out.push(Value::Object(m));
    }
    Ok(out)
}

/// First row, or None.
pub fn get<P: Params>(sql: &str, p: P) -> Result<Option<Value>> {
    Ok(all(sql, p)?.into_iter().next())
}

/// Execute; returns (changes, last_insert_rowid).
pub fn run<P: Params>(sql: &str, p: P) -> Result<(usize, i64)> {
    let c = conn();
    let n = c.prepare_cached(sql)?.execute(p)?;
    Ok((n, c.last_insert_rowid()))
}

/// First column of the first row as i64 (COUNT(*) and friends); 0 when NULL or missing.
pub fn int<P: Params>(sql: &str, p: P) -> Result<i64> {
    let c = conn();
    let mut st = c.prepare_cached(sql)?;
    let mut rows = st.query(p)?;
    Ok(match rows.next()? {
        Some(r) => match r.get_ref(0)? {
            ValueRef::Integer(i) => i,
            ValueRef::Real(f) => f as i64,
            _ => 0,
        },
        None => 0,
    })
}

/// First column of the first row as an optional string.
pub fn text<P: Params>(sql: &str, p: P) -> Result<Option<String>> {
    let c = conn();
    let mut st = c.prepare_cached(sql)?;
    let mut rows = st.query(p)?;
    Ok(match rows.next()? {
        Some(r) => match r.get_ref(0)? {
            ValueRef::Text(t) => Some(String::from_utf8_lossy(t).into_owned()),
            ValueRef::Integer(i) => Some(i.to_string()),
            ValueRef::Real(f) => Some(f.to_string()),
            _ => None,
        },
        None => None,
    })
}

/// Run `f` inside one transaction.
pub fn tx<T>(f: impl FnOnce(&rusqlite::Transaction<'_>) -> Result<T>) -> Result<T> {
    let mut c = conn();
    let t = c.transaction()?;
    let out = f(&t)?;
    t.commit()?;
    Ok(out)
}

/// A JSON value as an SQL parameter, the way better-sqlite3 binds JS values.
pub fn sql(v: &Value) -> SqlValue {
    match v {
        Value::Null => SqlValue::Null,
        Value::Bool(b) => SqlValue::Integer(*b as i64),
        Value::Number(n) => n
            .as_i64()
            .map(SqlValue::Integer)
            .unwrap_or_else(|| SqlValue::Real(n.as_f64().unwrap_or(0.0))),
        Value::String(s) => SqlValue::Text(s.clone()),
        other => SqlValue::Text(other.to_string()),
    }
}

/// `new Date().toISOString().replace("T", " ").slice(0, 19)`
pub fn now_iso() -> String {
    chrono::Utc::now().format("%Y-%m-%d %H:%M:%S").to_string()
}

/// `j(s, fallback)`: parse a JSON column, or the fallback.
pub fn j(v: &Value, fallback: Value) -> Value {
    match v {
        Value::String(s) => serde_json::from_str(s).unwrap_or(fallback),
        Value::Null => fallback,
        other => other.clone(),
    }
}

/// Append a line to `run_logs`.
pub fn log(owner_type: &str, owner_id: i64, message: &str, level: &str) {
    let _ = run(
        "INSERT INTO run_logs (owner_type, owner_id, level, message) VALUES (?,?,?,?)",
        rusqlite::params![owner_type, owner_id, level, message],
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn integral_floats_print_as_ints() {
        assert_eq!(num(2.0).to_string(), "2");
        assert_eq!(num(0.0012).to_string(), "0.0012");
        assert_eq!(num(f64::NAN), Value::Null);
    }
}
