//! Ports of src/lib/tools/{backups,share}.ts and the routes backups, share/[token], shared-reports, team.
//! Backup files keep the original format: `SFENC1` + 16-byte IV + 16-byte GCM tag + ciphertext,
//! key = scrypt(app password, "seo-forge-backup", N=16384, r=8, p=1, 32 bytes).

use crate::api::{ApiError, ApiResult, Req, ok};
use crate::js::{arr, or, str_or};
use crate::{db, dfs, scheduler, settings, util};
use anyhow::{Result, anyhow, bail};
use axum::extract::{FromRequest, Multipart, Path, Request};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::get;
use axum::{Json, Router};
use hmac::{Hmac, KeyInit, Mac};
use rusqlite::params;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub fn router() -> Router {
    Router::new()
        .route("/api/backups", get(backups_get).post(backups_post))
        .route("/api/share/{token}", get(share_get))
        .route(
            "/api/shared-reports",
            get(shares_get).post(shares_post).delete(shares_delete),
        )
        .route(
            "/api/team",
            get(team_get).post(team_post).delete(team_delete),
        )
}

pub fn init() {
    scheduler::register_job("backup", || Box::pin(async { run_scheduled_backup() }));
}

fn random_hex(n: usize) -> String {
    let bytes: Vec<u8> = (0..n).map(|_| rand::random::<u8>()).collect();
    hex::encode(bytes)
}

/* ---------------- encryption ---------------- */

type Gcm16 = aes_gcm::AesGcm<aes_gcm::aes::Aes256, aes_gcm::aead::consts::U16>;

fn backup_key() -> Result<[u8; 32]> {
    let pw = settings::get_or_empty("app_password");
    let pw = if pw.is_empty() {
        "seo-forge-default-key".to_string()
    } else {
        pw
    };
    let mut out = [0u8; 32];
    let p = scrypt::Params::new(14, 8, 1).map_err(|e| anyhow!("{e}"))?;
    scrypt::scrypt(pw.as_bytes(), b"seo-forge-backup", &p, &mut out).map_err(|e| anyhow!("{e}"))?;
    Ok(out)
}

pub fn encrypt(buf: &[u8]) -> Result<Vec<u8>> {
    use aes_gcm::aead::Aead;
    let key = backup_key()?;
    let iv: [u8; 16] = rand::random();
    let cipher = Gcm16::new_from_slice(&key).map_err(|e| anyhow!("{e}"))?;
    let sealed = cipher
        .encrypt((&iv).into(), buf)
        .map_err(|e| anyhow!("{e}"))?;
    let (ct, tag) = sealed.split_at(sealed.len() - 16);
    Ok([b"SFENC1".as_slice(), &iv, tag, ct].concat())
}

pub fn decrypt(buf: &[u8]) -> Result<Vec<u8>> {
    use aes_gcm::aead::Aead;
    if buf.len() < 38 || &buf[..6] != b"SFENC1" {
        return Ok(buf.to_vec());
    }
    let (iv, tag, data) = (&buf[6..22], &buf[22..38], &buf[38..]);
    let cipher = Gcm16::new_from_slice(&backup_key()?).map_err(|e| anyhow!("{e}"))?;
    let sealed = [data, tag].concat();
    let nonce: [u8; 16] = iv.try_into().map_err(|_| anyhow!("bad iv"))?;
    cipher
        .decrypt((&nonce).into(), sealed.as_slice())
        .map_err(|_| anyhow!("Unsupported state or unable to authenticate data"))
}

/* ---------------- S3 (SigV4) ---------------- */

fn sha256_hex(b: &[u8]) -> String {
    hex::encode(Sha256::digest(b))
}

fn hmac(key: &[u8], msg: &str) -> Vec<u8> {
    // INFALLIBLE: HMAC accepts any key length.
    let mut m = Hmac::<Sha256>::new_from_slice(key).expect("hmac key");
    m.update(msg.as_bytes());
    m.finalize().into_bytes().to_vec()
}

