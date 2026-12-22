//! VidCraft desktop shell.
//!
//! The webview is a thin UI: every scoring algorithm, parser and database lives
//! in the shared JavaScript that `scripts/vendor.mjs` mirrors from `packages/*`
//! (and the numbers themselves are contracts against `packages/core-rust`).
//!
//! This crate exists for the two things a webview cannot do offline-first:
//!   1. fetch `youtube.com` HTML without a CORS wall,
//!   2. write exports to disk, and
//!   3. talk to a model — a loopback server, or a cloud provider the user
//!      opted into with their own key.
//!
//! All of them are deliberately narrow: an explicit host allowlist, HTTPS
//! everywhere except loopback (where a local LLM lives), POST only to loopback
//! or through `vc_ai_chat` (which owns the provider URLs and the key header),
//! response size caps, and file names that cannot escape the app data
//! directory. The
//! commands themselves live in [`commands`].

mod commands;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            commands::vc_http,
            commands::vc_fetch_bytes,
            commands::vc_write_export,
            commands::vc_app_info,
            commands::vc_ai_chat
        ])
        .run(tauri::generate_context!())
        .expect("error while running VidCraft");
}
