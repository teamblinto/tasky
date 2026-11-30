# Prompt: Implement Phase 1 (Foundation) of Tasky v2

You are a senior full-stack engineer working in `D:\Blinto\tasky\tasky`, a fresh Next.js 16 repo. Your job is **Phase 1: Foundation** of the Tasky v2 rebuild. When you finish, the app is empty, looks like the prototype, can be compared with it pixel by pixel, has its full database schema, and deploys.

Do not build any product feature. Phase 2 adds auth, the shell and the store. If something you're about to write belongs to Phase 2 or later, stop and leave it out.

---

## 1. Read these first, in this order

1. `AGENTS.md`. This Next.js version has breaking changes. Read the guides you need in `node_modules/next/dist/docs/` **before** you write any Next code: custom server, `next.config`, CSS/PostCSS, route handlers, `cacheComponents`, and build output.
2. `docs/implementation-plan.md`: §1 (strategy and resolutions R1–R8), **§4 Phase 1** (this is your spec), and §5 (definition of done for parity).
3. `docs/architecture.md`:
   - §3.1–3.2 (how the prototype gets its look, and the parity strategy)
   - §3.3 (routing; you only need `RESERVED_SLUGS` and the URL formats)
   - **§4 (the full data model; you build all of it now)**
   - §11 (hosting, environments, health checks)
   - §12 (seed, determinism, parity harness)
   - §13 (dependencies; add only what Phase 1 needs)
   - §16 (spike status)
4. `docs/security.md`: §8.9 (secrets), §8.10 (backups), §8.11 (dependency hygiene), §8.12 (logging), and the §10 checklist. The plan numbers that checklist SEC-1 … SEC-27 in order. Phase 1 must tick **SEC-24, SEC-25 and SEC-27**.
5. `docs/feature-inventory.md`, only the sections Phase 1 covers: Part C §7 (responsive and accessibility), E.7 (breakpoints) and E.9 (URL formats).

**The prototype is the spec:** `D:\Blinto\tasky\tasky-app`, at commit `07e43a7` (its current HEAD). Treat it as **read-only**. Never edit it, install anything in it, or commit to it. Prototype paths in the docs are relative to its `src/`.

## 2. Gates: check these before writing code

Phase 1 depends on Phase 0. Check each item, then act on the result.

| Gate | How to check | If it isn't met |
|---|---|---|
| **S1** custom `server.ts` + Hocuspocus routing | Look for a spike result note in `architecture.md` §16 | Write a minimal `server.ts` that serves Next only, with `/healthz` and `/readyz`. Leave a marked TODO where `/api/events` and `/api/collab` attach (Phases 4 and 8). Don't add Hocuspocus now. |
| **S5** frozen-clock seed export | Does `fixtures/seed.json` exist? | Build it yourself as Work package D. It's a Phase 1 input. |
| **O1** hosting provider | Look for the owner's answer in the docs | Use the default (Render + Cloudflare R2). Write the infra **as code only** (`render.yaml`, `Dockerfile`). **Don't create, provision or pay for any cloud resource. Don't push secrets.** List what the owner must do by hand. |
| **O15** preview access | Same | Default: preview sits behind platform auth and holds seed data only. |

Record every gate result and every fallback you take in your final report.

## 3. Resolved conflicts between this repo and the docs

The scaffold doesn't match the docs in four places. Resolve them like this:

1. **Package manager.** The scaffold uses bun (`bun.lock`, `packageManager: bun@1.4.5`), but the plan says pnpm. Switch to **pnpm**: delete `bun.lock`, set `packageManager` to a pinned pnpm version, and commit `pnpm-lock.yaml`. *(If the user tells you to keep bun, use `bun` everywhere the plan says `pnpm`.)*
2. **Tailwind pipeline.** The scaffold uses `@tailwindcss/turbopack` and adds a turbopack CSS rule in `next.config.ts`. The prototype uses `@tailwindcss/postcss` (`tasky-app/postcss.config.mjs`). Parity needs the **same pipeline**, so:
   - remove `@tailwindcss/turbopack` and the `turbopack.rules` entry
   - add `postcss.config.mjs` copied from the prototype
   - pin `tailwindcss` and `@tailwindcss/postcss` to the **exact** versions in the prototype's `package-lock.json` (currently `4.3.3`), with no `^`