fn s3_encode(s: &str, keep_slash: bool) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) || (keep_slash && b == b'/') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// One signed S3 request. `key` is the object key (may be empty), `query` pairs are signed too.
async fn s3_request(
    method: &str,
    key: &str,
    query: &[(&str, &str)],
    body: Vec<u8>,
) -> Result<(u16, String)> {
    let bucket = settings::get_or_empty("backup_s3_bucket");
    let region = settings::get("backup_s3_region", "auto");
    let endpoint = settings::get_or_empty("backup_s3_endpoint");
    let (ak, sk) = (
        settings::get_or_empty("backup_s3_key"),
        settings::get_or_empty("backup_s3_secret"),
    );
    let (base, path) = if endpoint.is_empty() {
        (
            format!("https://{bucket}.s3.{region}.amazonaws.com"),
            format!("/{}", s3_encode(key, true)),
        )
    } else {
        (
            endpoint.trim_end_matches('/').to_string(),
            format!("/{}/{}", s3_encode(&bucket, false), s3_encode(key, true)),
        )
    };
    let path = if key.is_empty() {
        path.trim_end_matches('/').to_string()
    } else {
        path
    };
    let path = if path.is_empty() { "/".into() } else { path };
    let host = url::Url::parse(&base)?
        .host_str()
        .map(|h| h.to_string())
        .unwrap_or_default();
    let host = match url::Url::parse(&base)?.port() {
        Some(p) => format!("{host}:{p}"),
        None => host,
    };
    let now = chrono::Utc::now();
    let (amz_date, date) = (
        now.format("%Y%m%dT%H%M%SZ").to_string(),
        now.format("%Y%m%d").to_string(),
    );
    let payload_hash = sha256_hex(&body);
    let mut q: Vec<(String, String)> = query
        .iter()
        .map(|(k, v)| (s3_encode(k, false), s3_encode(v, false)))
        .collect();
    q.sort();
    let canonical_query = q
        .iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("&");
    let canonical = format!(
        "{method}\n{path}\n{canonical_query}\nhost:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n\nhost;x-amz-content-sha256;x-amz-date\n{payload_hash}"
    );
    let scope = format!("{date}/{region}/s3/aws4_request");
    let to_sign = format!(
        "AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{}",
        sha256_hex(canonical.as_bytes())
    );
    let k = hmac(
        &hmac(
            &hmac(&hmac(format!("AWS4{sk}").as_bytes(), &date), &region),
            "s3",
        ),
        "aws4_request",
    );
    let sig = hex::encode(hmac(&k, &to_sign));
    let auth = format!(
        "AWS4-HMAC-SHA256 Credential={ak}/{scope}, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature={sig}"
    );
    let url = if canonical_query.is_empty() {
        format!("{base}{path}")
    } else {
        format!("{base}{path}?{canonical_query}")
    };
    let r = dfs::http()
        .request(reqwest::Method::from_bytes(method.as_bytes())?, url)
        .header("x-amz-date", amz_date)
        .header("x-amz-content-sha256", payload_hash)
        .header("authorization", auth)
        .body(body)
        .send()
        .await?;
    let status = r.status().as_u16();
    let text = r.text().await.unwrap_or_default();
    if status >= 300 {
        bail!(
            "S3 {status}: {}",
            text.chars().take(200).collect::<String>()
        );
    }
    Ok((status, text))
}

/* ---------------- backups ---------------- */

fn backup_dir() -> std::path::PathBuf {
    let d = settings::get_or_empty("backup_dir");
    if d.is_empty() {
        db::data_dir().join("backups")
    } else {
        std::path::PathBuf::from(d)
    }
}

fn snapshot_bytes() -> Result<Vec<u8>> {
    let tmp = db::data_dir().join(format!(
        "backup-{}.sqlite",
        chrono::Utc::now().timestamp_millis()
    ));
    {
        let c = db::conn();
        let mut dst = rusqlite::Connection::open(&tmp)?;
        rusqlite::backup::Backup::new(&c, &mut dst)?.run_to_completion(
            256,
            std::time::Duration::from_millis(0),
            None,
        )?;
    }
    let buf = std::fs::read(&tmp)?;
    let _ = std::fs::remove_file(&tmp);
    Ok(buf)
}

