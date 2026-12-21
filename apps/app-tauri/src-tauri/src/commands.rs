//! Native bridge commands.
//!
//! Everything here exists because a webview cannot do it: fetch `youtube.com`
//! without a CORS wall, read thumbnail bytes without tainting a canvas, and
//! write an export to disk. Each command is allowlisted and size-capped.
//!
//! Commands live in their own module on purpose: `#[tauri::command]` exports a
//! helper macro per command, and defining those at the crate root of the
//! library collides with the re-export the macro itself emits (E0255).

use serde::Serialize;
use std::fs;
use std::time::Duration;
use tauri::Manager;

/// Cap for HTML/text responses (a watch page is 1-3 MB).
const MAX_TEXT_BYTES: usize = 16 * 1024 * 1024;
/// Cap for a single thumbnail download.
const MAX_IMAGE_BYTES: usize = 6 * 1024 * 1024;
/// Identifies VidCraft honestly; note that YouTube serves the mobile page to
/// unknown agents, which the parser handles.
const USER_AGENT: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 VidCraft/1.1";

const HTML_HOSTS: [&str; 3] = ["www.youtube.com", "m.youtube.com", "studio.youtube.com"];
const SUGGEST_HOST: &str = "suggestqueries.google.com";
const IMAGE_HOSTS: [&str; 2] = ["i.ytimg.com", "yt3.googleusercontent.com"];
const LOOPBACK_HOSTS: [&str; 3] = ["127.0.0.1", "localhost", "::1"];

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
