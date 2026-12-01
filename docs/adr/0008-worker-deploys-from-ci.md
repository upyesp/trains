# The Worker deploys from GitHub Actions, path-filtered

Status: accepted 2026-12-01.

## Context

A viptrains deploy has two halves (ADR-0003): the static frontend on GitHub
Pages, built by `.github/workflows/deploy.yml` on every push to `main`; and
the Cloudflare Worker that proxies RTT, which until now was deployed by hand
(`npm run worker:deploy`) from a machine with wrangler credentials. Nothing
recorded that the second half was owed after a merge, and nothing checked it.

On 2026-12-01 the Worker's version history showed the cost. The last upload
before that day was 2026-09-24 13:50:43Z — 34 seconds *before* the ADR-0006
commit (13:51:17Z) that added `originDeparture` to the board DTO. The
frontend had consumed that field since the same afternoon's Pages deploy; the
Worker never sent it, so the arrivals tab's "This is the HH:MM from …" line
fell back to its duration wording in production for ten weeks, invisibly. The
next Worker deploy (ADR-0007) shipped ADR-0006 by accident.

## Decision

1. **The Worker deploys itself.** `.github/workflows/worker-deploy.yml` runs
   `wrangler deploy` on push to `main`, authenticating with the Cloudflare
   Account API token held as the repository secret `CLOUDFLARE_API_TOKEN`
   (the account id is a plain env variable — an identifier, not a credential).
   The Pages workflow is unchanged.
2. **It is path-filtered to the Worker's inputs.** An identical `wrangler
   deploy` still uploads a new Worker version, so deploying on every push
   would make the version history mean "the repo changed" rather than "the
   Worker changed". The workflow runs only when a push touches `worker/**`,
   `src/worker/**`, `src/lib/**` (the pure core the Worker bundles),
   `wrangler.toml`, `package.json` / `package-lock.json` (dependencies are
   bundled too), or the workflow file itself.
3. **It verifies before it ships.** The job runs the full typecheck and the
   tests for the code the Worker bundles (`src/lib`, `src/worker`) before
   deploying. The Pages job typechecks on every push, but a path-filtered job
   may be the only one that runs for a given push, so it stands on its own.
4. **Deployments are serial.** A `worker` concurrency group with
   `cancel-in-progress: false`: a superseded push waits its turn rather than
   being cancelled mid-upload.
5. **Manual deploy remains the fallback.** `npm run worker:deploy` from a
   machine with `CLOUDFLARE_API_TOKEN` exported (or after `wrangler login`)
   still works; the README documents it for hotfixes.

## Consequences

- A push that touches the Worker's inputs reaches production without a
  second step; one that doesn't costs nothing. The two halves can no longer
  drift apart silently.
- The token lives in GitHub Actions secrets as well as on the developer
  machine. On 2026-12-01 both are the same token; a dedicated token per
  consumer is preferable so one can be revoked without the other.
- The Worker's own secrets (`RTT_TOKEN`, `RESEND_API_KEY`, `CONTACT_TO`) are
  unaffected: `wrangler deploy` preserves secrets set with
  `wrangler secret put`.
- The path list is a maintenance point: a new directory the Worker bundles
  must be added to it, or changes there will not deploy.
- Without the secret the job fails loudly; it never silently skips.
- Verification after a deploy: `npx wrangler versions list --name trains-api`
  shows a CI-authored version, and the live DTO carries the field you
  shipped.