pub async fn create_backup(destination: &str) -> Result<Value> {
    let mut buf = snapshot_bytes()?;
    let enc = settings::get_or_empty("backup_encrypt") == "1";
    if enc {
        buf = encrypt(&buf)?;
    }
    let stamp: String = chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string()
        .replace([':', '.'], "-")
        .chars()
        .take(19)
        .collect();
    let name = format!("seo-forge-{stamp}.sqlite{}", if enc { ".enc" } else { "" });
    let size = buf.len() as i64;
    let res: Result<String> = async {
        if destination == "s3" {
            let bucket = settings::get_or_empty("backup_s3_bucket");
            s3_request("PUT", &format!("seo-forge/{name}"), &[], buf.clone()).await?;
            let (_, xml) = s3_request(
                "GET",
                "",
                &[("list-type", "2"), ("prefix", "seo-forge/")],
                vec![],
            )
            .await?;
            let re = regex::Regex::new(r"<Key>([^<]+)</Key>")?;
            let mut keys: Vec<String> = re
                .captures_iter(&xml)
                .map(|c| c[1].replace("&amp;", "&"))
                .collect();
            keys.sort();
            while keys.len() > 14 {
                let k = keys.remove(0);
                s3_request("DELETE", &k, &[], vec![]).await?;
            }
            Ok(format!("s3://{bucket}/seo-forge/{name}"))
        } else {
            let dir = backup_dir();
            std::fs::create_dir_all(&dir)?;
            let path = dir.join(&name);
            std::fs::write(&path, &buf)?;
            let mut files: Vec<String> = std::fs::read_dir(&dir)?
                .filter_map(|e| e.ok())
                .map(|e| e.file_name().to_string_lossy().to_string())
                .filter(|f| f.starts_with("seo-forge-"))
                .collect();
            files.sort();
            while files.len() > 14 {
                let _ = std::fs::remove_file(dir.join(files.remove(0)));
            }
            Ok(path.display().to_string())
        }
    }
    .await;
    match res {
        Ok(stored) => {
            db::run(
                "INSERT INTO backups (destination, path, size, status) VALUES (?,?,?,?)",
                params![destination, stored, size, "ok"],
            )?;
            Ok(json!({ "path": stored, "size": size }))
        }
        Err(e) => {
            db::run(
                "INSERT INTO backups (destination, path, size, status, error) VALUES (?,?,?,?,?)",
                params![destination, name, size, "error", e.to_string()],
            )?;
            Err(e)
        }
    }
}

pub fn local_backup_files() -> Result<Value> {
    let dir = backup_dir();
    if !dir.exists() {
        return Ok(json!([]));
    }
    let mut files: Vec<String> = std::fs::read_dir(&dir)?
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|f| f.starts_with("seo-forge-"))
        .collect();
    files.sort();
    files.reverse();
    Ok(Value::Array(
        files
            .into_iter()
            .map(|f| {
                let p = dir.join(&f);
                let size = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                json!({ "name": f, "path": p.display().to_string(), "size": size })
            })
            .collect(),
    ))
}

pub fn restore_from(buf: &[u8]) -> Result<Value> {
    let data = decrypt(buf)?;
    if data.len() < 16 || &data[..16] != b"SQLite format 3\0" {
        bail!("Not a valid SQLite backup (wrong app password for an encrypted file?)");
    }
    let target = format!("{}.restore", db::db_path().display());
    std::fs::write(&target, data)?;
    Ok(
        json!({ "staged": target, "note": "Stop the app, replace data/seo-forge.sqlite with the .restore file (remove the -wal/-shm files), then start the app again." }),
    )
}

