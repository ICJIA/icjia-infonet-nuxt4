<p align="center">
  <a href="https://infonet.icjia.illinois.gov">
    <img src="./public/og-image.png" alt="InfoNet — statewide victim-services data collection &amp; reporting system" width="800">
  </a>
</p>

<p align="center">
  <a href="https://app.netlify.com/sites/icjia-infonet/deploys"><img alt="Netlify status" src="https://api.netlify.com/api/v1/badges/f9b9ef26-d98b-4df5-8d10-77c1a2b72189/deploy-status"></a>
  <img alt="Astro" src="https://img.shields.io/badge/Astro-7-FF5D01?logo=astro&logoColor=white">
  <img alt="Alpine.js" src="https://img.shields.io/badge/Alpine.js-3-77C1D2?logo=alpine.js&logoColor=white">
  <img alt="Tailwind" src="https://img.shields.io/badge/Tailwind-4-38BDF8?logo=tailwindcss&logoColor=white">
  <img alt="Pagefind" src="https://img.shields.io/badge/Pagefind-1.6-7C3AED">
  <img alt="Node" src="https://img.shields.io/badge/Node-24%20LTS-339933?logo=node.js&logoColor=white">
  <img alt="pnpm" src="https://img.shields.io/badge/pnpm-10-F69220?logo=pnpm&logoColor=white">
  <img alt="License" src="https://img.shields.io/badge/license-MIT-green">
</p>

# ICJIA InfoNet

