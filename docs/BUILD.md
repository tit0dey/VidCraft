# Build and release guide

## Requirements

| Target | Needs |
| --- | --- |
| Extension | Node 20+ (only for the scripts; the extension itself is zero-build) |
| Rust core | Rust 1.77+ with `rustfmt` and `clippy` |
| Desktop | Rust 1.77+, plus the Tauri v2 system dependencies |
| Android | Rust Android targets, Android SDK + NDK, JDK 17 |

## Everyday commands

```bash
npm test                 # 131 unit tests
npm run check            # vendor + goldens + tests + both validators
npm run rust:check       # fmt, clippy -D warnings, tests, golden parity
npm run vendor           # mirror packages/* into both apps
npm run icons            # regenerate every icon (PNG, ICO, ICNS)
npm run extension:zip    # dist/vidcraft-{chrome,firefox}-<version>.zip
```

## Extension

There is no bundler. `apps/extension` **is** the artifact:

1. `chrome://extensions` → Developer mode → **Load unpacked** → `apps/extension`.
2. After editing `packages/*`, run `npm run vendor` and reload the extension.
3. `npm run extension:validate` fails on a missing file reference, an inline
   script, a dead button, an unhandled message type, a wrong icon size or an
   unexpected permission.

## Desktop (Windows, macOS, Linux)

```bash
cargo install tauri-cli --version "^2"     # once
cd apps/app-tauri
cargo tauri dev                            # hot reload against src/
cargo tauri build                          # installers in src-tauri/target/release/bundle
```

Outputs: `msi` + `nsis` (`.exe`) on Windows, `dmg` on macOS, `appimage` + `deb`
on Linux — configured in `src-tauri/tauri.conf.json`.

Linux needs `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `librsvg2-dev`,
`patchelf` and `libayatana-appindicator3-dev`.

The Rust bridge is intentionally tiny (four commands) and lives in
`src-tauri/src/commands.rs`. `cargo test` there covers URL policy, base64 and
export-name safety; the `shell` CI job runs the same tests on every pull request,
so the shell is never merged uncompiled.

## Android

```bash
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
cargo tauri android init        # generates src-tauri/gen/android (git-ignored)
cargo tauri android build --apk # or --aab for Play
```

`src-tauri/gen/` is generated, never edited by hand and never committed.

## Icons

All artwork is generated from code (`scripts/gen-icons.mjs`): a rounded square
filled with the brand gradient and a play glyph, rendered with 16× supersampling
and written through a dependency-free PNG encoder, plus `.ico` and `.icns`
containers. CI regenerates them and fails if the committed files differ, so the
art can never drift from its source.

## Release checklist

1. `npm run check && npm run rust:check` — everything green locally.
2. Merge to `main` with CI green on the PR.
3. `git tag v1.0.0 && git push origin v1.0.0`.
4. `.github/workflows/release.yml` publishes the browser archives and builds the
   three desktop installers through `tauri-action`.
5. Build the APK with `cargo tauri android build --apk` and attach it.
6. Verify the release assets, then announce.

## Continuous integration

| Workflow | Trigger | Jobs |
| --- | --- | --- |
| `ci.yml` | every push and PR | `rust` (fmt, clippy, tests, docs), `web` (vendor, goldens, icons, tests, validators, archives), `shell` (Tauri crate: `cargo test` + config/CSP/icon validation through `tauri-build`), `wasm` (core for `wasm32-unknown-unknown`), `format` (opt-in `[fmt]` auto-commit) |
| `release.yml` | tag `v*` | extension archives + desktop matrix via `tauri-action` |

CI never installs npm dependencies, because there are none.
