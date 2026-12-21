# Contributing to VidCraft

Thanks for helping. VidCraft is a small, deliberately dependency-free codebase;
the rules below keep it that way.

## The three rules

1. **No API keys, ever.** Not YouTube Data API, not OpenAI, not Gemini. If a
   feature needs a credential, it does not ship.
2. **No telemetry and no backend.** Everything runs on the user's device. The
   only allowed hosts are the six in `apps/extension/manifest.json`.
3. **No invented numbers.** Every metric must be traceable to an observation
   (page bytes, autocomplete, or pixels). "No Data" is an acceptable answer;
   a guess is not.

## Changing a formula

The Rust core is the source of truth.

```bash
# 1. edit the algorithm
$EDITOR packages/core-rust/src/metrics.rs

# 2. regenerate the shared fixture
node scripts/gen-golden.mjs

# 3. mirror it in JavaScript until both sides agree
$EDITOR apps/extension/src/scoring.js

# 4. propagate to the apps
node scripts/vendor.mjs

# 5. prove it
node scripts/gen-golden.mjs --check
npm test
npm run rust:check
```

`packages/core-rust/tests/golden_parity.rs` and
`apps/extension/test/scoring.test.js` read the same fixture, so a formula that
drifts fails both. Never hand-edit `fixtures/golden.tsv`, and never lower the
coverage floor below the real field count.

## Adding a feature

- Shared logic belongs in `packages/*` (no dependencies, UMD, tested with
  `node:test`). Run `npm run vendor` afterwards.
- Browser-only behaviour belongs in `apps/extension/src/*` and must degrade
  gracefully when `document`, `chrome` or IndexedDB is missing.
- Anything the desktop app also needs should go through
  `root.VidCraftTransport` rather than calling `fetch` directly.
- UI text: no `innerHTML` for user or page-derived strings. `textContent` only.
  The single exception is the SVG output of `packages/ui`, which escapes inputs.
- Every new button must be wired; `npm run extension:validate` and
  `npm run app:validate` fail on dead controls.

## Style

- JavaScript: ES5-compatible syntax inside `apps/` and `packages/` (no optional
  chaining, no `??`, no arrow functions in shipped files) so the extension runs
  on the oldest supported browsers. Tests may use modern syntax.
- Rust: `cargo fmt` and `clippy -D warnings` are enforced.
- Comments explain *why*, not *what*. No `TODO`, `FIXME`, `XXX` or `HACK`
  markers — both validators reject them. Land the change or open an issue.

## Commits and pull requests

- Conventional-ish subjects: `feat:`, `fix:`, `docs:`, `test:`, `chore:`,
  `perf:`, `refactor:`.
- One logical change per PR. Include the manual test you ran (which browser,
  which page type, which mode).
- Add `[fmt]` to a commit message to have CI run `cargo fmt` and commit the
  result back to your branch.
- CI must be green: `rust`, `web` and `wasm` jobs.

## Reporting bugs

Use the issue templates. The most useful report includes: browser and version,
page type (`watch`, `shorts`, `search`, `channel`, `studio`, `feed`), the exact
number that looks wrong, and — if you can — the raw value you expected. Ledger
dumps of `ytInitialData` are welcome when a parser breaks, but strip anything
personal first.

## Translations

Every user-facing string is currently English. A locale layer is welcome as a
`packages/i18n` addition with the same rules: no network, no dependency, tests
in `node:test`.
