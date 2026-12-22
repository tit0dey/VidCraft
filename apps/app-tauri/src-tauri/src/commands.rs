//! Native bridge commands.
//!
//! Everything here exists because a webview cannot do it: fetch `youtube.com`
//! without a CORS wall, read thumbnail bytes without tainting a canvas, and
//! write an export to disk. Each command is allowlisted and size-capped.
//!
//! Commands live in their own module on purpose: `#[tauri::command]` exports a
//! helper macro per command, and defining those at the crate root of the
//! library collides with the re-export the macro itself emits (E0255).

use serde::{Deserialize, Serialize};
use std::fs;
use std::time::Duration;
use tauri::{Emitter, Manager};

/// Cap for HTML/text responses (a watch page is 1-3 MB).
const MAX_TEXT_BYTES: usize = 16 * 1024 * 1024;
/// Cap for a single thumbnail download.
const MAX_IMAGE_BYTES: usize = 6 * 1024 * 1024;
/// Identifies VidCraft honestly; note that YouTube serves the mobile page to
/// unknown agents, which the parser handles.
const USER_AGENT: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 VidCraft/1.2";

const HTML_HOSTS: [&str; 3] = ["www.youtube.com", "m.youtube.com", "studio.youtube.com"];
const SUGGEST_HOST: &str = "suggestqueries.google.com";
const IMAGE_HOSTS: [&str; 2] = ["i.ytimg.com", "yt3.googleusercontent.com"];
const LOOPBACK_HOSTS: [&str; 3] = ["127.0.0.1", "localhost", "::1"];

/// Cloud model providers the user can opt into with their own free key. These
/// are only ever contacted through `vc_ai_chat`, and only when a key is set —
/// the rest of the app keeps the four-host rule.
const GEMINI_HOST: &str = "generativelanguage.googleapis.com";
const GROQ_HOST: &str = "api.groq.com";
const OPENROUTER_HOST: &str = "openrouter.ai";

/// Caps for a single model call.
const MAX_PROMPT_BYTES: usize = 256 * 1024;
const MAX_REPLY_BYTES: usize = 4 * 1024 * 1024;
/// Model replies are slower than pages.
const AI_TIMEOUT_SECS: u64 = 120;

const DEFAULT_GEMINI_MODEL: &str = "gemini-2.0-flash";
const DEFAULT_GROQ_MODEL: &str = "llama-3.3-70b-versatile";
const DEFAULT_OPENROUTER_MODEL: &str = "meta-llama/llama-3.3-70b-instruct:free";

/// Result of an allowlisted page request. Field names stay snake_case because
/// that is exactly what the webview reads (`result.content_type`).
#[derive(Serialize)]
pub struct HttpResult {
    status: u16,
    body: String,
    content_type: String,
}

/// Result of a thumbnail download, base64-encoded for the canvas sampler.
#[derive(Serialize)]
pub struct BytesResult {
    status: u16,
    base64: String,
    content_type: String,
}

/// What the shell reports to the Data & AI tab.
#[derive(Serialize)]
pub struct AppInfo {
    version: String,
    platform: String,
    data_dir: String,
}

/// One chat turn sent by the UI.
#[derive(Deserialize, Clone)]
pub struct AiMessage {
    pub role: String,
    pub content: String,
}

/// A model request. The key never appears in the webview's URLs or logs: it is
/// passed straight into the request headers here.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiRequest {
    pub provider: String,
    pub model: Option<String>,
    pub api_key: Option<String>,
    pub endpoint: Option<String>,
    pub messages: Vec<AiMessage>,
    pub temperature: Option<f32>,
    pub max_tokens: Option<u32>,
    /// Ask for token-by-token delivery over the `vc_ai_delta` event.
    pub stream: Option<bool>,
}

/// One streamed fragment, emitted as `vc_ai_delta`.
#[derive(Clone, Serialize)]
pub struct AiDelta {
    pub provider: String,
    pub text: String,
}

/// A model reply plus the provider/model that produced it.
#[derive(Serialize)]
pub struct AiReply {
    pub text: String,
    pub provider: String,
    pub model: String,
}

/* -------------------------------------------------------------------- *
 * URL policy
 * -------------------------------------------------------------------- */

