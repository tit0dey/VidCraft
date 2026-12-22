# Privacy policy

**VidCraft collects nothing.** There is no account, no analytics, no crash
reporting, no remote configuration, no advertising identifier and no server
component. The project has no backend to send data to.

Last updated: 2026-12-21 · applies to v1.2.0 of the browser extension and the
desktop/Android app.

## What leaves your device

Only three kinds of request, all to hosts declared in `apps/extension/manifest.json`:

| Host | Why | What is sent |
| --- | --- | --- |
| `www.youtube.com`, `m.youtube.com`, `studio.youtube.com` | Read the pages you are already viewing so scores can be computed | A normal page request with your existing session cookies |
| `suggestqueries.google.com` | Autocomplete breadth for the Opportunity Engine | The seed keyword and its A–Z expansions |
| `i.ytimg.com`, `yt3.googleusercontent.com` | Thumbnail bytes so pixels can be sampled locally | The image URL |

Nothing else. There is no fourth host, no CDN, no font server and no proxy.

## Optional model providers

The app ships with no model and needs none. If you choose to add one in
Settings, the app talks to exactly one destination you picked:

| Provider | What is sent | What is not |
| --- | --- | --- |
| A local server on `127.0.0.1`, `localhost` or `::1` | The prompt, to your own machine | Nothing leaves the device |
| Google Gemini (AI Studio free key) | The prompt and your key, in a request header | Your channel data beyond the prompt, your browsing, any identifier |
| Groq (free key) | The prompt and your key, in a request header | Same |
| OpenRouter (free models) | The prompt, your key and a static `HTTP-Referer`/`X-Title` identifying VidCraft | Same |

The key is stored in the webview's local storage on this device. It is never
written to an export, never logged, and never sent anywhere except the provider
you selected. Clearing the library in Settings deletes it with everything else.
The desktop app routes the same three through its own Rust HTTP client with a
hard allowlist; every other destination is rejected before a socket opens.

Autocomplete requests are indistinguishable from typing in YouTube's search box,
which is exactly what they are.

## What is stored, and where

| Data | Extension | Desktop / Android |
| --- | --- | --- |
| Videos, keywords, competitors, thumbnail audits, ideas | IndexedDB database `vidcraft` on your machine | Same database inside the app's webview |
| Settings | `chrome.storage.local` + `chrome.storage.sync` (so your own devices stay in sync; this is your browser's encrypted sync, not a VidCraft service) | `localStorage` in the app profile |
| Autocomplete cache | `chrome.storage.local`, key prefix `vc:cache:`, 24h TTL | In-memory, cleared on exit |

Exports (CSV/JSON) are written only when you click an export button: to your
downloads folder in the browser, or the app data directory on desktop, whose
path is shown in the Data & AI tab.

## Your controls

- **Export everything** — Data & AI → *Export all (JSON)*, plus per-store CSVs.
- **Import** — the same JSON, so you can move machines without an account.
- **Delete everything** — *Delete all local data* clears every store and the
  autocomplete cache. Uninstalling the extension does the same.
- **Turn features off** — the X-Ray sidebar, feed badges, SERP card and mobile
  drawer each have a switch.

## Permissions and why each one exists

| Permission | Reason |
| --- | --- |
| `storage` | Persist your database and settings |
| `unlimitedStorage` | A keyword/video library grows past the default quota; your data is not evicted silently |
| Host permissions for the three YouTube origins | Read the pages you open |
| Host permission for `suggestqueries.google.com` | Autocomplete breadth |
| Host permissions for the two image hosts | Thumbnail pixel analysis |

VidCraft does **not** request `tabs`, `history`, `cookies`, `webRequest`,
`declarativeNetRequest`, `identity`, `management` or `<all_urls>`. CI fails if any
of those appear in the manifest.

## Third-party AI

The optional local-model tier talks to an endpoint **you** configure, normally
`http://127.0.0.1:11434` (Ollama) on your own machine. If you point it at a
remote server, that server sees the prompt — your choice, your configuration,
and VidCraft never ships a default remote endpoint. With no model available the
deterministic Instant Coach answers instead, fully offline.

## Children, telemetry, sharing

No data is collected from anyone, so none is collected from children; nothing is
sold, shared or transferred, because nothing is gathered. There is no tracking
pixel in this repository to disable.

## Verifying this

Privacy claims that cannot be checked are marketing. These can:

```bash
grep -rn "fetch(" apps/extension/src            # every outbound call
cat apps/extension/manifest.json                # every host permission
npm run extension:validate                      # rejects unexpected hosts/permissions
```

## Contact

Open an issue at <https://github.com/tit0dey/VidCraft/issues> for any privacy
question or concern.
