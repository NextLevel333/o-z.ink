# O-Z.INK architecture notes (branch `redesign/v2`)

Status: Phase 1 foundation. The public site is a faithful Astro reproduction of the production
snapshot `legacy-v1` (`97384202ada9bf921037c3164cb7f39417a97574`). Production still deploys from
`main` via the legacy GitHub Pages build and is unaffected by this branch.

## Current layout

| Path | Purpose |
|---|---|
| `src/pages/index.astro` | Faithful reproduction of `legacy-v1:index.html`; gallery rendered from data |
| `src/data/artworks.json` | Artwork records (15 `published`, 3 `archived`) migrated from `legacy-v1` |
| `src/lib/artworks.ts` | Validation and published-only selection, ordered by `position` |
| `public/` | Byte-identical copies of `CNAME`, `styles.css`, `script.js`, `cursor.svg`, `images/` |
| `scripts/verify-assets.mjs` | SHA-256 verification of originals and copies against `legacy-v1` |
| `tests/unit/` | Vitest: data parity with `legacy-v1`, validation rules |
| `tests/e2e/` | Playwright: DOM, asset, behaviour and pixel parity against `legacy-v1`; opt-in timeout-cleanup probe |
| `scripts/supervise.mjs`, `scripts/legacy-server.py` | Self-terminating, loopback-only temporary test servers |

The original root files (`index.html`, `styles.css`, `script.js`, `cursor.svg`, `CNAME`, `images/`,
`README.md`, `LICENSE`) remain untouched until an approved production cutover.

## Development workflow

Requires Node 26 LTS (`.nvmrc`; Node 24 also supported). Tests need the `legacy-v1` tag locally.

```bash
npm ci
npm run build && npm run check
npm run verify:assets -- --dist
npm test
mkdir /tmp/ozink-legacy-v1 && git archive legacy-v1 | tar -x -C /tmp/ozink-legacy-v1   # once
npm run test:e2e   # starts astro preview (127.0.0.1:4321) and scripts/legacy-server.py (127.0.0.1:4322)
```

Both temporary servers run under `scripts/supervise.mjs`, which stops them if the Playwright runner
exits for any reason, including being killed by an outer `timeout`. `scripts/legacy-server.py`
refuses non-loopback bind addresses and logs only 4xx/5xx responses and errors.

Cleanup can be verified with the opt-in probe `tests/e2e/timeout-cleanup.probe.ts`:
`OZINK_TIMEOUT_PROBE=internal` (Playwright test timeout, runner exits 1) or `external` (run under
`timeout`, which exits 124). Both servers' PIDs must be gone and ports 4321/4322 free afterwards.

Visual parity runs with a paused page clock and seeded `Math.random` so `script.js` particles are
deterministic. Screenshots are written to `test-results/parity/` (git-ignored).

## Artwork states

`draft`, `published`, `hidden`, `archived`. Only `published` artwork is rendered. The three images
unreferenced in production (`1.2.png`, `2.6.png`, `8.jpg`) are `archived`.

Previously deleted historical artwork (recoverable from Git history) is intentionally not imported,
republished or restored.

## Requirements for the backend phase (not yet implemented)

### Static fallback must never display unpublished artwork

- The build and any static fallback may only read the public, published-only view; never a
  privileged key.
- Stale fallback content must not display artwork that has since been unpublished, hidden,
  archived or deleted.
- A broken image is **not** an acceptable fallback. When the backend is unavailable, or a gallery
  entry cannot be verified as currently published, the gallery hides those entries and shows a
  graceful "gallery temporarily unavailable" state.
- The artist biography, branding and email booking must keep working during backend outages.

### Private storage

- Draft, hidden, archived and trashed originals live in a private bucket and are only served through
  short-lived signed URLs to authenticated administrators. Random filenames are not access control.
- Only published variants are copied to the public bucket; unpublishing deletes them.

### Admin isolation

- The admin app is provisionally planned for `admin.o-z.ink` on a host that can send HTTP headers,
  including `Content-Security-Policy: frame-ancestors 'none'`. JavaScript frame-busting is not the
  primary clickjacking defence. No DNS change or service creation has been made.
- All privileged operations are authorized server-side (database row-level security and storage
  policies requiring an admin role and MFA/AAL2), covered by automated policy tests.
- The PWA service worker must never cache authentication responses, API responses, signed URLs,
  drafts or other private data.

## Security limitations

### Removing previously published images

Unpublishing removes an image from the site and public storage, but cannot recall copies already
held in browser caches, CDN/proxy caches, search-engine image caches, web archives (e.g. archive.org),
screenshots, scrapes or third-party reposts.

### Archived images are not private

This repository is **public**. Every file in `images/`, including the three `archived` images, and
all historical artwork deleted from `main` remain downloadable from the repository and its Git
history. The archived images are also still served by direct URL from `public/images/` on this
branch, matching current production; this is accepted for migration testing only.

Before production cutover, review whether the unused images should remain in deployed assets.
Making them genuinely private would require removing them from the deployed build and either making
the repository private or rewriting Git history; both require explicit owner approval.

### Deferred package signature verification

`npm audit signatures` could not run in the development environment (the sigstore TUF endpoint was
unreachable). Package integrity was verified via lockfile SHA-512 hashes and registry provenance
metadata. Retry `npm audit signatures` in CI (or any network-enabled environment) before production
cutover and before each dependency upgrade.

### Obsolete deployment workflow

A workflow deleted in commit `f5fd3e8` referenced repository secrets `PAGES_TOKEN` (a personal access
token) and `PAGES_REPO`. Whether those secrets or the token still exist has not been inspected. The
repository owner should review them in GitHub settings and revoke the token if unused.

### HTTP security headers

GitHub Pages cannot send custom response headers. The public site relies on `<meta>`-delivered
policies only; header-dependent protections are reserved for the separately hosted admin app.

## Licensing notes

`LICENSE` is the MIT License, `Copyright (c) 2026 SirNext`. It is preserved in the repository but not
served by the Astro build (the legacy Pages site served it at `/LICENSE`). The page footer states
"© 2026 O-Z.Ink. All rights reserved." Because the MIT terms could be read as covering every file in
this public repository, including the artwork photographs, the owner should confirm the intended
licensing scope (for example: MIT for code, all rights reserved for artwork) before cutover. This is
not legal advice.