fn split_url(url: &str) -> Option<(&str, &str)> {
    let (scheme, rest) = url.split_once("://")?;
    let authority = rest.split(['/', '?', '#']).next()?;
    let authority = authority.rsplit('@').next()?;
    if authority.is_empty() {
        return None;
    }
    if let Some(bracketed) = authority.strip_prefix('[') {
        return Some((scheme, bracketed.split(']').next()?));
    }
    Some((scheme, authority.split(':').next()?))
}

fn is_loopback(host: &str) -> bool {
    LOOPBACK_HOSTS.contains(&host)
}

fn is_page_host(host: &str) -> bool {
    HTML_HOSTS.contains(&host) || host == SUGGEST_HOST
}

fn is_image_host(host: &str) -> bool {
    IMAGE_HOSTS.contains(&host)
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .map_err(|error| format!("could not create the HTTP client: {error}"))
}

fn base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 63) as usize] as char);
        out.push(TABLE[((triple >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn safe_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('.').to_string();
    if trimmed.is_empty() {
        "vidcraft-export.txt".to_string()
    } else {
        trimmed
    }
}

/// GET (or loopback POST) with the VidCraft allowlist applied to the final URL.
#[tauri::command]
pub async fn vc_http(
    url: String,
    method: Option<String>,
    body: Option<String>,
    language: Option<String>,
) -> Result<HttpResult, String> {
    let (scheme, host) = split_url(&url).ok_or_else(|| format!("invalid URL: {url}"))?;
    if scheme != "https" && !(scheme == "http" && is_loopback(host)) {
        return Err("only https is allowed, except for loopback model servers".to_string());
    }
    if !is_page_host(host) && !is_loopback(host) {
        return Err(format!("{host} is not on the VidCraft allowlist"));
    }

    let verb = method.unwrap_or_else(|| "GET".to_string()).to_uppercase();
    if verb != "GET" && !is_loopback(host) {
        return Err("only loopback endpoints may receive POST requests".to_string());
    }

    let http = client()?;
    let request = match verb.as_str() {
        "GET" => http.get(&url).header(
            reqwest::header::ACCEPT_LANGUAGE,
            language.unwrap_or_else(|| "en-US,en;q=0.9".to_string()),
        ),
        "POST" => http
            .post(&url)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(body.unwrap_or_default()),
        other => return Err(format!("method {other} is not supported")),
    };

    let response = request
        .send()
        .await
        .map_err(|error| format!("request to {host} failed: {error}"))?;

    let final_host = response.url().host_str().unwrap_or_default().to_string();
    if !is_page_host(&final_host) && !is_loopback(&final_host) {
        return Err(format!("redirected outside the allowlist: {final_host}"));
    }

    let status = response.status().as_u16();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_string();
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("could not read the response body: {error}"))?;
    if bytes.len() > MAX_TEXT_BYTES {
        return Err(format!(
            "response is larger than the {} MiB cap",
            MAX_TEXT_BYTES / (1024 * 1024)
        ));
    }

    Ok(HttpResult {
        status,
        body: String::from_utf8_lossy(&bytes).into_owned(),
        content_type,
    })
}

/// Downloads thumbnail bytes so the webview can sample pixels without CORS.
#[tauri::command]
pub async fn vc_fetch_bytes(url: String) -> Result<BytesResult, String> {
    let (scheme, host) = split_url(&url).ok_or_else(|| format!("invalid URL: {url}"))?;
    if scheme != "https" || !is_image_host(host) {
        return Err(format!("{host} is not an allowlisted thumbnail host"));
    }

    let response = client()?
        .get(&url)
        .send()
        .await
        .map_err(|error| format!("thumbnail request failed: {error}"))?;
    let status = response.status().as_u16();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("image/jpeg")
        .to_string();

    if let Some(length) = response.content_length() {
        if length as usize > MAX_IMAGE_BYTES {
            return Err("thumbnail exceeds the 6 MiB cap".to_string());
        }
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("could not read the image: {error}"))?;
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err("thumbnail exceeds the 6 MiB cap".to_string());
    }

    Ok(BytesResult {
        status,
        base64: base64(&bytes),
        content_type,
    })
}

/// Writes an export into the app data directory and returns the absolute path.
#[tauri::command]
pub fn vc_write_export(app: tauri::AppHandle, name: String, contents: String) -> Result<String, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("no app data directory: {error}"))?
        .join("exports");
    fs::create_dir_all(&directory)
        .map_err(|error| format!("could not create {}: {error}", directory.display()))?;
    let path = directory.join(safe_file_name(&name));
    fs::write(&path, contents)
        .map_err(|error| format!("could not write {}: {error}", path.display()))?;
    Ok(path.display().to_string())
}

