# Changelog

All notable changes to VidCraft are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres
to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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

[1.0.0]: https://github.com/tit0dey/VidCraft/releases/tag/v1.0.0
