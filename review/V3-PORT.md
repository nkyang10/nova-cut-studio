# v1.1 audit → v3.0.0 port

The audit branch (`dsh-2ce81f21-ee23`, commit `354c738`) was based on `4c63e51` (v1.1.0).
Local `main` had advanced 314 commits to `7d80ca9` (v3.0.0); a direct merge conflicted in 11 files and
would have reverted v3 work. The still-valid findings were therefore ported onto `main` and committed as
`561070c` instead of merging the old tree.

## Findings

| Finding | v3 status | Port |
|---|---|---|
| D0 title/caption export geometry | reproduced on v3 (`CENTER TITLE` vanished at 640×360) | fixed |
| D3 CLI montage music duplication | reproduced in v3 | fixed |
| D5 snap-guide colour | v3 still drew pink while the README promised cyan | fixed |
| D12 monitor vs master volume | v3 still said “Master volume” | fixed |
| D11 loudness wording | README promised an exact −14 LUFS | wording aligned |
| D1 headless caption styling | v3 supports it through the `recipe` surface | README clarified |
| D2 media relink | v3 already ships the disk-report/batch relink | no port |
| D4 strict CLI flags | v3 is strict only on selected commands | docs corrected |
| D6/D7/D8/D9/D10 doc drift | v3 already had most fixes; corners/mix/`frame` options still stale | docs corrected |

## Implementation

- **D0 — export text scaling.** `exportTextMetrics()` + `scaleTextForExport()` scale a per-job project
  **clone's** title x/y/size, caption size/bottom and brand margin into the target frame. The live project is
  untouched, and `buildExportArgs()` keeps its byte-identical direct contract for native-size renders.
  `collectTexts()` wraps against the export width; legacy pop/slide, kinetic offsets and subtitle animations
  receive the same `pixelScale`.
- **D3 — montage bed reuse.** `cmdMontage` reuses an existing clip of the same music at `start < 0.05` and
  reports `music.reused`; no duplicate bed or full-length crossfade.
- **D5 — cyan guides.** Timeline snap guides are `#2FC7D9` at 0.85 alpha.
- **D12 — monitor volume.** Transport slider label/aria is “Monitor volume (preview only)” in all five
  catalogs; README troubleshooting explains export levels come from clip volume + the project mix.

## Verification

- `npm test` — **2964/2964 pass** (full v3 suite).
- `npm run check` — all files parse.
- CLI renders at 640×360 and 1080×1920 / 1080×1080 batch targets show the title centred and captions scaled
  (evidence: `review/artifacts/v3-port/`).
- CLI montage reuse covered by a new contract test; kinetic `pixelScale` and exporter geometry have their own
  regression tests; the i18n catalog re-baseline is documented in `tests/i18n.test.mjs`.