/// Version, platform and the folder every byte of user data lives in.
#[tauri::command]
pub fn vc_app_info(app: tauri::AppHandle) -> AppInfo {
    let data_dir = app
        .path()
        .app_data_dir()
        .map(|path| path.display().to_string())
        .unwrap_or_else(|_| "unavailable".to_string());
    AppInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        platform: format!("{} · {}", std::env::consts::OS, std::env::consts::ARCH),
        data_dir,
    }
}

/* -------------------------------------------------------------------- *
 * Model providers
 * -------------------------------------------------------------------- */

const AI_PROVIDERS: [&str; 4] = ["gemini", "groq", "openrouter", "local"];

fn ai_provider(value: &str) -> Result<String, String> {
    let provider = value.trim().to_lowercase();
    if AI_PROVIDERS.contains(&provider.as_str()) {
        Ok(provider)
    } else {
        Err(format!(
            "\"{value}\" is not a supported provider (use gemini, groq, openrouter or local)"
        ))
    }
}

fn ai_default_model(provider: &str) -> &'static str {
    match provider {
        "gemini" => DEFAULT_GEMINI_MODEL,
        "groq" => DEFAULT_GROQ_MODEL,
        "openrouter" => DEFAULT_OPENROUTER_MODEL,
        _ => "",
    }
}

/// Builds the request URL. Cloud URLs are hardcoded; the local one must resolve
/// to a loopback host so a set-up model can never become an exfiltration path.
fn ai_url(
    provider: &str,
    model: &str,
    endpoint: Option<&str>,
    stream: bool,
) -> Result<String, String> {
    match provider {
        "gemini" if stream => Ok(format!(
            "https://{GEMINI_HOST}/v1beta/models/{model}:streamGenerateContent?alt=sse"
        )),
        "gemini" => Ok(format!("https://{GEMINI_HOST}/v1beta/models/{model}:generateContent")),
        "groq" => Ok(format!("https://{GROQ_HOST}/openai/v1/chat/completions")),
        "openrouter" => Ok(format!("https://{OPENROUTER_HOST}/api/v1/chat/completions")),
        "local" => {
            let raw = endpoint.unwrap_or("").trim();
            if raw.is_empty() {
                return Err(
                    "a local model needs an endpoint such as http://127.0.0.1:11434/v1".into(),
                );
            }
            let (scheme, host) = split_url(raw).ok_or_else(|| format!("invalid URL: {raw}"))?;
            if scheme != "http" && scheme != "https" {
                return Err("the local endpoint must be http or https".into());
            }
            if !is_loopback(host) {
                return Err(format!(
                    "{host} is not loopback - the local model must run on this device"
                ));
            }
            let base = raw.trim_end_matches('/');
            if base.ends_with("/chat/completions") {
                Ok(base.to_string())
            } else {
                Ok(format!("{base}/chat/completions"))
            }
        }
        other => Err(format!("unknown provider {other}")),
    }
}

/// The provider's own header pair for authentication.
fn ai_auth_header(provider: &str, api_key: Option<&str>) -> Result<(&'static str, String), String> {
    if provider == "local" {
        return Ok(("authorization", String::new()));
    }
    let key = api_key.unwrap_or("").trim();
    if key.is_empty() {
        return Err(format!("{provider} needs an API key (add one in Settings)"));
    }
    if provider == "gemini" {
        Ok(("x-goog-api-key", key.to_string()))
    } else {
        Ok(("authorization", format!("Bearer {key}")))
    }
}

