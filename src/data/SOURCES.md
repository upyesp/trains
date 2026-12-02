# Station data — source & licence

The station list used by this site (CRS codes, names, coordinates) is derived from:

- **[davwheat/uk-railway-stations](https://github.com/davwheat/uk-railway-stations)** —
  which itself derives from **[Trainline EU's stations dataset](https://github.com/trainline-eu/stations)**
  and their sources. It enumerates the stations queryable through the National
  Rail Darwin API (the GB mainline network), matching this site's `gb-nr` scope.

## Licence: ODbL 1.0

Both the source dataset (`stations-source.json`) and our derived list
(`stations.json`) are licensed under the **[Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/)**.

Per ODbL you may freely use and adapt this data provided you:

- attribute the sources above (**davwheat**, **Trainline EU**, and their sources), and
- share any adapted database under the same ODbL licence.

Station names and CRS codes are factual data.

## Files

- `src/data/stations-source.json` — verbatim upstream file (ODbL), committed for
  reproducibility and attribution.
- `src/data/stations.json` — derived list imported at build time for SSG paths.
- `public/stations.json` — identical copy, fetched by the station combobox at runtime.

## Snapshot provenance

- 2026-12-02 — refreshed from upstream v1.13.0 (`main` @ `c7e9e736`, 2026-11-09):
  2,610 stations. Gained Balgray (BGY), Okehampton Interchange (OKI),
  Bristol Brabazon (BBZ); lost Norton Bridge (NTB); ~700 station coordinates
  corrected (upstream's 2026-09-12 offset fix). All three new CRS codes
  verified live on RTT before shipping.
- 2026-09-07 — initial import (upstream ~v1.10.x, 2,608 stations).

Refresh policy (ADR-0010): before EVERY site change, fetch upstream `main` and
compare against the committed source; if it moved, refresh in the same push
(verify new CRS codes against the production Worker `/board/<CRS>` first), and
append a provenance line below. Unchanged → note the check, ship nothing.

## Regenerating

After updating `stations-source.json`, regenerate the derived files:

```sh
node scripts/gen-stations.mjs
```

This rewrites `src/data/stations.json` and `public/stations.json` identically.
