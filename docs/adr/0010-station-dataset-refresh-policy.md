# Station dataset refresh policy: check upstream on every site change

Date: 2026-12-02

## Context

The station list (`src/data/stations-source.json`, verbatim from the
`davwheat/uk-railway-stations` ODbL dataset) was imported once at repo
creation (2026-09-07, upstream ~v1.10.x) and never refreshed. Three months
later the site was missing three live stations — Balgray (BGY),
Okehampton Interchange (OKI), Bristol Brabazon (BBZ) — while listing one dead
entry (Norton Bridge, NTB), and ~700 station coordinates had drifted from
upstream's correction pass (worst: Surrey Quays ~10.7 km off). A user could
not find OKI in search the day the refresh shipped; the client-side fetch also
cached the list indefinitely (separately fixed in `6ce2ef5` with versioned,
revalidating fetches).

Root cause of the data staleness: freshness depended on someone remembering.
Upstream adds new stations manually and is often ahead of the Trainline root
dataset, so releases are irregular and easy to miss.

## Decision

1. **Every change to the website includes an upstream freshness check.**
   Before committing any site change, fetch upstream `main`
   (`raw.githubusercontent.com/davwheat/uk-railway-stations/main/stations.json`),
   compare byte-for-byte (SHA-256) against the committed
   `stations-source.json`, and diff the entries.
2. **If upstream changed, refresh in the same push** (or an immediately
   preceding commit): replace `stations-source.json`, run
   `node scripts/gen-stations.mjs`, verify the diff
   (additions/removals/renames/coordinates), run `npm test` and
   `npm run typecheck`, and validate any NEW CRS codes against the production
   board API (`https://trains-api.upyesp.workers.dev/board/<CRS>` → HTTP 200
   with services) before shipping. A removal is only accepted with upstream
   confirmation plus an empty/404 board.
3. **If unchanged, nothing ships** — note "stations checked <date>, no
   change" in the commit body or PR description of substantive changes.
4. **Every actual refresh appends a line** to the Snapshot provenance section
   of `src/data/SOURCES.md` (date, upstream version/commit, delta).

This is an agent-facing standing rule, mirrored in the repo `AGENTS.md` so
every session sees it without reading ADRs.

## Consequences

- Station-data staleness is bounded by deployment frequency, not memory.
- Deploys may carry a data delta; the provenance log keeps each refresh
  auditable.
- The check costs one HTTPS GET plus a byte compare (~300 KB) per change
  session; no scheduled automation is required (a weekly upstream-watch bot
  remains a possible future complement, not a replacement).
