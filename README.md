# Tasky v2

Projects, tasks and time in one workspace. A rebuild of the prototype
(`vendor/tasky-app`, pinned at `07e43a7`, read-only) on Next 16, React 19,
Postgres and a custom Node server. Plans: `docs/implementation-plan.md`,
`docs/architecture.md`, `docs/security.md`.

Phase 1 (foundation) is an empty app that already looks like the prototype,
can be compared with it pixel by pixel, has the full DB schema, and deploys.

## Setup

```bash
nvm use                         # Node 22
corepack enable                 # pnpm 10, pinned in package.json
git submodule update --init     # the prototype (private repo)
pnpm install
docker compose up -d            # Postgres 16 on localhost:5432 (tasky, tasky_test, tasky_e2e)
cp .env.example .env.local      # set DATABASE_URL
pnpm db:migrate && pnpm db:seed fixtures/seed.json --reset
pnpm dev                        # http://localhost:3000 (server.ts via tsx)
```

## Commands

| | |
|---|---|
| `pnpm typecheck` / `pnpm lint` | TypeScript; ESLint incl. the hex allow-list and SEC-27 bans |
| `pnpm test` | Vitest. With `DATABASE_URL` set (and `REQUIRE_DB=1` in CI), also the seed → Postgres → JSON round-trip |
| `pnpm build` / `pnpm start` | Production build (`.next` + `dist/`) and server |
| `pnpm build:test` | Test build (`.next-test`) with the test-only routes |
| `pnpm test:e2e` | Playwright: parity against the prototype, and guards. Needs `pnpm build:test`, `pnpm build` and `E2E_DATABASE_URL` first. Pixel compares run in CI or with `PARITY_PIXELS=1` |
| `pnpm parity:selectors` | Prototype `renderVals()` vs `lib/selectors` |
| `pnpm seed:export [--check]` | Rebuild `fixtures/seed.json` from the prototype (frozen clock) |
| `pnpm hex:extract [--check]` | Rebuild `lint/hex-allowlist.json` |
| `pnpm db:generate` | New migration from `db/schema.ts` |

**Small machines:** run builds one at a time (`next build` takes ~0.4 GB
here, the prototype's ~1.3 GB). The e2e servers never build by themselves for
this reason. On a host with no system fonts (no `fonts-*` packages),
headless Chromium draws no text: install fonts, or point `FONTCONFIG_FILE` at
a fonts.conf listing some.

## Layout

`app/` routes · `server.ts`, `server/` custom server and health checks ·
`db/` schema, migrations, seed mapping (`db/seed/MAPPING.md`) · `lib/` shared
pure modules · `ui/` icons and palettes · `parity/`, `tests/e2e/` the parity
harness · `lint/` custom lint rules · `fixtures/seed.json` the parity seed ·
`Dockerfile`, `render.yaml`, `ops/` deploy (`docs/deploy.md`).