pub fn run_scheduled_backup() -> Result<()> {
    let days = crate::js::number(&json!(settings::get("backup_days", "0")));
    if days == 0.0 || days.is_nan() {
        return Ok(());
    }
    if let Some(last) = db::text(
        "SELECT created_at FROM backups WHERE status='ok' ORDER BY id DESC LIMIT 1",
        [],
    )? {
        let t = chrono::NaiveDateTime::parse_from_str(&last, "%Y-%m-%d %H:%M:%S")
            .map(|d| d.and_utc().timestamp_millis())
            .unwrap_or(0);
        if ((chrono::Utc::now().timestamp_millis() - t) as f64) < days * 86400000.0 {
            return Ok(());
        }
    }
    let dest = if settings::get_or_empty("backup_s3_bucket").is_empty() {
        "local"
    } else {
        "s3"
    };
    tokio::spawn(async move {
        if let Err(e) = create_backup(dest).await {
            tracing::error!("backup: {e}");
        }
    });
    Ok(())
}

async fn backups_get(_r: Req) -> ApiResult {
    ok(
        json!({ "history": db::all("SELECT * FROM backups ORDER BY id DESC LIMIT 50", [])?, "files": local_backup_files()? }),
    )
}

async fn backups_post(req: Request) -> ApiResult {
    let ct = req
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    if ct.contains("multipart/form-data") {
        let mut mp = Multipart::from_request(req, &())
            .await
            .map_err(|e| anyhow!("{e}"))?;
        while let Some(f) = mp.next_field().await.map_err(|e| anyhow!("{e}"))? {
            if f.name() == Some("file") {
                let bytes = f.bytes().await.map_err(|e| anyhow!("{e}"))?;
                return ok(restore_from(&bytes)?);
            }
        }
        return Err(anyhow!("No file").into());
    }
    let r = Req::from_request(req, &()).await?;
    if util::truthy(r.b("restorePath")) {
        return ok(restore_from(&std::fs::read(crate::js::string(
            r.b("restorePath"),
        ))?)?);
    }
    ok(create_backup(&r.b_nn("destination", "local")).await?)
}

/* ---------------- share links ---------------- */

pub fn create_share(
    owner_type: &Value,
    owner_id: &Value,
    password: &Value,
    title: &Value,
    logo: &Value,
) -> Result<String> {
    let token = random_hex(12);
    let pw = if util::truthy(password) {
        Some(sha256_hex(crate::js::string(password).as_bytes()))
    } else {
        None
    };
    db::run(
        "INSERT INTO shared_reports (token, owner_type, owner_id, password, title, logo) VALUES (?,?,?,?,?,?)",
        params![
            token,
            db::sql(owner_type),
            db::sql(owner_id),
            pw,
            db::sql(title),
            db::sql(logo)
        ],
    )?;
    Ok(token)
}