Production source for [infonet.icjia.illinois.gov](https://infonet.icjia.illinois.gov).

**Stack:** Astro 7 · Alpine.js 3 · Tailwind 4 · Pagefind · Sharp · Strapi v4 GraphQL

The hero artwork above is generated from [`public/og-image.svg`](./public/og-image.svg) — edit the SVG and run `pnpm og:image` to regenerate the 1200×630 PNG used for Open Graph / Twitter cards.

InfoNet is a web-based data collection and reporting system used by victim service providers in Illinois to facilitate standardized statewide data collection. This repo is the public website, migrated to Astro from Nuxt 4 + Vuetify in v3.0.0 (2026-05-26).

## Quick start

```bash
pnpm install          # one-time install
pnpm dev              # localhost:4321 — fast iteration (no fetch, no pagefind)
pnpm build            # full production build (2-pass + pagefind + og-image)
pnpm preview          # serve dist/ locally on :4322
pnpm check            # astro check (type + diagnostics)
pnpm test:security    # sanitizer red-team regression test (also runs in build)
pnpm csp:check        # dist/ inline-script hashes vs netlify.toml CSP (also runs in build)
```

Node 24 (see `.nvmrc`; Netlify pins the same version in `netlify.toml`). Astro 7 requires Node ≥ 22.23.4.

### Build chain

`pnpm build` runs these phases in order:

0. **`test:security` + `smoke:strapi`** — sanitizer regression test, then a live Strapi schema smoke test
1. **`fetch-dap-data`** — refetches the `/data-and-publications/` list from the Research Hub + publist APIs → `src/data/dataAndPublications.json` (selection rules in the script header; any API error fails the build)
2. **First Astro build** — seeds `.cache/strapi/<sha256>.json` with GraphQL responses
3. **`fetch-cms-images`** — Sharp resamples Strapi attachments → `public/_cms-img/<hash>/<width>.<ext>` + `src/lib/cms-image-manifest.json`
4. **`fetch-dap-splash`** — Sharp resamples Research Hub splash images for the DAP cards → `public/_cms-img/dap/` + `src/data/dap-splash-manifest.json`
5. **Second Astro build** — emits final HTML using the manifest for `<img srcset>` (zero Thumbor at runtime)
6. **`pagefind --site dist`** — generates search index under `dist/pagefind/`
7. **`og:image`** — Sharp SVG → 1200×630 PNG, dual-write `public/og-image.png` + `dist/og-image.png`
8. **`csp:check`** — fails the build if any inline script in `dist/` has a hash missing from the `netlify.toml` CSP (see [Security](#security-audit-redblue-2026-12-08))

For dev iteration, `pnpm build:fast` skips the data/image fetch, pagefind, and og steps.

### Scheduled rebuild

[`netlify/functions/scheduled-rebuild.mjs`](./netlify/functions/scheduled-rebuild.mjs) is a Netlify scheduled function that triggers a production build at 09:00 UTC every third day (72 h apart; shorter across a month end), so newly tagged Research Hub / publist items reach `/data-and-publications/` without a commit. Each rebuild also publishes any pending Strapi edits. The build hook URL lives in Netlify as the `SCHEDULED_REBUILD_HOOK_URL` env var (Functions scope), never in this public repo. Change the cadence via `config.schedule` (cron, UTC).

## Project layout

```
/
├── src/
│   ├── components/       # AppNav, AppSidebar, AppFooter, Breadcrumb, HomeBoxes,
│   │                     # HomeBarGraph, Toc, ReadProgress, CmsImage, cards, etc.
│   ├── layouts/          # BaseLayout.astro (skip-link, SEO, URL normalizer, Plausible)
│   ├── lib/              # strapi.ts, queries.ts, schemas.ts, markdown.ts, dates.ts,
│   │                     # siteConfig.ts, menu.ts, cms-image-manifest.json
│   ├── pages/            # Static + dynamic routes (14 logical → 45 emitted)
│   ├── scripts/          # alpine-entry.ts (bundled Alpine + focus plugin)
│   └── styles/           # global.css (@theme, fonts, github-markdown.css)
├── scripts/              # build-og-image.mjs, csp-hashes.mjs, fetch-cms-images.mjs,
│                         # fetch-dap-data.mjs, fetch-dap-splash.mjs,
│                         # smoke-strapi.mjs, smoke-no-legacy.mjs, test-sanitizer.ts
├── netlify/functions/    # scheduled-rebuild.mjs (72-hour production rebuild)
├── public/               # favicon, robots.txt, og-image.png, _cms-img/<hash>/...
├── docs/                 # Migration spec + per-phase plans + audit logs
├── .github/dependabot.yml  # Grouped monthly dependency updates
└── netlify.toml          # Build config + CSP headers
```

## Security audit (red/blue, 2026-12-08)

A full adversarial review of the site, its build pipeline, its CMS boundary and its hosting configuration. The **red** side attacked; the **blue** side fixed what was found and added controls so the same class of problem can't come back silently.

### Threat model

InfoNet is a **static site**: no server-side code runs at request time except one Netlify scheduled function, and visitors never log in. The realistic attack paths are:

| # | Path | Attacker |
|---|---|---|
| T1 | CMS content → `renderMarkdown()` → `set:html` (stored XSS on a `.illinois.gov` origin) | A compromised or careless Strapi editor account |
| T2 | Upstream data → build scripts (Research Hub / publist APIs, Strapi uploads) | A compromised upstream API |
| T3 | Dependencies (npm supply chain, known CVEs) | Anyone publishing a vulnerable or malicious package |
| T4 | Hosting / headers (CSP, framing, transport) | Network attacker, clickjacker, injected-script author |
| T5 | Public repo (leaked secrets, unprotected `main`) | Anyone who reads or pushes to the repo |
| T6 | Strapi API (`infonet.icjia-api.cloud`): public read/write permissions, contact-form submissions (PII) | Unauthenticated internet user |

### Method

- **Dependencies:** all open Dependabot alerts + `pnpm audit`.
- **Sanitizer red team:** 23 attack payloads (script tags, event handlers, `javascript:`/`data:` URLs, entity-obfuscated URLs, SVG, **Alpine directives** — critical because the CSP permits `'unsafe-eval'` —, heading-id breakout, iframe/form/meta/base/object injection, CSS overlays, MDC placeholder forgery, lookalike domains) run through the real `renderMarkdown()`. Kept as a permanent test: `pnpm test:security`.
- **Source review:** every `set:html` sink, every Alpine attribute built from data, JSON-LD output, client scripts that read `location` (`?theme`, `?q`, `?subject`, `#hash`), the YouTube facade, all build scripts that write files or fetch URLs.
- **Live probes (read-only, unauthenticated):** Strapi REST + GraphQL permissions on `forms`, `users`, `upload`, admin APIs; production response headers.
- **Browser verification:** the Deploy Preview (which applies the real `netlify.toml` headers) checked for CSP violations in Chrome.
- **Repo hygiene:** full git-history secret sweep, `.gitignore`, GitHub security settings, branch protection.

### Findings and mitigations

| ID | Severity | Finding | Mitigation | Status |
|---|---|---|---|---|
| F1 | **High** | **CSP hash drift.** Astro 7 changed 4 of the 7 inline-script hashes. With the old CSP the browser blocked the theme-init, DAP filter, FAQ deep-link and news reading-progress scripts — confirmed on the Deploy Preview (`dapFilter is not defined`; the filters went dead). The local preview never applies `netlify.toml` headers, so nothing caught it. The tempting "fix" for this class of bug is adding `'unsafe-inline'`, which would disable the CSP's XSS protection. | Hashes regenerated. New `pnpm csp:check` runs at the end of every `pnpm build` and **fails the build** when any inline script's hash is missing from `netlify.toml`, so a framework upgrade or script edit can no longer ship a broken (or weakened) CSP. | Fixed |
| F2 | **High** | **30 open Dependabot advisories** (7 high): astro (XSS, image-endpoint file read), vite/launch-editor, devalue, markdown-it (3× quadratic DoS), sharp/librsvg CVE, zod, fast-uri, smol-toml, source-map-js, js-yaml. The two open Dependabot PRs pinned versions older than the fixes. Real exposure was lower than the count suggests: most affected code runs only at build time on trusted input. | astro 7.4.14, sharp 0.35.6, zod 4.6.7, markdown-it 14.3.3 + transitive refresh; `pnpm audit` clean. Grouped monthly Dependabot version updates added (`.github/dependabot.yml`) so routine bumps arrive as one PR instead of stale singles. | Fixed |
| F3 | Medium | **Build would fail on Netlify.** Astro 7 needs Node ≥ 22.23.4; `netlify.toml` pinned 22.22.2 (the first Deploy Preview failed). | Netlify + new `.nvmrc` pinned to Node 24.22.3 (the verified version); `engines.node` raised to `>=22.23.4`. | Fixed |
| F4 | Low | **Third-party iframes passed the sanitizer.** The xss whitelist allowed `<iframe src>` to any http(s) origin; only CSP `frame-src` stopped a CMS-authored frame (phishing overlay, drive-by page) from loading. | Non-YouTube iframes are stripped at build time after the YouTube facade rewrite. Current CMS content has only one iframe (YouTube), so nothing is lost. | Fixed |
| F5 | Low | **Path traversal in a build script.** `fetch-dap-splash.mjs` used the Research Hub `_id` verbatim as a filename under `public/` and `dist/`; a malicious upstream value like `../../x` could write outside the directory. | `_id` must match `^[A-Za-z0-9_-]{1,64}$` or the article is skipped. Research Hub article slugs are also `encodeURIComponent`-ed in card links (no current slug changes). | Fixed |
| F6 | Low | **Lookalike domains treated as internal.** The external-link regex used a hostname *prefix* match, so `infonet.icjia.illinois.gov.evil.example` got no `target`/`rel` treatment. Not directly exploitable (no `target`, so no tab-nabbing), but the classifier was wrong. | Exact `URL().hostname` comparison. Covered by `test:security`. | Fixed |
| F7 | Low | **`.gitignore` covered only `.env` and `.env.production`**: `.env.local`, `.env.development` etc. could be committed to this **public** repo. | `.env.*` ignored, with `!.env.sample` as the one exception. History sweep found no committed secrets (the old `.env.sample` holds only public URLs). | Fixed |
| F8 | Low | **GitHub secret scanning + push protection were disabled, and `main` had no branch protection** on a public repo. GitGuardian checked PRs, but a direct push to `main` bypassed it. | **Enabled 2026-12-08:** secret scanning + push protection (initial history scan: 0 alerts). `main` is protected: changes land only by pull request, the `deploy/netlify` (Deploy Preview build) and GitGuardian checks must pass, force-push and deletion are blocked, and the rules apply to admins too. | Fixed |
| F9 | Info | **Strapi server fingerprinting.** GraphQL introspection is enabled, `X-Powered-By: Strapi` is sent, `/admin` is reachable from the internet. Permissions themselves are correct (B2 below). | Strapi-side (separate repo): disable introspection in production (`graphql.config.apolloServer.introspection = false`), drop `X-Powered-By` (`strapi::poweredBy` middleware), restrict `/admin` by IP or SSO and require MFA for editors. | **Open — CMS repo** |
| F10 | Info | **Contact form has no visible abuse control.** `/contact/` POSTs unauthenticated to Strapi `/api/forms` and `mail.icjia.cloud`; no CAPTCHA or honeypot. A bot can post directly to the endpoints, so a client-side control alone would not help. | Confirm rate limiting / spam filtering on both endpoints server-side (Strapi `strapi::ratelimit` or nginx `limit_req`; mailer equivalent). | **Open — server-side** |

### Accepted risks (reviewed, deliberately not changed)

| Risk | Why it is accepted | Exit path |
|---|---|---|
| CSP `script-src 'unsafe-eval'` | Alpine.js 3 evaluates directive strings at runtime and cannot work without it. The danger is an injected Alpine attribute; the red team confirmed the sanitizer strips every `x-*`, `@*` and `:*` attribute from CMS HTML, and every Alpine expression built in templates interpolates only numbers, generated ids, constants or `JSON.stringify` output. | Migrate to `@alpinejs/csp` (pre-registered `Alpine.data` components, no inline expressions), then drop `'unsafe-eval'`. |
| CSP `style-src 'unsafe-inline'` | Needed for Astro scoped styles and the inline `style` attributes on CMS bio images. CSS injection is constrained: the sanitizer's CSS whitelist only permits layout properties (no `position`, `url()`, `z-index`). | Hash Astro's inline styles if Astro adds support. |
| Plausible script loaded without SRI | Self-hosted, ICJIA-controlled host; SRI would break on every Plausible upgrade. | — |
| `javascript:` in an `<img srcset>` survives sanitizing | Browsers never execute `srcset` URLs; it renders as a broken image. | — |
| Forged MDC placeholder in CMS text yields a dangling component index | Templates guard with `mdcRefs[i]` (undefined → nothing) and render only an allow-list of four components. | — |

### Controls verified working (blue)

- **B1 — Sanitizer:** markdown-it → `xss` whitelist → post-processing. All 23 payloads neutralized; `pnpm test:security` runs in every build.
- **B2 — Strapi permissions:** `forms` (contact submissions, PII), `users`, `upload` and admin APIs return 403 to the public over both REST and GraphQL; only published content is readable.
- **B3 — Headers:** CSP with per-script hashes, `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`, `object-src 'none'` (added), HSTS 2 years + preload, `nosniff`, strict referrer policy, Permissions-Policy (now also denies payment, USB and Topics).
- **B4 — JSON-LD:** serialized with `<` → `\u003c`, so CMS text cannot close the `<script>` block.
- **B5 — Client scripts:** every `location`-derived value reaches a safe sink: allow-listed (`?theme`), `.value` / `x-model` (`?q`, `?subject`, length-capped), or `getElementById` (`#hash`). The YouTube facade re-validates the video id before building the iframe with DOM APIs.
- **B6 — Build pipeline:** CMS image URLs are restricted to `/uploads/*.{jpg,png,gif,webp}` on the Strapi origin (no SSRF); cache/output filenames are sha256 hashes; publist links must be absolute http(s) URLs.
- **B7 — Secrets:** the rebuild hook URL lives only in Netlify env vars; no secrets in git history; GitHub secret scanning + push protection block secret pushes on every branch, and GitGuardian scans every PR.
- **B8 — Supply chain:** `pnpm` with `onlyBuiltDependencies` (only `esbuild` and `sharp` may run install scripts); lockfile committed.
- **B9 — `main` branch protection:** PR-only, Deploy Preview build + GitGuardian required, no force-push/deletion, admins included. Every production deploy therefore has a passing preview first.

### Keeping it secure

- **After any framework upgrade or inline-script edit:** `pnpm build` will fail at `csp:check` if the CSP is stale. Run `pnpm csp-hashes`, paste the `script-src` hashes into `netlify.toml`, rebuild. **Never** "fix" it with `'unsafe-inline'`.
- **After any change to `src/lib/markdown.ts` or the xss whitelist:** `pnpm test:security`. Add a payload for any new tag or attribute you allow.
- **Before merging to `main`** (the only way in; direct pushes are rejected): check the Deploy Preview's browser console. It is the only environment that applies the production headers.
- **Re-audit** when adding a form, an API call, a new embed type or any runtime (server/edge) code; each changes the threat model above.

## Hard rules (from migration spec)

- **pnpm 10 only.** No yarn, no npm.
- **No `@astrojs/vue`.** Every component is `.astro` + Alpine for interactivity.
- **No Thumbor at runtime.** All images self-hosted via Sharp pipeline.
- **Pixel-perfect mandate.** This is a tech swap, not a redesign — managers approved the legacy look. Visual or functional drift vs `infonet.icjia.illinois.gov` is a defect.
- **Per-phase audit gates (still in effect for any future change):** mobile Lighthouse Perf ≥ 98, A11y = 100, BP = 100, SEO = 100, axe-core AA = 0.
- **`trailingSlash: 'always'`** in `astro.config.ts`.
- **`prefers-reduced-motion: reduce`** honored on every animation.

## Migration history

The Vue 3 / Nuxt 4 / Vuetify 3 lineage shipped through v2.3.9 (2026-05-06). The Astro / Alpine / Tailwind cutover (v3.0.0, this commit) delivered:

| Mobile metric | v2.3.9 (legacy) | v3.0.0 (Astro) | Δ |
|---|---:|---:|---:|
| Perf | 55 – 61 | 98 – 100 | +37 to +43 |
| A11y | 100 | 100 | 0 |
| SEO | 92 – 100 | 100 | +8 on listing/detail/contact |
| axe-core AA | 0 | 0 | 0 |
| CLS (home) | 0.13 | 0.00 | -0.13 |

Full migration plan + per-phase audit logs are preserved under [`docs/`](./docs/) for institutional knowledge:

- [`docs/superpowers/specs/2026-05-26-astro-migration-design.md`](./docs/superpowers/specs/2026-05-26-astro-migration-design.md) — design spec
- [`docs/superpowers/plans/2026-05-26-astro-migration-phase{1..7}.md`](./docs/superpowers/plans/) — phase plans
- [`docs/perf/phase{0..7}-<sha>.md`](./docs/perf/) — phase audit logs
- [`docs/astro-conversion-checklist-v6.2.md`](./docs/astro-conversion-checklist-v6.2.md) — canonical ICJIA migration playbook. **v6.2 (2026-05-27) increment** adds Infonet post-cutover lessons (Tailwind utility grids for flex/grid layouts, `inlineStylesheets` text-LCP vs image-LCP trade-off, YouTube facade, MDC sentinel placeholders, Strapi v3 base64 splash pipeline) plus a full **Flagship (icjia.illinois.gov) scale-specific guidance** section for the upcoming 2000+-page Vue 2 + Strapi v3 migration.
- [`docs/icjia-strapi-cheatsheet.md`](./docs/icjia-strapi-cheatsheet.md) — Strapi reference (Infonet findings appended)
- [`docs/llm-migration-prompt.md`](./docs/llm-migration-prompt.md) — bootstrap prompt for the next ICJIA migration. **Updated 2026-05-27** with Hard Rule #0 (Tailwind utility classes for all flex/grid layouts) and a flagship-specific concerns section (build budget at scale, Strapi v3 vs v4 response shape, listings pagination, PDF URL stability, RUM via Plausible).

Rollback point: git tag `v1-final` preserves the final pre-cutover legacy state.

## License

See [LICENSE.md](./LICENSE.md).