fn ai_body(
    provider: &str,
    request: &AiRequest,
    model: &str,
    stream: bool,
) -> Result<String, String> {
    let prompt_size: usize = request.messages.iter().map(|m| m.content.len()).sum();
    if prompt_size > MAX_PROMPT_BYTES {
        return Err(format!(
            "the prompt is larger than the {} KiB cap",
            MAX_PROMPT_BYTES / 1024
        ));
    }
    let temperature = request.temperature.unwrap_or(0.6).clamp(0.0, 2.0) as f64;
    let max_tokens = request.max_tokens.unwrap_or(1400).clamp(64, 8192);

    if provider == "gemini" {
        let mut system = String::new();
        let mut contents = Vec::new();
        for message in &request.messages {
            match message.role.as_str() {
                "system" => system.push_str(&message.content),
                "assistant" => contents.push(serde_json::json!({
                    "role": "model",
                    "parts": [{ "text": message.content }]
                })),
                _ => contents.push(serde_json::json!({
                    "role": "user",
                    "parts": [{ "text": message.content }]
                })),
            }
        }
        let mut body = serde_json::json!({
            "contents": contents,
            "generationConfig": {
                "temperature": temperature,
                "maxOutputTokens": max_tokens
            }
        });
        if !system.is_empty() {
            body["systemInstruction"] = serde_json::json!({ "parts": [{ "text": system }] });
        }
        return serde_json::to_string(&body).map_err(|error| error.to_string());
    }

    let messages: Vec<serde_json::Value> = request
        .messages
        .iter()
        .map(|message| {
            let role = match message.role.as_str() {
                "system" => "system",
                "assistant" => "assistant",
                _ => "user",
            };
            serde_json::json!({ "role": role, "content": message.content })
        })
        .collect();
    let body = serde_json::json!({
        "model": model,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "stream": stream
    });
    serde_json::to_string(&body).map_err(|error| error.to_string())
}

/// Pulls the answer text out of either provider shape.
fn ai_text(provider: &str, body: &str) -> Result<String, String> {
    let value: serde_json::Value =
        serde_json::from_str(body).map_err(|_| "the provider returned invalid JSON".to_string())?;

    if let Some(error) = value.get("error") {
        let message = error
            .get("message")
            .and_then(|m| m.as_str())
            .unwrap_or("the provider rejected the request");
        return Err(format!("provider error: {message}"));
    }

    let text = if provider == "gemini" {
        let mut out = String::new();
        if let Some(parts) = value
            .get("candidates")
            .and_then(|c| c.get(0))
            .and_then(|c| c.get("content"))
            .and_then(|c| c.get("parts"))
            .and_then(|p| p.as_array())
        {
            for part in parts {
                if let Some(chunk) = part.get("text").and_then(|t| t.as_str()) {
                    out.push_str(chunk);
                }
            }
        }
        out
    } else {
        value
            .get("choices")
            .and_then(|c| c.get(0))
            .and_then(|c| c.get("message"))
            .and_then(|m| m.get("content"))
            .and_then(|t| t.as_str())
            .unwrap_or("")
            .to_string()
    };

    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("the model returned an empty answer".into());
    }
    Ok(trimmed.to_string())
}

/// Pulls the text out of one server-sent event line's JSON payload. Returns an
/// empty string for keep-alives and metadata frames, which is not an error.
fn ai_delta_text(provider: &str, payload: &str) -> String {
    let value: serde_json::Value = match serde_json::from_str(payload) {
        Ok(value) => value,
        Err(_) => return String::new(),
    };
    if provider == "gemini" {
        let mut out = String::new();
        if let Some(parts) = value
            .get("candidates")
            .and_then(|c| c.get(0))
            .and_then(|c| c.get("content"))
            .and_then(|c| c.get("parts"))
            .and_then(|p| p.as_array())
        {
            for part in parts {
                if let Some(chunk) = part.get("text").and_then(|t| t.as_str()) {
                    out.push_str(chunk);
                }
            }
        }
        return out;
    }
    value
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("delta"))
        .and_then(|d| d.get("content"))
        .and_then(|t| t.as_str())
        .unwrap_or("")
        .to_string()
}

