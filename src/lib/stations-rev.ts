// Build stamp for cache-busting client-side /stations.json fetches.
//
// __STATIONS_REV__ is injected by vite.define in astro.config.mjs and changes
// on every build, so versioning the fetch URL (`stations.json?v=<stamp>`)
// makes each deploy a cache miss for returning visitors — a refreshed dataset
// is picked up on the next normal page load. The guarded read keeps modules
// importable outside Vite builds (vitest mirrors the define; anything else
// falls back to 'dev' rather than throwing a ReferenceError at fetch time).

declare const __STATIONS_REV__: string;

export const stationsRev: string =
  typeof __STATIONS_REV__ === 'string' ? __STATIONS_REV__ : 'dev';
