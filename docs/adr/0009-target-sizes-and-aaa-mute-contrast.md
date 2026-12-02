# Target sizes (WCAG 2.5.8) and AAA mute contrast

Date: 2026-12-02

## Context

A production accessibility audit (axe-core across 18 page/theme/viewport runs,
Lighthouse, computed contrast matrix, rendered-DOM probes) found the site clean
at WCAG 2.2 AA — zero axe violations, Lighthouse 100/100, every contrast pair
at least AA — except one class of failure that **no automated engine tests**:

- SC 2.5.8 Target Size (Minimum): the service/platform `.back-link` measured
  207×19 px and the calling-points `.stop-link` targets 62–146×20 px, all below
  the 24×24 CSS px minimum for standalone (non-inline) targets.
- Five contrast pairs sat at 5.1–6.8:1: AA-passing (≥4.5:1) but below the 7:1
  AAA bar — all of them the *muted* text tier on its worst-case surface
  (`ash` on `--surface-2`, `slate-mute` on `--paper-2`/white, light
  `--board-mute` on chip `#f1f3f6`).

## Decision

1. **Every interactive target gets a ≥24px hit height.** `.back-link` and
   `.stop-link` gain `display:inline-block` with vertical padding and matching
   negative margins, growing the target without shifting the visual layout.
   New interactive elements must respect the 24×24 minimum (or qualify for a
   documented SC exception).
2. **The muted text tiers are lifted to AAA on their worst-case surface:**
   - `--ash` (dark secondary text): `#94a3b8` → `#b0bac5` (7.29:1 on
     `--surface-2`, the lightest dark surface it appears on; chalk stays at
     12.13:1 there, preserving the primary/secondary hierarchy)
   - `--slate-mute` (light chrome secondary text): `#5a6573` → `#464f5a`
     (7.16:1 on `--paper-2`, 8.31:1 on white)
   - light `--board-mute`: `#4b5563` → `#48525c` (7.16:1 on chip `#f1f3f6`,
     7.96:1 on white)
3. **`scripts/axe-audit.mjs` grows a target-size pass**: after each axe run it
   measures every interactive target's rendered box and reports anything under
   24×24 CSS px, grouped across pages. Elements inside `[aria-hidden="true"]`
   subtrees (the contact form's honeypot) are not operable UI and are skipped;
   links inline in running text are SC-exempt — they are listed for review but
   do not fail the gate. Any other undersized target fails it: the script
   exits non-zero on any axe violation or non-exempt undersized target so the
   audit can gate releases. `scripts/contrast-audit.mjs` keeps its local hex
   copies in sync with the token changes.

## Consequences

- Dark-theme secondary text reads slightly brighter, light-theme secondary text
  slightly darker; both remain clearly subordinate to their primary tiers.
- The whole contrast matrix (both themes, board + concourse) is now AAA — the
  site has no AA-only text.
- Target-size regressions are now caught by the repo's own audit instead of
  only by manual probes, closing the blind spot axe and Lighthouse share.
- The audit script's exit code becomes meaningful: `npm run audit:a11y` can be
  used as a release gate.
