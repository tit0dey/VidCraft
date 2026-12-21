# Security policy

## Supported versions

| Version | Supported |
| --- | --- |
| 1.x | Yes |

## Reporting a vulnerability

Do **not** open a public issue for a security problem. Use GitHub's private
vulnerability reporting: **Security → Report a vulnerability** on
<https://github.com/tit0dey/VidCraft>. If that is unavailable, open a minimal
issue asking for a private channel and nothing else.

Please include: affected component (extension, desktop, Rust core), version or
commit, a reproduction (ideally a tiny HTML/JS sample), and the impact you
believe it has. You will get an acknowledgement within 72 hours and a fix or a
public explanation within 30 days.

## Threat model

VidCraft processes untrusted HTML: the pages it parses are authored by third
parties, and channel titles, descriptions and tags are attacker-controlled.

What the code does about it:

- **No `eval`, no `new Function`, no dynamic code.** MV3 CSP enforces it, and
  `npm run extension:validate` rejects both.
- **No `innerHTML` for untrusted strings.** All page-derived text is inserted
  with `textContent`. Only `packages/ui` chart SVGs are injected as markup, and
  that module escapes its inputs.
- **No remote script.** The extension loads only files inside its own folder;
  the desktop webview's CSP is `script-src 'self'` with no wildcard origins.
- **Explicit fetch allowlist.** Six hosts in the browser, the same six plus
  loopback in Rust; POST is restricted to loopback; redirects are re-validated
  against the allowlist; responses are size-capped.
- **Least privilege.** The extension requests `storage` and `unlimitedStorage`
  only — no `tabs`, `history`, `cookies`, `webRequest` or `<all_urls>`.
- **No formula injection on export.** CSV cells beginning with `=`, `+`, `-`,
  `@`, tab or CR are prefixed with an apostrophe (unless they are plain numbers),
  matching OWASP guidance.
- **File names cannot escape.** Desktop exports sanitise `name` to
  `[A-Za-z0-9._-]` and are written inside the app data directory.

## Out of scope

- YouTube rate-limiting or blocking requests that look unusual.
- Changes to YouTube's HTML that break a selector (that is a bug, not a
  vulnerability — please file it with the issue template).
- Anything requiring the user to disable extension sandboxing or CSP.
