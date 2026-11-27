//! Port of src/lib/ai.ts: OpenAI / Anthropic / Gemini / OpenRouter / Ollama completions and embeddings.

use crate::{dfs::http, settings};
use anyhow::{Result, bail};
use serde_json::{Value, json};

pub fn resolve_model(model: Option<&str>) -> (String, String) {
    let m = match model.filter(|s| !s.is_empty()) {
        Some(m) => m.trim().to_string(),
        None => settings::get("ai_model", "openai:gpt-4.1-mini")
            .trim()
            .to_string(),
    };
    match m.split_once(':') {
        Some((p, rest)) => (p.to_string(), rest.to_string()),
        None => ("openai".into(), m),
    }
}

pub fn configured() -> bool {
    [
        "openai_key",
        "anthropic_key",
        "openrouter_key",
        "gemini_key",
        "ollama_url",
    ]
    .iter()
    .any(|k| !settings::get_or_empty(k).is_empty())
}

#[derive(Default)]
pub struct Ask<'a> {
    pub system: Option<&'a str>,
    pub prompt: &'a str,
    pub model: Option<&'a str>,
    pub json: bool,
    pub max_tokens: Option<i64>,
    pub temperature: Option<f64>,
}

async fn post(url: &str, headers: &[(&str, String)], body: Value) -> Result<Value> {
    let mut rq = http().post(url).header("content-type", "application/json");
    for (k, v) in headers {
        rq = rq.header(*k, v);
    }
    let r = rq.body(body.to_string()).send().await?;
    let status = r.status();
    let j: Value = r.json().await?;
    if !status.is_success() {
        let msg = j["error"]["message"]
            .as_str()
            .map(str::to_string)
            .or_else(|| j["error"].as_str().map(str::to_string));
        bail!(
            "{}",
            msg.unwrap_or_else(|| status.canonical_reason().unwrap_or("").to_string())
        );
    }
    Ok(j)
}

fn ollama_base() -> String {
    settings::get("ollama_url", "http://localhost:11434")
        .trim_end_matches('/')
        .to_string()
}

pub async fn complete(o: Ask<'_>) -> Result<String> {
    let (provider, model) = resolve_model(o.model);
    let max_tokens = o.max_tokens.unwrap_or(4000);
    let temperature = o.temperature.unwrap_or(0.4);
    if provider == "anthropic" {
        let key = settings::get_or_empty("anthropic_key");
        if key.is_empty() {
            bail!("Anthropic API key missing (Settings → AI)");
        }
        let content = format!(
            "{}{}",
            o.prompt,
            if o.json {
                "\n\nRespond with valid JSON only."
            } else {
                ""
            }
        );
        let mut body = json!({ "model": model, "max_tokens": max_tokens, "temperature": temperature, "messages": [{ "role": "user", "content": content }] });
        if let Some(s) = o.system {
            body["system"] = json!(s);
        }
        let j = post(
            "https://api.anthropic.com/v1/messages",
            &[
                ("x-api-key", key),
                ("anthropic-version", "2023-06-01".into()),
            ],
            body,
        )
        .await?;
        return Ok(j["content"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|c| c["text"].as_str().unwrap_or(""))
            .collect());
    }
    if provider == "gemini" {
        let key = settings::get_or_empty("gemini_key");
        if key.is_empty() {
            bail!("Gemini API key missing (Settings → AI)");
        }
        let mut gen_cfg = json!({ "temperature": temperature, "maxOutputTokens": max_tokens });
        if o.json {
            gen_cfg["responseMimeType"] = json!("application/json");
        }
        let mut body = json!({ "contents": [{ "parts": [{ "text": o.prompt }] }], "generationConfig": gen_cfg });
        if let Some(s) = o.system {
            body["systemInstruction"] = json!({ "parts": [{ "text": s }] });
        }
        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={key}"
        );
        let j = post(&url, &[], body).await?;
        return Ok(j["candidates"][0]["content"]["parts"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|p| p["text"].as_str().unwrap_or(""))
            .collect());
    }
    let (url, key) = match provider.as_str() {
        "openrouter" => (
            "https://openrouter.ai/api/v1/chat/completions".to_string(),
            settings::get_or_empty("openrouter_key"),
        ),
        "ollama" => (
            format!("{}/v1/chat/completions", ollama_base()),
            "ollama".to_string(),
        ),
        _ => (
            "https://api.openai.com/v1/chat/completions".to_string(),
            settings::get_or_empty("openai_key"),
        ),
    };
    if key.is_empty() {
        bail!("{provider} API key missing (Settings → AI)");
    }
    let mut messages = vec![];
    if let Some(s) = o.system {
        messages.push(json!({ "role": "system", "content": s }));
    }
    messages.push(json!({ "role": "user", "content": o.prompt }));
    let mut body = json!({ "model": model, "messages": messages, "temperature": temperature, "max_tokens": max_tokens });
    if o.json && provider != "ollama" {
        body["response_format"] = json!({ "type": "json_object" });
    }
    let j = post(&url, &[("Authorization", format!("Bearer {key}"))], body).await?;
    Ok(j["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or("")
        .to_string())
}

