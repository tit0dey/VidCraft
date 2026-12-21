# Changelog

All notable changes to VidCraft are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres
to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.0] — 2026-12-21

The desktop/Android app was rebuilt from scratch as a real, mobile-first studio:
five tabs, live channel and niche data, no API keys, no accounts, no login wall.

### Added

**App (Tauri v2 — Android APK, Windows, macOS, Linux)**
- **Home:** connect any channel by `@handle`, name or URL (channel search when it
  is a name), then a dashboard with avatar, subscribers, video count, median
  views, best outlier, top VPH and the last 15 uploads — tap one to optimize it.
- **Outliers:** live niche search with real thumbnails, channel size, views, VPH
  and `views ÷ channel median`; working chips for All / Long-form / Shorts,
  2x+ / 5x+ / 10x+, Small Breakout Channels (<50K) and Outlier / VPH sorting.
- **Ideas:** 5–10 daily idea cards with Competition and Potential badges, Save,
  Dismiss and one-tap Title + Hook + Script.
- **Coach:** measurement-driven chat (topic length, CTR-side weaknesses, next
  upload, titles) plus a pasted-URL viral breakdown with metrics, why it worked,
  five title rewrites, five-second hooks, a full script, description and tags.
- **Optimize:** live 0–100 SEO ring, clickable keyword chips, copy-all-tags,
  transcript viewer with chapters, YouTube mobile/desktop feed preview in dark
  and light, overlay-text contrast check and the 100-point thumbnail audit.
- **Mobile-first shell:** fixed five-tab bottom bar with safe-area padding below
  900px, left rail above it, no horizontal scrolling at 360–412px, WCAG AA in
  both themes; engine, platform and data-folder diagnostics moved to Settings.
- `apps/app-tauri/src/studio-core.js`: every DOM-free piece of app logic, so the
  app is testable with plain `node --test`.
- `parseChannelSearch`, `avatarFrom` and `channelRendererToItem` in
  `packages/yt-parser`; `searchChannels()` and `readTranscript()` in the
  extraction layer.

### Changed
- Version bumped to 1.1.0 across the workspace, manifests, Cargo crates and the
  `VidCraft/1.1` user agent.
- The desktop window now opens at a phone-sized 460×900 (minimum 360×540) so the
  mobile-first layout is the default and the rail appears when you widen it.

### Verified
- `npm test` → 177 tests (25 studio-core, 17 UI contract, 4 new parser cases).
- `npm run check` → vendored copies, goldens, extension and app validators green.
- `validate-app` now checks 4 Rust commands, 4 bridge calls, 82 element ids and
  6 sections.

## [1.0.0] — 2026-12-21

The first public release: a complete, free, local-first YouTube growth studio.

### Added

**Browser extension (Manifest V3, Chrome / Brave / Edge / Arc / Opera, Firefox 115+)**
- Outlier X-Ray sidebar on watch pages and Shorts: VPH, engagement, outlier
  multiplier against the channel's own baseline, 100-point SEO audit, pixel-level
  thumbnail audit and a ranked coach plan.
- Outlier badges on home, search, channel and subscription feeds, shown only when
  at least three videos from the same channel are in view.
- Opportunity card on `youtube.com/results`: live autocomplete breadth plus the
  real top-20 SERP, scored into demand, competition, ease and opportunity.
- Studio card that reads the rendered video table and scores titles on the spot.
- Mobile layout for `m.youtube.com` (Kiwi, Lemur, Firefox for Android): bottom
  drawer plus a floating VidCraft button.
- Seven-panel dashboard: Overview, Keywords, Ideas, Thumbnails, Competitors,
  Data & AI, with CSV/JSON export, JSON import and one-click data deletion.

**Engines**
- Opportunity Engine with honest signals only — no fabricated search volume, and
  an explicit "No Data" answer when the sample is too small.
- Local AI router with four tiers: Chrome's built-in model, a local model server
  (Ollama / llama.cpp / LM Studio), WebGPU semantic ranking, and the
  deterministic Instant Coach that always works offline.
- Thumbnail comparison across two candidate images on one shared scale.

**Desktop and Android**
- Tauri v2 + Rust shell for Windows (`.msi`, `.exe`), macOS (`.dmg`), Linux
  (`.AppImage`, `.deb`) and Android (`.apk`).
- Allowlisted native HTTP bridge so YouTube HTML is readable without CORS,
  `vc_fetch_bytes` for thumbnail pixels, and native exports into the app data
  directory.
- CI builds and signs the Android APK on every tag (`android` release job,
  SDK + NDK r26d), producing `VidCraft-<version>-arm64.apk`.

**Foundations**
- `packages/core-rust`: dependency-free scoring core with a 119-case golden
  fixture and a coverage floor.
- JavaScript mirrors of every formula, parity-tested against the same fixture.
- Zero-dependency tooling: vendor sync, fixture generator, code-generated icons
  (PNG/ICO/ICNS), deterministic Chrome/Firefox archives, extension and desktop
  validators that reject dead buttons, remote code and unexpected permissions.
- 131 unit tests, Rust fmt/clippy/test/wasm jobs in CI, and a tag-driven release
  workflow.

### Notes

- No API keys, no accounts, no telemetry, no backend.
- MIT licensed, © 2026 VidCraft Contributors.

[1.1.0]: https://github.com/tit0dey/VidCraft/releases/tag/v1.1.0
[1.0.0]: https://github.com/tit0dey/VidCraft/releases/tag/v1.0.0