/// One model call. The webview sends the messages it built with
/// `VidCraftStudio.coachMessages`, this function owns the provider contract.
#[tauri::command]
pub async fn vc_ai_chat(app: tauri::AppHandle, request: AiRequest) -> Result<AiReply, String> {
    let provider = ai_provider(&request.provider)?;
    let model = request
        .model
        .as_deref()
        .map(str::trim)
        .filter(|m| !m.is_empty())
        .unwrap_or_else(|| ai_default_model(&provider))
        .to_string();
    if model.is_empty() {
        return Err("this provider needs a model name (set it in Settings)".into());
    }
    let stream = request.stream.unwrap_or(false);
    let url = ai_url(&provider, &model, request.endpoint.as_deref(), stream)?;
    let (header, value) = ai_auth_header(&provider, request.api_key.as_deref())?;
    let body = ai_body(&provider, &request, &model, stream)?;

    let http = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(AI_TIMEOUT_SECS))
        .build()
        .map_err(|error| format!("could not create the HTTP client: {error}"))?;

    let mut builder = http
        .post(&url)
        .header(reqwest::header::CONTENT_TYPE, "application/json");
    if !value.is_empty() {
        builder = builder.header(header, value);
    }
    if provider == "openrouter" {
        builder = builder
            .header("HTTP-Referer", "https://github.com/tit0dey/VidCraft")
            .header("X-Title", "VidCraft");
    }

    let mut response = builder
        .body(body)
        .send()
        .await
        .map_err(|error| format!("could not reach {provider}: {error}"))?;
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        let short: String = body.chars().take(300).collect();
        return Err(format!("{provider} returned {status}: {short}"));
    }

    if !stream {
        let bytes = response
            .bytes()
            .await
            .map_err(|error| format!("could not read the {provider} reply: {error}"))?;
        if bytes.len() > MAX_REPLY_BYTES {
            return Err("the model reply is larger than the 4 MiB cap".into());
        }
        let text = String::from_utf8_lossy(&bytes).into_owned();
        return Ok(AiReply {
            text: ai_text(&provider, &text)?,
            provider,
            model,
        });
    }

    // Server-sent events: emit each fragment as it arrives and keep the whole
    // answer as the command's return value, so a missed event is self-healing.
    let mut buffer = String::new();
    let mut collected = String::new();
    loop {
        while let Some(index) = buffer.find('\n') {
            let line: String = buffer.drain(..=index).collect();
            let line = line.trim();
            let payload = match line.strip_prefix("data:") {
                Some(rest) => rest.trim(),
                None => continue,
            };
            if payload.is_empty() || payload == "[DONE]" {
                continue;
            }
            let delta = ai_delta_text(&provider, payload);
            if delta.is_empty() {
                continue;
            }
            collected.push_str(&delta);
            if collected.len() > MAX_REPLY_BYTES {
                return Err("the model reply is larger than the 4 MiB cap".into());
            }
            let _ = app.emit(
                "vc_ai_delta",
                AiDelta {
                    provider: provider.clone(),
                    text: delta,
                },
            );
        }
        match response.chunk().await {
            Ok(Some(chunk)) => buffer.push_str(&String::from_utf8_lossy(&chunk)),
            Ok(None) => break,
            Err(error) => return Err(format!("the {provider} stream broke: {error}")),
        }
    }

    let tail = ai_delta_text(&provider, buffer.trim().trim_start_matches("data:").trim());
    collected.push_str(&tail);

    if collected.trim().is_empty() {
        return Err("the model returned an empty answer".into());
    }
    Ok(AiReply {
        text: collected,
        provider,
        model,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Live bridge check: the request runs inside the Rust process with reqwest,
    /// so there is no page origin and therefore no CORS preflight. Ignored by
    /// default because it needs network access.
    ///
    /// Run it with `cargo test -p vidcraft -- --ignored live_bridge`.
    #[tokio::test]
    #[ignore = "requires network access"]
    async fn live_bridge_fetches_youtube_without_cors() {
        let result = vc_http(
            "https://www.youtube.com/@mkbhd/videos".to_string(),
            Some("GET".to_string()),
            None,
            Some("en-US,en;q=0.9".to_string()),
        )
        .await
        .expect("the bridge must fetch the page without a browser origin");

        assert_eq!(result.status, 200);
        assert!(
            result.body.contains("ytInitialData"),
            "channel pages must carry ytInitialData for the parser"
        );
        assert!(result.content_type.contains("text/html"));
    }

    fn ai_request(provider: &str, messages: Vec<(&str, &str)>) -> AiRequest {
        AiRequest {
            provider: provider.to_string(),
            model: None,
            api_key: None,
            endpoint: None,
            messages: messages
                .into_iter()
                .map(|(role, content)| AiMessage {
                    role: role.to_string(),
                    content: content.to_string(),
                })
                .collect(),
            temperature: None,
            max_tokens: None,
            stream: None,
        }
    }

    #[test]
    fn ai_provider_accepts_only_the_supported_list() {
        for provider in ["gemini", "groq", "openrouter", "local", "Groq"] {
            assert!(ai_provider(provider).is_ok(), "{provider} should be accepted");
        }
        for provider in ["openai", "", "gemini; drop table"] {
            assert!(ai_provider(provider).is_err(), "{provider} should be rejected");
        }
    }

    #[test]
    fn ai_url_hardcodes_cloud_hosts_and_keeps_local_on_loopback() {
        assert_eq!(
            ai_url("gemini", DEFAULT_GEMINI_MODEL, None, false).unwrap(),
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent"
        );
        assert_eq!(
            ai_url("groq", DEFAULT_GROQ_MODEL, None, false).unwrap(),
            "https://api.groq.com/openai/v1/chat/completions"
        );
        assert_eq!(
            ai_url("openrouter", DEFAULT_OPENROUTER_MODEL, None, false).unwrap(),
            "https://openrouter.ai/api/v1/chat/completions"
        );
        assert_eq!(
            ai_url("local", "qwen2.5-1.5b", Some("http://127.0.0.1:11434/v1"), false).unwrap(),
            "http://127.0.0.1:11434/v1/chat/completions"
        );
        assert_eq!(
            ai_url("local", "m", Some("http://localhost:8080/v1/chat/completions"), false).unwrap(),
            "http://localhost:8080/v1/chat/completions"
        );
        assert_eq!(
            ai_url("local", "m", Some("http://[::1]:1234/v1"), false).unwrap(),
            "http://[::1]:1234/v1/chat/completions"
        );
        assert!(ai_url("local", "m", None, false).is_err());
        assert!(ai_url("local", "m", Some("http://192.168.1.9:11434/v1"), false).is_err());
        assert!(ai_url("local", "m", Some("https://models.remote-host.dev/v1"), false).is_err());
    }

    #[test]
    fn ai_auth_header_uses_the_provider_convention() {
        let (header, value) = ai_auth_header("gemini", Some(" key-123 ")).unwrap();
        assert_eq!(header, "x-goog-api-key");
        assert_eq!(value, "key-123");

        let (header, value) = ai_auth_header("groq", Some("gsk_1")).unwrap();
        assert_eq!(header, "authorization");
        assert_eq!(value, "Bearer gsk_1");

        let (_, value) = ai_auth_header("openrouter", Some("sk-or-1")).unwrap();
        assert_eq!(value, "Bearer sk-or-1");

        let (_, value) = ai_auth_header("local", None).unwrap();
        assert!(value.is_empty(), "a local server needs no key");

        for provider in ["gemini", "groq", "openrouter"] {
            assert!(ai_auth_header(provider, None).is_err());
            assert!(ai_auth_header(provider, Some("   ")).is_err());
        }
    }

    #[test]
    fn ai_body_maps_roles_for_each_provider() {
        let request = ai_request(
            "gemini",
            vec![
                ("system", "be terse"),
                ("user", "hello"),
                ("assistant", "hi"),
                ("user", "again"),
            ],
        );
        let body = ai_body("gemini", &request, DEFAULT_GEMINI_MODEL, false).unwrap();
        let value: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(value["systemInstruction"]["parts"][0]["text"], "be terse");
        assert_eq!(value["contents"][0]["role"], "user");
        assert_eq!(value["contents"][1]["role"], "model");
        assert_eq!(value["contents"][2]["parts"][0]["text"], "again");
        assert_eq!(value["generationConfig"]["maxOutputTokens"], 1400);

        let request = ai_request("groq", vec![("system", "be terse"), ("user", "hello")]);
        let body = ai_body("groq", &request, DEFAULT_GROQ_MODEL, false).unwrap();
        let value: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(value["model"], DEFAULT_GROQ_MODEL);
        assert_eq!(value["messages"][0]["role"], "system");
        assert_eq!(value["messages"][1]["content"], "hello");
        assert_eq!(value["stream"], serde_json::json!(false));

        let mut hot = ai_request("local", vec![("user", "x")]);
        hot.temperature = Some(9.0);
        hot.max_tokens = Some(999_999);
        let body = ai_body("local", &hot, "m", false).unwrap();
        let value: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(value["temperature"], 2.0);
        assert_eq!(value["max_tokens"], 8192);
    }

    #[test]
    fn ai_body_rejects_an_oversized_prompt() {
        let huge = "x".repeat(MAX_PROMPT_BYTES + 1);
        let request = ai_request("groq", vec![("user", huge.as_str())]);
        assert!(ai_body("groq", &request, DEFAULT_GROQ_MODEL, false).is_err());
    }

    #[test]
    fn ai_streaming_uses_an_sse_url_and_a_stream_flag() {
        assert_eq!(
            ai_url("gemini", DEFAULT_GEMINI_MODEL, None, true).unwrap(),
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:streamGenerateContent?alt=sse"
        );
        let request = ai_request("groq", vec![("user", "hi")]);
        let body = ai_body("groq", &request, DEFAULT_GROQ_MODEL, true).unwrap();
        let value: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(value["stream"], serde_json::json!(true));
    }

    #[test]
    fn ai_delta_text_reads_sse_frames_and_ignores_noise() {
        assert_eq!(
            ai_delta_text("groq", r#"{"choices":[{"delta":{"content":"Hel"}}]}"#),
            "Hel"
        );
        assert_eq!(
            ai_delta_text("gemini", r#"{"candidates":[{"content":{"parts":[{"text":"lo"}]}}]}"#),
            "lo"
        );
        assert_eq!(ai_delta_text("groq", r#"{"choices":[{"delta":{}}]}"#), "");
        assert_eq!(ai_delta_text("groq", r#"{"promptFeedback":{"blockReason":"SAFETY"}}"#), "");
        assert_eq!(ai_delta_text("groq", "{not json"), "");
    }

    #[test]
    fn ai_text_reads_both_provider_shapes() {
        let gemini = r#"{"candidates":[{"content":{"parts":[{"text":"a "},{"text":"b"}]}}]}"#;
        assert_eq!(ai_text("gemini", gemini).unwrap(), "a b");

        let openai = r#"{"choices":[{"message":{"role":"assistant","content":"  answer  "}}]}"#;
        assert_eq!(ai_text("groq", openai).unwrap(), "answer");

        let error = r#"{"error":{"message":"API key not valid"}}"#;
        assert!(ai_text("gemini", error).unwrap_err().contains("API key not valid"));

        assert!(ai_text("gemini", r#"{"candidates":[]}"#).is_err());
        assert!(ai_text("groq", r#"{"choices":[]}"#).is_err());
        assert!(ai_text("groq", "not json").is_err());
        assert!(ai_text("groq", r#"{"choices":[{"message":{"content":"   "}}]}"#).is_err());
    }

    #[test]
    fn split_url_handles_ports_and_ipv6() {
        assert_eq!(
            split_url("https://www.youtube.com/watch?v=abc"),
            Some(("https", "www.youtube.com"))
        );
        assert_eq!(
            split_url("http://127.0.0.1:11434/api/generate"),
            Some(("http", "127.0.0.1"))
        );
        assert_eq!(
            split_url("http://[::1]:11434/api/chat"),
            Some(("http", "::1"))
        );
        assert_eq!(
            split_url("https://user:pw@i.ytimg.com/vi/x.jpg"),
            Some(("https", "i.ytimg.com"))
        );
        assert_eq!(split_url("nonsense"), None);
    }

    #[test]
    fn host_policy_rejects_foreign_targets() {
        assert!(is_page_host("www.youtube.com"));
        assert!(is_page_host("suggestqueries.google.com"));
        assert!(is_image_host("i.ytimg.com"));
        assert!(!is_page_host("evil.example"));
        assert!(!is_image_host("evil.example"));
        assert!(is_loopback("localhost"));
        assert!(is_loopback("::1"));
        assert!(!is_loopback("192.168.1.10"));
    }

    #[test]
    fn base64_matches_rfc4648_vectors() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn export_names_cannot_escape_the_directory() {
        // Separators become underscores and leading dots are trimmed, so the
        // result cannot leave the exports directory.
        assert_eq!(safe_file_name("../../etc/passwd"), "_.._etc_passwd");
        assert!(!safe_file_name("../../etc/passwd").contains('/'));
        assert_eq!(safe_file_name("vidcraft-export-2026-01-01.json"), "vidcraft-export-2026-01-01.json");
        assert_eq!(safe_file_name(".."), "vidcraft-export.txt");
        assert_eq!(safe_file_name(""), "vidcraft-export.txt");
    }
}