3. **Fonts.** `app/layout.tsx` uses `next/font` (Geist). **Remove it.** Self-host Inter through the prototype's `@font-face` rules (architecture §3.2 explains why).
4. **`next.config.ts` experimental flags** (`cacheComponents`, `partialPrefetching`, `experimental.agentFeedback`). Read the Next docs for each one. Keep a flag only if it doesn't change rendered output or conflict with a custom server. Justify each kept or removed flag in one line in your report.

## 4. Work packages

Do them in this order. Each one ends with its own check. Don't start the next package until the current check passes.

### A. Repo and toolchain
- TypeScript `strict`. Node 22. Use exact pins (no `^` or `~`) for `next`, `react`, `react-dom`, `tailwindcss`, `@tailwindcss/postcss`, `@playwright/test` and Playwright's Chromium.
- `server.ts` (per gate S1), run with `tsx` in dev and compiled with `tsc` for prod. Scripts: `dev`, `build` (`next build` plus `tsc` for the server), `start`, `typecheck`, `lint`, `test` (Vitest), `test:e2e` (Playwright), `db:generate`, `db:migrate`, `db:seed`.
- `/healthz` runs `select 1` and returns event-loop lag. `/readyz` returns 200 only after the first DB connection succeeds.
- Logging: one JSON line per request via `console.log(JSON.stringify(...))`. Log no emails, cookies, tokens or bodies (security.md §8.12).
- **Check:** `pnpm typecheck && pnpm lint && pnpm build` pass, and `pnpm start` serves `/healthz`.

### B. Ported visual assets (copy them; don't rewrite)
- `app/globals.css`: copy `tasky-app/src/app/globals.css` (3,595 lines) **verbatim**, minus the `.demo-*` rule ranges (34 lines reference `demo-`). Keep the same `@import` header and **no preflight**.
  - Write the removed ranges down as an explicit list in the test file.
  - Add a **Vitest test** that rebuilds the expected file (prototype minus the listed ranges) and asserts it is byte-identical to the port.
- Fonts: copy `public/fonts/inter-{400,500,600,700}.woff2` and keep the prototype's `@font-face` block. Copy `public/tasky-logo.svg` and the `icon.svg`.
- Root layout: match the prototype's `src/app/layout.jsx`, including `<div id="root">`, `themeColor: #EEF0F3`, `lang`, and the body classes. Take the metadata title and description from the prototype.
- `ui/icons.tsx`: one named component per distinct inline `<svg>` in the prototype's `components/`, with attributes and paths copied **character for character**.
  - Write a small extraction script, then review its output. Don't redraw anything.
  - Leave out the about 20 SVG strings inside `richTextBehavior.js`. Phase 8 owns them.
- `ui/palette.ts`: the data palettes only (priority colours TMB:169-175, `TEAM_COLORS` and `NOTE_COLORS` from `lib/colors.js:1-27`). No design tokens (R5).
- **Check:** the CSS diff test passes. A `/__parity/loading` page renders the prototype's `LoadingScreen` markup (`src/components/LoadingScreen.jsx`), with class strings copied verbatim.