async fn share_get(Path(token): Path<String>, r: Req) -> ApiResult {
    let Some(s) = db::get("SELECT * FROM shared_reports WHERE token=?", params![token])? else {
        return Err(anyhow!("Report not found").into());
    };
    let pw = r.q("pw").unwrap_or("");
    if !s["password"].is_null()
        && (pw.is_empty() || sha256_hex(pw.as_bytes()) != str_or(&s["password"], ""))
    {
        return Ok((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "locked": true, "title": s["title"] })),
        )
            .into_response());
    }
    let logo = if s["logo"].is_null() {
        json!(settings::get_or_empty("brand_logo"))
    } else {
        s["logo"].clone()
    };
    let brand = json!({ "name": settings::get("brand_name", "SERP Whale"), "logo": logo });
    let oid = s["owner_id"].as_i64().unwrap_or(0);
    let title = |fallback: &Value| or(&s["title"], fallback).clone();
    let kind = str_or(&s["owner_type"], "");
    let data = match kind.as_str() {
        "rank_tracker" => {
            let o = crate::tools::rank_tracker::overview(oid, None, None)?;
            let t = &o["tracker"];
            let rows: Vec<Value> = arr(&o["rows"])
                .iter()
                .map(|r| json!({ "keyword": r["keyword"], "position": r["position"], "prev_position": r["prev_position"], "diff": r["diff"], "start_position": r["start_position"], "url": r["url"], "volume": r["volume"], "history": r["history"] }))
                .collect();
            (
                title(&t["name"]),
                json!({ "tracker": { "name": t["name"], "domain": t["domain"], "location_name": t["location_name"], "device": t["device"] }, "series": o["series"], "distribution": o["distribution"], "rows": rows }),
            )
        }
        "gmb_tracker" => {
            let o = crate::tools::gmb_tracker::gmb_overview(oid)?;
            let t = &o["tracker"];
            let mut grids = serde_json::Map::new();
            if let Some(last_id) = o.get("last").and_then(|l| l["id"].as_f64()) {
                for k in arr(&t["keywords"]) {
                    let kw = str_or(&k["keyword"], "undefined");
                    let g = crate::tools::gmb_tracker::snapshot_grid(last_id, &kw)?;
                    grids.insert(kw, json!(arr(&g).iter().map(|x| json!({ "point_index": x["point_index"], "lat": x["lat"], "lng": x["lng"], "rank": x["rank"] })).collect::<Vec<_>>()));
                }
            }
            let snaps: Vec<Value> = arr(&o["snapshots"])
                .iter()
                .filter(|x| x["status"] == "done")
                .cloned()
                .collect();
            let mut d = serde_json::Map::new();
            d.insert("tracker".into(), json!({ "name": t["name"], "business_name": t["business_name"], "lat": t["lat"], "lng": t["lng"], "grid": t["grid"], "keywords": t["keywords"] }));
            d.insert("snapshots".into(), json!(snaps));
            crate::js::put(&mut d, "last", o.get("last").cloned());
            d.insert("perKeyword".into(), o["perKeyword"].clone());
            d.insert("grids".into(), Value::Object(grids));
            (title(&t["name"]), Value::Object(d))
        }
        "llm_tracker" => {
            let o = crate::tools::llm_tracker::llm_overview(oid)?;
            let mut d = serde_json::Map::new();
            d.insert("main".into(), o["main"].clone());
            crate::js::put(&mut d, "me", o.get("me").cloned());
            for k in ["stats", "series", "termRows"] {
                d.insert(k.into(), o[k].clone());
            }
            d.insert(
                "domains".into(),
                json!(
                    arr(&o["domains"])
                        .iter()
                        .take(20)
                        .cloned()
                        .collect::<Vec<_>>()
                ),
            );
            (title(&o["tracker"]["name"]), Value::Object(d))
        }
        "ai_visibility" => {
            let rep = crate::reports::get(oid)?
                .ok_or_else(|| anyhow!("Cannot read properties of undefined (reading 'config')"))?;
            let cfg: Value = serde_json::from_str(rep["config"].as_str().unwrap_or("{}"))?;
            (
                title(&rep["name"]),
                json!({ "config": cfg, "summary": crate::tools::ai_visibility::summarize(oid)? }),
            )
        }
        _ => return Err(ApiError::from(anyhow!("Unsupported report type"))),
    };
    ok(json!({ "type": kind, "title": data.0, "brand": brand, "data": data.1 }))
}

async fn shares_get(_r: Req) -> ApiResult {
    ok(json!({
        "shares": db::all("SELECT id, token, owner_type, owner_id, title, logo, password IS NOT NULL has_password, created_at FROM shared_reports ORDER BY id DESC", [])?,
        "base": settings::get("report_domain", ""),
    }))
}

async fn shares_post(r: Req) -> ApiResult {
    let logo = if util::truthy(r.b("logo")) {
        r.b("logo").clone()
    } else {
        json!(settings::get_or_empty("brand_logo"))
    };
    let token = create_share(
        r.b("owner_type"),
        r.b("owner_id"),
        r.b("password"),
        r.b("title"),
        &logo,
    )?;
    ok(
        json!({ "token": token, "url": format!("{}/share/{token}", settings::get("report_domain", "")) }),
    )
}

async fn shares_delete(r: Req) -> ApiResult {
    db::run(
        "DELETE FROM shared_reports WHERE id=?",
        params![r.q_num("id", f64::NAN)],
    )?;
    ok(json!({ "ok": true }))
}

