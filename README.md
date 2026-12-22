<div align="center">

<img src="assets/banner.svg" alt="VidCraft — local-first YouTube growth studio" width="100%" />

# VidCraft

**The free, unlimited, local-first YouTube growth studio.**
Outlier X-Ray · keyword opportunity · 100-point SEO audit · thumbnail analysis · on-device coaching.

No API keys. No accounts. No telemetry. No subscription. MIT licensed, forever.

[![CI](https://github.com/tit0dey/VidCraft/actions/workflows/ci.yml/badge.svg)](https://github.com/tit0dey/VidCraft/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-22d3ee.svg)](LICENSE)
[![Manifest V3](https://img.shields.io/badge/manifest-v3-a855f7.svg)](apps/extension/manifest.json)
[![Zero API keys](https://img.shields.io/badge/API%20keys-0-34d399.svg)](#no-api-keys-ever)
[![Desktop + Android](https://img.shields.io/badge/tauri-v2-fbbf24.svg)](apps/app-tauri)

</div>

---

## Why this exists

Creator suites like vidIQ and TubeBuddy are useful, but the useful parts sit behind a login, a quota and a credit card — and every keystroke of your channel data passes through someone else's server. VidCraft keeps the useful parts and deletes the rest:

| | Paid creator suites | **VidCraft** |
| --- | --- | --- |
| Price | Free tier → $10 → $50 → $200+/mo | **$0, no tiers** |
| Keyword lookups | Daily quota, then paywall | **Unlimited** |
| API key | OAuth account + Google Cloud project | **None** |
| Data location | Vendor cloud | **Your browser's IndexedDB / your disk** |
| Telemetry | Analytics + ad pixels | **Zero** |
| Source | Closed | **MIT, auditable, forkable** |
| Works offline | No | **Yes** — every score is computed on-device |

VidCraft is an independent project. It is not affiliated with, endorsed by or sponsored by YouTube, Google, vidIQ or TubeBuddy.

---

## What it does

### 1. Outlier X-Ray (watch pages, Shorts, feeds)
Open any video and a sidebar appears with the numbers that actually predict reach:

- **VPH** — views per hour since publish, the only velocity metric that does not punish old videos.
- **Outlier multiplier** — this video's views versus the median of the channel's last uploads, decay-weighted by recency. `3.4x` means the topic beat the channel's own baseline by 3.4×, which is the signal you copy.
- **Engagement rate** — `(likes + comments) / views`, colour-coded against the channel baseline.
- **SEO audit** — a 100-point score across title, description, tags, thumbnail, engagement and metadata, with the exact points lost per section and what to change.
- **Thumbnail audit** — decoded pixel analysis: luminance contrast, dominant colour count, edge density and text coverage, scored against what is actually legible at 320×180.
- **Coach plan** — ranked actions generated from the measurements above. Deterministic, offline, no model required.

Feed and search pages get **outlier badges** (`3.4x`) on thumbnails, computed only when at least three videos from the same channel are on screen — no badge is ever invented.

### 2. Opportunity Engine (honest keyword scores)
There is no public endpoint that returns real YouTube search volume, so VidCraft never pretends to know it. Instead it measures what you *can* observe, live, on your own connection:

| Signal | How it is measured |
| --- | --- |
| **Demand** | Unique autocomplete phrases for the seed across the full **A–Z** expansion, how many letters answered, the SERP's median views and how fresh it is |
| **Competition** | Median views and median VPH of the real top-20 SERP, the share held by sub-50k channels, and median channel authority |
| **Ease** | `100 − competition` |
| **Opportunity** | `√(demand × ease)` — a keyword must clear both bars; a huge but unwinnable term scores no better than a small winnable one |

The verdict is one of `Goldmine`, `Worth Targeting`, `Crowded`, `Avoid` or `No Data` — and when the sample is too small to be honest, VidCraft says **No Data** instead of guessing. The full formula, with worked examples and the parity contract against the Rust core, is in [docs/METRICS.md](docs/METRICS.md).

### 3. Thumbnail comparison
Drop two candidates and get the same 100-point scale side by side: resolution, aspect ratio, contrast, palette discipline, edge density and text coverage, with the winner and the reasoning. It ranks *legibility and composition* — never a made-up click-through prediction.

### 4. Coaching that never phones home
Four tiers, probed in order, all optional:

1. **Built-in model** — Chrome's on-device Gemini Nano (`LanguageModel`), if your browser exposes it.
2. **Local model server** — Ollama / llama.cpp / LM Studio on `127.0.0.1` (configurable endpoint, model name and every prompt is built locally).
3. **WebGPU semantic ranking** — real embeddings for keyword clustering and title-to-intent matching, computed in a WGSL shader.
4. **Instant Coach** — the deterministic engine. Always available, always offline, and it only speaks from measurements it can see.

### 5. Desktop and Android, same engine
A Tauri v2 + Rust shell ships the identical JavaScript (mirrored by `scripts/vendor.mjs`) as Windows `.msi`/`.exe`, macOS `.dmg`, Linux `.AppImage`/`.deb` and an Android `.apk`. The Rust layer is five audited commands: an allowlisted HTTP bridge (so YouTube HTML is not blocked by CORS), image bytes, a save-file command, app info, and `vc_ai_chat` — the only path to a model, whether it runs on `127.0.0.1` or at a provider you gave your own free key. All scoring is the same code the extension runs.

### 6. A mobile-first studio app, no key and no login
The desktop/Android app is a five-tab studio that works like the paid apps, without the account:

| Tab | What it does | Where the numbers come from |
| --- | --- | --- |
| **Home** | Connect any channel by `@handle`, name or URL, then a 2x2 KPI grid (recent views, average VPH, top outlier, average SEO) and recent uploads with real thumbnails — tap one to optimize it | The public channel page plus the newest watch pages, fetched by Rust and parsed locally |
| **Outliers** | Full-width search, `All / Shorts / Long-Form` filter and feed cards with one crisp multiplier badge (`4.8x`) | Real search results plus one channel page per hit to measure that channel's own median |
| **Ideas** | One bold idea at a time with an `n of m` counter, a prediction dot, the measured reason behind it, and Dismiss / Save / Open in Coach | Mined from your channel's own titles, tags and descriptions, expanded through live autocomplete, then scored from real search results |
| **Coach** | Full-height chat that writes strategy, titles, hooks and scripts from your measurements | A real model — on-device server or your own free Gemini/Groq/OpenRouter key — and, with no model, the measured facts only |
| **Optimize** | Video picker, SVG score ring next to the single highest-impact fix, title counter, description, tag chips with Copy all, collapsible feed preview (mobile/desktop, dark/light), contrast check and the 100-point thumbnail audit | The 25/20/15/15/15/10 audit, the autocomplete endpoint and canvas pixel sampling |

The chrome is a native matte system: an obsidian canvas (`#09090B`), flat surfaces (`#131316`), 1px hairline borders, one royal-blue call to action (`#2563EB`, white text at 5.17:1) and colour only as small status dots or score-ring strokes. Numbers are tabular, targets are 44px, cards use a 16px radius, and the layout switches at 768px.

On a phone the navigation is a fixed five-tab bar with safe-area padding — the header clears the status bar and the scroll area reserves `74px + env(safe-area-inset-bottom)` — so nothing hides under the system navigation and nothing scrolls sideways. Provider keys, the platform (`android · aarch64`) and the data-folder path live in Settings, not in the main flow. Every screen is unit-tested in `apps/app-tauri/test` — including exact-token checks, WCAG AA contrast, a 390×844 overflow guard, and an assertion that the only DOM injection points are the two audited, escaped ones.

### 7. A real model, or honest numbers
The app never fakes a coaching reply. With a model configured it streams the provider's output token by token (`vc_ai_delta` events) into the chat bubble; without one it prints the measurements it took and names what it cannot measure. Free keys only, stored on the device, sent only to the provider you chose — VidCraft has no server to send them to.

---

## Install

### Browsers — Chrome, Brave, Edge, Arc, Opera (Manifest V3)

```bash
git clone https://github.com/tit0dey/VidCraft.git
```

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. **Load unpacked** → select `VidCraft/apps/extension`
4. Open any YouTube video

No build step, no bundler, no `npm install`. The extension folder is the shippable artifact; `npm run extension:zip` produces the store archives if you prefer that.

### Firefox (115+)

```bash
npm run extension:zip            # writes dist/vidcraft-firefox-<version>.zip
```

Open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → pick the zip (or `apps/extension/manifest.json` for a live-unpacked session).

### Mobile browsers — Kiwi, Lemur, Firefox for Android
Install VidCraft as an unpacked extension in Kiwi/Lemur, then open `m.youtube.com`: the overlay becomes a bottom drawer with a floating **VidCraft** button, sized for thumbs, and the SERP card stacks full-width.

### Desktop

Download the installer from [Releases](https://github.com/tit0dey/VidCraft/releases), or build from source:

```bash
cargo install tauri-cli --version "^2"
cd apps/app-tauri
cargo tauri build        # .msi, .exe, .dmg, .AppImage, .deb
```

### Android APK

Download `VidCraft-<version>-arm64.apk` from [Releases](https://github.com/tit0dey/VidCraft/releases) — CI builds and signs it on every tag (arm64-v8a, i.e. every 64-bit ARM phone). Enable "install unknown apps" for your browser/file manager, open the APK, done.

Building it yourself, including other ABIs:

```bash
rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
cargo tauri android init                      # needs Android SDK + NDK, JDK 17
cargo tauri android build --apk --target aarch64
```

The generated project lands in `apps/app-tauri/src-tauri/gen/android` and is git-ignored, exactly as Tauri intends. Details, including CI signing, in [docs/BUILD.md](docs/BUILD.md).

---

## No API keys, ever

This is a hard constraint, not a marketing line. VidCraft never asks for:

- a YouTube Data API key or OAuth client,
- an OpenAI / Anthropic / Gemini token,
- an email, a login, or a billing account.

Everything is read from the page bytes your browser already downloaded, the public autocomplete endpoint, or pixels on your screen. `npm run check` fails the build if a key-shaped requirement, remote script, `eval`, `<all_urls>` or unexpected permission ever appears.

## Privacy

VidCraft makes exactly three kinds of network requests, all to hosts it declares in `manifest.json`:

1. `youtube.com` — the pages you are already viewing (same-origin, with your session).
2. `suggestqueries.google.com` — autocomplete, cached locally for 24 hours.
3. `i.ytimg.com` / `yt3.googleusercontent.com` — thumbnails, so pixels can be sampled on a canvas.

No analytics, no crash reporting, no remote config, no fonts, no CDN. Your database lives in IndexedDB (extension) or the app data directory (desktop) and can be exported as CSV/JSON at any time — and deleted in one click. Read the full policy in [docs/PRIVACY.md](docs/PRIVACY.md).

---

## Repository layout

```
VidCraft/
├── apps/
│   ├── extension/            Manifest V3 extension (load-unpacked ready, zero build)
│   │   ├── manifest.json
│   │   ├── icons/            generated by scripts/gen-icons.mjs
│   │   ├── src/
│   │   │   ├── background.js     service worker: autocomplete relay, cache, DB writer
│   │   │   ├── content.js        X-Ray sidebar, outlier badges, SERP + Studio cards
│   │   │   ├── popup.html/js/css dashboard (7 local panels)
│   │   │   ├── scoring.js        JS mirror of the Rust core (parity-tested)
│   │   │   ├── yt-parser.js      extraction glue (fetches, canvas, Studio DOM)
│   │   │   ├── ai-local.js       tier router glue
│   │   │   ├── local-db.js       IndexedDB glue + export/copy helpers
│   │   │   └── vendor/           mirrored packages — generated, do not edit
│   │   └── test/             unit tests (node:test, no dependencies)
│   └── app-tauri/            Tauri v2 desktop + Android shell
│       ├── src/              five-tab mobile-first studio (studio-core.js + app.js)
│       ├── src-tauri/        Rust bridge (allowlisted fetch, save file, 4 commands)
│       └── test/             studio-core + UI contract tests (node:test)
├── packages/
│   ├── core-rust/            SOURCE OF TRUTH for every formula (pure std, no deps)
│   ├── yt-parser/            HTML/JSON extraction, parsing helpers
│   ├── ai-engine/            3-tier local AI router + WebGPU ranking
│   ├── local-db/             IndexedDB wrapper, CSV/JSON interchange
│   └── ui/                   SVG charts, theme tokens
├── scripts/                  vendor sync, goldens, icons, validators, packaging
├── docs/                     architecture, metrics, privacy, build
└── assets/                   banner, social card, icon art
```

The dependency graph is one-directional: `core-rust` defines behaviour → `packages/*` implement it in JS → `apps/*` consume the mirrored copies. `packages/core-rust/tests/golden_parity.rs` and `apps/extension/test/scoring.test.js` both read the same 119-case fixture, so Rust and JavaScript cannot drift silently.

---

## Development

Node 20+ is the only requirement for the web side; Rust 1.77+ for the core.

```bash
npm test                 # 221 unit tests across packages, extension and the app
npm run check            # vendored copies, goldens, tests, extension + desktop validation
npm run rust:check       # cargo fmt + clippy -D warnings + tests + golden parity
npm run vendor           # re-mirror packages/* into both apps (after editing a package)
npm run icons            # regenerate icons from code (deterministic PNG/ICO/ICNS writer)
npm run extension:zip    # deterministic Chrome + Firefox archives in dist/
```

Everything is dependency-free on purpose: no bundler, no test framework, no CSS pipeline. The extension must work from a fresh clone by clicking *Load unpacked*.

## Contributing

Bug reports, formula reviews and translations are all welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md); the short version is: change the Rust core first, mirror it with `npm run vendor`, and keep `npm run check` green. Never add a network call that is not in the three-host allowlist.

## License

[MIT](LICENSE) © 2026 VidCraft Contributors.

VidCraft is an independent open-source project. "YouTube" is a trademark of Google LLC; "vidIQ" and "TubeBuddy" are trademarks of their respective owners. VidCraft uses these names only to describe interoperability and comparison, and is not affiliated with any of them.