### C. Shared pure modules (ported to TS, each with Vitest)
Port these from the prototype's `src/lib/`. Keep the behaviour identical and the outputs equal on the same inputs.
- `ids` (10-char base36; export the validator regex `^[a-z0-9]{10}$`)
- `dates` and `dateFormat`
- `routes` (copy `RESERVED_SLUGS` **unchanged**, along with the slug rules)
- `richText`: `sanitizeRichHtml` (with `sanitize-html` at the prototype's version), `markdownToHtml`, `richTextToPlain`

Tests compare the TS port against the **prototype JS module itself**, imported directly from `../tasky-app/src/lib/*.js`, on a table of inputs that includes edge cases. Don't hand-copy expected values. Freeze the clock for the date tests.

**Check:** `pnpm test` is green.

### D. Seed export (S5, if not already done)
- A Node script loads `createDemoState`/`createAccountState` from the prototype's `src/demo/mockData.js` with `Date.now`, `todayIso` and `Math.random` frozen or seeded. It writes `fixtures/seed.json`.
- If the export needs patching, alias modules **inside the export script only**. Never edit the prototype.
- **Check:** two runs produce byte-identical JSON. Commit the file.

### E. Database (Drizzle + Postgres 16)
- Drizzle schema for **every table in architecture.md §4.2**: tenancy, places, work, notes, inbox, trash, tokens, files, audit and `job_runs`, with the listed columns, enums, uniques, partial indexes and FKs.
  - Leave the Better Auth tables (`user`, `session`, `account`, `verification`) as a hand-written placeholder matching Better Auth 1.7.29's schema, or generate them with its CLI if that works without wiring auth. Phase 2 owns auth.
  - Every domain row has `workspace_id`. Deletable rows use `deleted_at` + `deleted_batch` (and `trash_id` where §4.2 lists it). Text PKs follow R3.
- Migrations come from `drizzle-kit generate` and run with `drizzle-kit migrate` as a **pre-deploy step, never at boot**. Keep them additive-first.
- `pnpm db:seed fixtures/seed.json` maps the seed into Postgres **with the same IDs**. Name-based references in the prototype become ID foreign keys (R4; architecture §4.1 lists every one).
  - Data-URL images: store them as `files` rows pointing to the bucket when it's configured. Otherwise record them in a skip list and report it. Don't put `data:` URLs into new columns (R7).
- **Round-trip test:** seed → DB → export JSON → compare with `seed.json` field by field, through an explicit, documented mapping for the name→ID conversions. **Lossless** means every seed field is either kept or listed as intentionally transformed.
- Local dev DB: a `docker-compose.yml` with Postgres 16, used by tests and CI.
- **Check:** migrate on an empty DB, seed, and run the round-trip test green.

### F. Parity harness (Playwright)
- **Prototype runner.** In CI, check out the prototype at `07e43a7`. Use a git submodule if the prototype has a remote. If it has none, **stop and ask** how CI should get it. Then run `npm ci && next build && next start` on its own port. Seed it with `addInitScript` into its localStorage data key (`dataKeyFor(slug)`, `DemoStore.js:379`) and its session key (`demo/demoSession.js:3`).
- **New-app runner.** Seed through the DB (`db:seed`), on another port.
- **Determinism:**
  - `page.clock.install` with the seed's frozen time
  - `reducedMotion: 'reduce'`
  - a CSS kill-switch for carets and `zt-logo-breathe`
  - wait for `document.fonts.ready` and for "Loading page…" to clear
- **Comparison:** `parity/captures.ts` is the single list of route × role × viewport × state. Phase 1 adds one row: the LoadingScreen page at 1440×900, 1024×768 and 390×844. Compare each new-app capture with the **prototype's live capture of the same state**, not a stored golden: `maxDiffPixelRatio: 0.001`, `threshold: 0.1`.
- Add `parity/masks.ts` (empty, each entry needs a reason) and `parity/differences.md` (empty list with its rules, per plan §5.6).
- **Test-only sign-in** as any seed user (owner Omar, manager Amina, member Yusuf, guest Ibrahim).
  - It must be **compiled out of production builds**: gate it on a build-time constant, not a runtime env check alone.
  - A test asserts the route returns **404 in a prod build**.
  - Phase 2 wires it to real sessions. For now it only needs to exist, be test-only, and 404 in prod.
- **Selector-parity runner, skeleton only:** load `seed.json` into the prototype's `TaskyModel`, dump `renderVals()` fields for a given view to JSON, and diff against a new-app selector function. Prove it runs end to end on one trivial field. Phase 5 onward fills it in.
- Visual captures run **only in CI** (Linux, the pinned Chromium). Local runs may skip the pixel compare.
- **Check:** the LoadingScreen parity is green at all three viewports. Then change one hex value in the ported CSS and confirm the harness **fails**. Revert, and say in your report that you ran this.

### G. Lint rules
- **Hex allow-list:** a script extracts the **distinct hex literals** from the prototype's JS/JSX/CSS (architecture §3.1 expects 114). Report the real count if it differs. The script writes `lint/hex-allowlist.json`.
  - An ESLint rule (`no-restricted-syntax` or a small local rule) fails on any hex literal in `.ts/.tsx` that isn't on the list, including hex inside Tailwind arbitrary values in `className` strings.
  - Add a test that proves an unlisted hex fails lint.
- **SEC-27 (no demo code):**
  - ban imports from any `demo/` path in app code (`no-restricted-imports`)
  - ban `localStorage`/`sessionStorage` outside an explicit per-viewer key allow-list (empty for now, in one file)
  - harness and seed scripts are exempt through lint overrides
- **Check:** `pnpm lint` passes on the clean tree, and each rule has a failing fixture test.

### H. CI and dependency hygiene (SEC-25)
- GitHub Actions on PR and `main`, running: install with frozen lockfile, typecheck, lint, Vitest, Postgres service + migrate + seed + round-trip, Playwright (prototype + new app, parity), and `pnpm audit --prod` (or the equivalent of `npm audit --omit=dev`), which must be clean.
- Dependabot for npm and GitHub Actions.
- Cache the Playwright browsers, and pin the Chromium revision.

### I. Deploy skeleton (SEC-24), written as code
- A `Dockerfile` on `node:22-slim` that runs `next build` and `tsc server.ts`, runs as non-root, and starts `node dist/server.js`.
- `render.yaml` (O1 default): a prod and a preview web service, with health check `/healthz` and pre-deploy `drizzle-kit migrate`.
  - Managed Postgres with PITR on a tier that supports it.
  - Preview environments on merges to `main`, preview behind access control (O15), seed-only data.
- Env var names only, no values. Use `.env.example`, which holds names only: `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_KEY`, `S3_SECRET`.
  - Make sure `.gitignore` covers `.env*` except `.env.example`.
- Backups: document the nightly `pg_dump` to R2 (kept 30 days) and bucket versioning as owner steps (architecture §11). The job itself comes in Phase 16.
- On SIGTERM, `server.ts` stops accepting connections, closes the DB pool, and exits.
- **Don't run any deploy or create any cloud resource.** Write `docs/deploy.md` with the exact manual steps the owner must take: create the services and DB, the R2 bucket with versioning, set the secrets, and set up preview access.

## 5. Rules
- Copy the visual layer byte for byte, and write all logic fresh (plan §1). Copy class strings, copy text, `data-*` attributes and ARIA **verbatim**.
- Don't add dependencies beyond architecture §13 and the ones these packages need (`postcss`, `tsx`, `vitest`, `@playwright/test`, `drizzle-orm`, `drizzle-kit`, `pg`, `sanitize-html`, `zod` only if a module needs it). No TanStack Query, Zustand, pino, Redis or `next/font`.
- No secrets in the repo, the image or the logs.
- Make small, focused commits on a feature branch (`phase-1-foundation`), one per work package. Don't push or open a PR unless the user asks.
- Don't edit the docs to fit your implementation. If a doc is wrong or two docs conflict, follow `security.md` over the other docs, and the plan's lead resolutions over the architecture drafts. Then **list the conflict in your report**.
- If you're blocked on something only the owner can decide, stop that package, take the documented default if there is one, and report it. Don't guess on security.

## 6. Acceptance: Phase 1 is done when all of these hold
- [ ] The CSS-diff Vitest test passes.
- [ ] The LoadingScreen page matches the prototype at 1440×900, 1024×768 and 390×844 under the §5 thresholds.
- [ ] The harness runs in CI and **fails on purpose** when one hex value is changed (shown, then reverted).
- [ ] The seed → DB → JSON round-trip is lossless, under the documented mapping.
- [ ] Preview deploy on every merge to `main` is configured in `render.yaml` (it goes live once the owner provisions it).
- [ ] **SEC-24:** secrets exist only as host env vars (`.env.example` holds names only); backups and PITR are configured or documented as owner steps.
- [ ] **SEC-25:** the dependency audit is clean in CI, and Dependabot is enabled.
- [ ] **SEC-27:** the lint bans on `demo/` imports and unlisted `localStorage` are in place, each with a failing fixture.
- [ ] The test-only sign-in returns 404 in a production build (test).
- [ ] `pnpm typecheck`, `lint`, `test`, `build` and `test:e2e` are all green locally, except the pixel compares, which run in CI only.

## 7. Final report (your last message)
1. Gate results (S1, S5, O1, O15) and the fallbacks you took.
2. A short list of what you built, by work package, with file paths.
3. The exact commands you ran and their pass/fail output for each acceptance item. Don't claim a check passed unless you ran it.
4. The real hex count, the removed CSS line ranges, and the seed round-trip mapping.
5. Doc conflicts you found, and how you resolved them.
6. Owner actions needed: provisioning, secrets, preview access, and a prototype remote for CI.
7. Anything you skipped, and why.
