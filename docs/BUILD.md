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

### Android builds in CI

The `android` job in `.github/workflows/release.yml` runs on every tag:

1. `actions/setup-java` (JDK 17) + `android-actions/setup-android` + `nttld/setup-ndk` (r26d)
2. `cargo tauri android init --ci` (the generated project is git-ignored, so CI creates it)
3. `cargo tauri android build --apk --target aarch64`
4. `zipalign` + `apksigner` from the SDK build-tools, then upload as `VidCraft-<version>-arm64.apk`

Signing has two modes:

| Secrets present | Result |
| --- | --- |
| none | a throwaway RSA-3072 key is generated for that run — the APK installs via sideload, but every build has a different signature |
| `ANDROID_KEY_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, optionally `ANDROID_KEY_PASSWORD` | the real keystore signs the APK, so upgrades install over each other and the artifact is Play-ready (upload the `.aab` with `--aab`) |

Add the keystore as `base64 -w0 release.jks` in the `ANDROID_KEY_BASE64` secret. Only publish a Play build from a key you control.

## Icons

All artwork is generated from code (`scripts/gen-icons.mjs`): a rounded square
filled with the brand gradient and a play glyph, rendered with 16× supersampling
and written through a dependency-free PNG encoder, plus `.ico` and `.icns`
containers. CI regenerates them and fails if the committed files differ, so the
art can never drift from its source.

## Release checklist

1. `npm run check && npm run rust:check` — everything green locally.
2. Merge to `main` with CI green on the PR.
3. `git tag v1.2.0 && git push origin v1.2.0`.
4. `.github/workflows/release.yml` publishes the browser archives, builds the
   three desktop installers through `tauri-action`, and builds + signs the
   Android APK.
5. Verify the release assets (9+ files, including `VidCraft-<version>-arm64.apk`), then announce.

## Verifying the app without a GUI

Three layers, none of which need a browser or a device:

| Command | What it proves |
| --- | --- |
| `node scripts/run-tests.mjs` | `studio-core.test.js` (channel input, outlier maths, ideas, scripts, SEO snapshots, transcripts, escaping), `ui-contract.test.js` (tab bar, safe areas, WCAG AA contrast of both themes, overflow guards, the two audited `innerHTML` sinks) and `app-flow.test.js`, which runs the real `app.js` against a minimal DOM and a stubbed bridge: connect → scan → ideas → coach → optimize → settings |
| `node scripts/validate-app.mjs` | the four Rust commands, the four bridge calls, every element id, every nav section and the CSP |
| `cargo test -p vidcraft -- --ignored live_bridge` | a real HTTPS fetch performed by `reqwest` inside the Rust process — there is no page origin, so no CORS preflight can block it. Ignored in CI because it needs network access |

## Continuous integration

| Workflow | Trigger | Jobs |
| --- | --- | --- |
| `ci.yml` | every push and PR | `rust` (fmt, clippy, tests, docs), `web` (vendor, goldens, icons, 193 tests, validators, archives), `shell` (Tauri crate: `cargo test` + config/CSP/icon validation through `tauri-build`), `wasm` (core for `wasm32-unknown-unknown`), `format` (opt-in `[fmt]` auto-commit) |
| `release.yml` | tag `v*` | extension archives, desktop matrix via `tauri-action`, Android APK via the SDK/NDK job |

CI never installs npm dependencies, because there are none.