/// `parseJsonLoose`: the first `{...}` or `[...]` span, else the whole string.
pub fn parse_json_loose(s: &str) -> Result<Value> {
    let span = {
        let a = s
            .find('{')
            .and_then(|i| s.rfind('}').filter(|j| *j > i).map(|j| (i, j)));
        let b = s
            .find('[')
            .and_then(|i| s.rfind(']').filter(|j| *j > i).map(|j| (i, j)));
        match (a, b) {
            (Some(x), Some(y)) => Some(if x.0 <= y.0 { x } else { y }),
            (x, y) => x.or(y),
        }
    };
    let text = span.map(|(i, j)| &s[i..=j]).unwrap_or(s);
    Ok(serde_json::from_str(text)?)
}

/// Embeddings via OpenAI (default), OpenRouter or Ollama. Returns (vectors, model string).
pub async fn embed(texts: &[String], model: Option<&str>) -> Result<(Vec<Vec<f64>>, String)> {
    let m = match model.filter(|s| !s.is_empty()) {
        Some(m) => m.trim().to_string(),
        None => settings::get("embedding_model", "openai:text-embedding-3-small")
            .trim()
            .to_string(),
    };
    let (provider, name) = if m.contains(':') {
        let mut it = m.split(':');
        (
            it.next().unwrap_or("").to_string(),
            it.next().unwrap_or("").to_string(),
        )
    } else {
        ("openai".to_string(), m.clone())
    };
    let mut out = Vec::new();
    for batch in texts.chunks(100) {
        if provider == "ollama" {
            let j = post(
                &format!("{}/api/embed", ollama_base()),
                &[],
                json!({ "model": name, "input": batch }),
            )
            .await?;
            for e in j["embeddings"].as_array().into_iter().flatten() {
                out.push(
                    e.as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|x| x.as_f64())
                        .collect(),
                );
            }
        } else {
            let key = settings::get_or_empty(if provider == "openrouter" {
                "openrouter_key"
            } else {
                "openai_key"
            });
            if key.is_empty() {
                bail!("OpenAI API key missing (Settings → AI). Embeddings need OpenAI or Ollama.");
            }
            let url = if provider == "openrouter" {
                "https://openrouter.ai/api/v1/embeddings"
            } else {
                "https://api.openai.com/v1/embeddings"
            };
            let j = post(
                url,
                &[("Authorization", format!("Bearer {key}"))],
                json!({ "model": name, "input": batch }),
            )
            .await?;
            for d in j["data"].as_array().into_iter().flatten() {
                out.push(
                    d["embedding"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|x| x.as_f64())
                        .collect(),
                );
            }
        }
    }
    Ok((out, m))
}

pub fn cosine(a: &[f64], b: &[f64]) -> f64 {
    let (mut dot, mut na, mut nb) = (0.0, 0.0, 0.0);
    for (i, x) in a.iter().enumerate() {
        let y = b.get(i).copied().unwrap_or(f64::NAN);
        dot += x * y;
        na += x * x;
        nb += y * y;
    }
    let d = na.sqrt() * nb.sqrt();
    dot / if d == 0.0 || d.is_nan() { 1.0 } else { d }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn loose_json() {
        assert_eq!(
            parse_json_loose("Sure! {\"a\":1} done").unwrap(),
            json!({"a":1})
        );
        assert_eq!(parse_json_loose("x [1,2] y").unwrap(), json!([1, 2]));
        assert_eq!(
            resolve_model(Some("openrouter:anthropic/claude:beta")),
            ("openrouter".into(), "anthropic/claude:beta".into())
        );
        assert!((cosine(&[1.0, 0.0], &[1.0, 0.0]) - 1.0).abs() < 1e-12);
    }
}
