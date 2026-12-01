# trains

Live UK mainline departure and arrival boards at **[www.viptrains.org.uk](https://www.viptrains.org.uk)**.
Updated every 30 seconds from [Real-Time Trains](https://realtimetrains.co.uk/) via a caching proxy.

Accessibility is a first-class concern (WCAG 2.2 AA, with screen-reader users as a primary
audience): only meaningful changes are announced, and platform state is never conveyed by
colour alone. See [CONTEXT.md](./CONTEXT.md) and [docs/adr/](./docs/adr/).

## Architecture

- **Frontend** — static [Astro](https://astro.build) site on GitHub Pages. Each station
  gets a pre-rendered shell at `/stations/<crs>` that live-refreshes in the browser.
- **Proxy** — Cloudflare Worker (`https://trains-api.upyesp.workers.dev`) holds the RTT
  credentials, caches boards for ~30s, and serves CORS. The RTT token never reaches the
  browser. See [`worker/`](./worker) and [`src/worker/`](./src/worker).
- **Pure core** — `src/lib/` is tested, platform-free logic (RTT→Board mapping,
  meaningful-change diffing, stale-while-error selection, token exchange) shared by both.

## Develop

```sh
npm install
npm run dev                       # http://localhost:4321, hits the live Worker
PUBLIC_MOCK=true npm run dev      # offline, canned board (no Worker needed)
```

Scripts: `dev`, `build`, `preview`, `typecheck` (`astro sync` + `tsc` for both the
client/DOM and Worker/no-DOM projects), `test`.

## Deploy

A deploy has two halves (ADR-0003), both automatic on push to `main`:

- **Pages (the frontend)** — [`.github/workflows/deploy.yml`](./.github/workflows/deploy.yml)
  builds and publishes the site on every push. **One-time setup** (repo → Settings → Pages):
  set **Source = GitHub Actions**. The custom domain `www.viptrains.org.uk` is declared in
  [`public/CNAME`](./public/CNAME) and copied into the build output; `public/.nojekyll`
  disables Jekyll so the `/_astro/` assets ship intact. No secret is needed — the frontend
  only knows the Worker's public URL.
- **The Worker (the RTT proxy)** — [`.github/workflows/worker-deploy.yml`](./.github/workflows/worker-deploy.yml)
  runs `wrangler deploy` when a push touches the Worker's inputs (`worker/`, `src/worker/`,
  `src/lib/`, `wrangler.toml`, `package*.json`), after typechecking and testing the code it
  bundles (ADR-0008). It authenticates with the repository secret `CLOUDFLARE_API_TOKEN`, a
  Cloudflare Account API token (the *Edit Cloudflare Workers* template). Without that secret
  the job fails loudly — it never silently skips.

Secrets live in two places. **GitHub Actions:** `CLOUDFLARE_API_TOKEN`. **Cloudflare**
(`npx wrangler secret put <NAME>` — set once, preserved by every deploy): `RTT_TOKEN`
(see [ADR-0004](./docs/adr/0004-rtt-ng-api-data-rtt-io-bearer.md)), `RESEND_API_KEY` and
`CONTACT_TO` (the contact form, see [`wrangler.toml`](./wrangler.toml)).

**Manual Worker deploy** (a hotfix, or a checkout without the secret): `npm run worker:deploy`
with `CLOUDFLARE_API_TOKEN` exported, or after `npx wrangler login`. Verify either route with
`npx wrangler versions list --name trains-api`, then check the live DTO carries the field you
shipped, e.g. `curl 'https://trains-api.upyesp.workers.dev/service?id=<id>'`.