/* ---------------- team ---------------- */

async fn team_get(_r: Req) -> ApiResult {
    let members: Vec<Value> = db::all("SELECT id, name, email, role, token, workspaces, last_seen, created_at FROM team_members ORDER BY id", [])?
        .into_iter()
        .map(|mut m| {
            m["workspaces"] = db::j(&m["workspaces"], json!([]));
            m
        })
        .collect();
    ok(json!({
        "members": members, "activity": db::all("SELECT * FROM activity_log ORDER BY id DESC LIMIT 200", [])?,
        "spend": db::all("SELECT COALESCE(tool,'–') tool, SUM(cost) cost, COUNT(*) calls FROM api_log WHERE created_at >= datetime('now','-30 days') GROUP BY tool ORDER BY cost DESC", [])?,
    }))
}

async fn team_post(r: Req) -> ApiResult {
    let wss = or(r.b("workspaces"), &json!([])).to_string();
    if util::truthy(r.b("id")) {
        if util::truthy(r.b("rotate")) {
            db::run(
                "UPDATE team_members SET name=?, email=?, role=?, workspaces=?, token=? WHERE id=?",
                params![
                    db::sql(r.b("name")),
                    db::sql(r.b("email")),
                    db::sql(r.b("role")),
                    wss,
                    random_hex(16),
                    db::sql(r.b("id"))
                ],
            )?;
        } else {
            db::run(
                "UPDATE team_members SET name=?, email=?, role=?, workspaces=? WHERE id=?",
                params![
                    db::sql(r.b("name")),
                    db::sql(r.b("email")),
                    db::sql(r.b("role")),
                    wss,
                    db::sql(r.b("id"))
                ],
            )?;
        }
        return ok(json!({ "id": r.b("id") }));
    }
    let token = random_hex(16);
    let (_, id) = db::run(
        "INSERT INTO team_members (name, email, role, token, workspaces) VALUES (?,?,?,?,?)",
        params![
            db::sql(r.b("name")),
            db::sql(r.b("email")),
            db::sql(or(r.b("role"), &json!("viewer"))),
            token,
            wss
        ],
    )?;
    ok(json!({ "id": id, "token": token }))
}

async fn team_delete(r: Req) -> ApiResult {
    db::run(
        "DELETE FROM team_members WHERE id=?",
        params![r.q_num("id", f64::NAN)],
    )?;
    ok(json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decrypts_node_backups() {
        use aes_gcm::aead::Aead;
        let mut out = [0u8; 32];
        scrypt::scrypt(
            b"seo-forge-default-key",
            b"seo-forge-backup",
            &scrypt::Params::new(14, 8, 1).unwrap(),
            &mut out,
        )
        .unwrap();
        assert_eq!(
            hex::encode(out),
            "711bc8a023374644bf38ffbf4276bfa074a7e6cc431768e1c7bde8a9202e4374"
        );
        let buf = hex::decode("5346454e4331090909090909090909090909090909091a4df60268d3d402b603581732cb7a15385db03062d9a6fea6628238a70d4ea90e86a88754").unwrap();
        let (iv, tag, data) = (&buf[6..22], &buf[22..38], &buf[38..]);
        let nonce: [u8; 16] = iv.try_into().unwrap();
        let plain = Gcm16::new_from_slice(&out)
            .unwrap()
            .decrypt((&nonce).into(), [data, tag].concat().as_slice())
            .unwrap();
        assert_eq!(plain, b"SQLite format 3\0hello");
    }

    #[test]
    fn crypto_round_trip() {
        let iv = [7u8; 16];
        let cipher = Gcm16::new_from_slice(&[1u8; 32]).unwrap();
        use aes_gcm::aead::Aead;
        let sealed = cipher.encrypt((&iv).into(), b"hello".as_slice()).unwrap();
        assert_eq!(sealed.len(), 5 + 16);
        assert_eq!(s3_encode("a b/c", true), "a%20b/c");
    }
}
