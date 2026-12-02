// @ts-check
import { defineConfig } from 'astro/config';

// Static site published to GitHub Pages on the custom domain www.viptrains.org.uk
// (apex via CNAME, served at the site root -> no base path). Live board data is
// served by a separate Cloudflare Worker (worker/ + src/worker/); the client
// talks to it via the PUBLIC_API URL (default: the deployed Worker).
//
// Public env vars (exposed to the client automatically by Astro):
//   PUBLIC_API   - Worker base URL (default https://trains-api.upyesp.workers.dev)
//   PUBLIC_MOCK  - "true" to serve a canned board for offline dev
export default defineConfig({
  site: 'https://www.viptrains.org.uk',
  output: 'static',
  vite: {
    define: {
      // Build stamp for the client-side /stations.json fetches. Versioning the
      // URL means every deploy is a cache miss for returning visitors, so a
      // refreshed dataset is picked up on the next normal page load — no hard
      // refresh needed. (Previously the fetch used cache:'force-cache', which
      // serves a cached copy EVEN WHEN STALE, so browsers kept old station
      // lists forever after a data update.)
      __STATIONS_REV__: JSON.stringify(
        new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12),
      ),
    },
  },
});
