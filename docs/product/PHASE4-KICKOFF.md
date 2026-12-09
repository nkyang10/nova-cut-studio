# Phase 4 Kickoff — Expert Panel Synthesis

**Date:** 2026-12-09 · **Moderator:** product owner (lead) · **Panel:** simulated expert personas grounded in live research — "Aiden Kova" (professional YouTuber, 850k subs, [PANEL-YOUTUBER.md](PANEL-YOUTUBER.md)) and "Dr. Mei-Lin Chen" (media industry expert, [PANEL-MEDIA.md](PANEL-MEDIA.md)). Baseline: NovaCut Studio v2.1.0 (tag `v2.1.0`, 908 tests).
**Transparency:** these are AI-role-played personas, not hired consultants — but their claims are anchored to cited 2026 sources (see each panel file). If you want *real* expert input, see §7.

---

## 1. Executive summary

Both panels converge on one diagnosis: **NovaCut's gap is friction, not features.** The v2.1.0 inventory already covers the table stakes (captions, auto cut, multicam, proxies, 9:16 repurposing, transcript editing) — Aiden keeps it as his *base* tool but not yet his *daily driver*, and the blockers are workflow seams (external ASR for captions, CJK subtitle handling, Auto Cut's blunt pauses, center-crop reframe). Mei-Lin adds the strategic layer: the defensible quadrant is **one-time/local + agent-scriptable + APAC-localized** (nobody occupies all three), the real buyers are agencies/compliance-bound/EU/privacy-burned professionals, and two risks must be addressed before aggressive feature work: **AI-disclosure exposure** (EU AI Act Art. 50 in force since Aug 2026) and the **single-maintainer bus factor** (flagged fatal if unaddressed).

**Recommended phase-4 shape:** "Friction kill + sovereignty proof" — a quick-win workflow slate, the CJK/bilingual pipeline, the disclosure/compliance layer, the sovereignty-proof package, and published benchmarks; the local-ASR decision gated on your stance call (§5 D1). GTM sequenced per the media panel (sovereignty → benchmarks → SEA → MCP drumbeat), not all at once.

## 2. Convergent signals (both panels agree)

| Signal | YouTuber evidence | Media evidence |
|---|---|---|
| Friction beats features; don't fight CapCut on feature parity | "The gap is friction, not features" — CapCut wins pure friction, Descript wins transcript depth, Opus wins reframe; we win *all-in-one local* | "Do not fight on features or price. Fight on sovereignty proof… CapCut's own privacy controversy is your marketing calendar" |
| zh-CN/APAC is real but Jianying owns the feature turf | EN audio + zh-CN subs is his standard deliverable; CJK subs currently manual | "You cannot win [zh-CN] on features… win on privacy, one-time pricing in SEA, and genuine zh-CN UX depth" |
| MCP/agent channel = moat, not headline | (not a purchase driver in his seat) | "Niche, not a mass buying criterion… keep MCP as a moat and developer-channel play, not the headline" |
| Subscription fatigue is a buying criterion | Descript's $24/mo AI gating "is exactly the fence NovaCut should jump"; Shorts RPM $0.03–0.08 → repurposing must be cheap | 2026 pricing comparisons frame subscription-vs-one-time as three philosophies; "<$30/mo stack" guides are a genre |
| Evidence converts skeptics | — | "Reproducible benchmarks, side-by-side videos, a named agency pilot, published security posture" |

## 3. Divergent signals (tension to manage)

- **Cover studio value:** Mei-Lin calls cover A/B "noise for buyers"; Aiden values it for *production* but wants the iteration loop cheap (exact-spec export pack + phone-scale preview). → Keep cover investment, reframe as an A/B *iteration kit*, not a TubeBuddy competitor.
- **SFX/TTS kit:** Mei-Lin: no buyer will cite it. Aiden: doesn't mention it. → Freeze (no phase-4 spend), keep maintained.
- **AI-audio (voice isolation):** Mei-Lin: competitors will ship it, stance must answer *how* optional-local models are announced. Aiden: "without ML speaker detection (and I get the stance)" — he accepts the stance but wants deterministic heuristics (audio-energy multicam switching). → Deterministic heuristics are in-stance; model packs are a gated decision (§5 D1 extends to audio).

## 4. Phase-4 priority slate (merged, RICE-style)

Effort: S ≤ ~1 sprint-equivalent, M ~1–2, L > 2 (agent-sprint units). Impact: H/M/L on the segment it serves. "Phase" = recommended sequencing within phase 4.

### 4a. Quick wins (S effort, ship early in phase 4)
| # | Item | Source | Effort | Impact | Notes |
|---|---|---|---|---|---|
| Q1 | **Auto Cut review list + pause protection** (accept/reject per cut, "protect this pause" marker, sensitivity presets) | Aiden #2/#3 | S | M–H | Removes a per-video tax on the adoption hook; ~10% of auto-cuts currently need manual undo *every video* |
| Q2 | **Sponsor segment kit** (brand-kit block: disclaimer card + lower-third + loudness preset, one-click insert) | Aiden #7 | S | M | Recurring revenue for ~all sponsored creators; assembly on existing brand kit |
| Q3 | **Chapters & description skeleton** from markers + transcript | Aiden #8/#10 | S | M | "The app knows your video" goodwill; data already exists |
| Q4 | **Thumbnail A/B iteration pack** (exact platform specs 1280×720 <2MB, filename conventions, phone-scale text preview) | Aiden #8 pain / N16 | S | M | Closes the Test-&-Compare loop cheaply; reframes cover studio per §3 |
| Q5 | **Public benchmark suite** (reproducible startup/1160-clip/1h+ numbers, re-run every release) | Mei-Lin #6 | S | M | Evidence is the currency; also serves N20 credibility |

### 4b. Core builds (M effort)
| # | Item | Source | Effort | Impact | Notes |
|---|---|---|---|---|---|
| C1 | **CJK/bilingual subtitle pipeline** (CJK-aware line-breaking, font strategy per D6, platform export profiles: YouTube SRT+track / Reels burned-in) | Aiden #3 / Mei-Lin APAC depth | M | H (segment) | The other half of the bilingual promise; UI i18n is 96.3%, subtitles are manual |
| C2 | **Publish pack export** (one project → whole weekly bundle: 4K master + 1080p + verticals + subs variants, queue-chained) | Aiden #9/#5 | M | H | Attacks 14-deliverables/week throughput; showcases the background queue |
| C3 | **Shorts Factory v2** (transparent score breakdown, motion-aware deterministic reframe per D-scope, per-short cover/title) | Aiden #4 / N17 | M–L | H (segment) | We have speed, weakest on reframe; keep deterministic (FFmpeg analysis) per stance |
| C4 | **Disclosure & compliance layer** (export-time synthetic-media metadata stamp + per-platform checklist: YouTube/Meta/TikTok/EU AI Act) | Mei-Lin #1 (risk R1) | M | H | Mitigates the highest-ranked risk; nobody in the competitor stable offers it cleanly; opens EU |
| C5 | **Podcast multicam: audio-energy auto-switch plan** (editable, deterministic) | Aiden #6 | M | M | 90-min podcast edit → ~40; in-stance heuristic, no models |
| C6 | **Sovereignty proof package** (published data-flow doc, offline-run verification, signed-build checksums, optional NDA mode) | Mei-Lin #2 (risk R3) | S–M | H (agency/EU) | Converts the buyers who actually pay one-time prices; cheap relative to impact |

### 4c. Gated / decision-dependent
| # | Item | Source | Gate |
|---|---|---|---|
| G1 | **Opt-in local transcription (declared-dependency ASR)** | Aiden #1 (top pain) — L/H, "single highest-leverage item" | **D1**: does phase 4 amend STANCE.md? STANCE.md §3's three-part gate (opt-in / declared / local-at-runtime) is the exact path; needs model licensing + size disclosure plan |
| G2 | **Agency pilot program** (3–5 named studios, NDA workflows, review handoff packs, batch delivery presets) | Mei-Lin #4 | **D2/D7**: pricing number + agency-edition timing; also addresses R4 (revenue + relationships) |
| G3 | **SEA beachhead GTM** (PPP-style one-time regional pricing, zh-CN+EN collabs) | Mei-Lin #3 | **D2**: pricing posture; business decision, low build effort |
| G4 | **MCP developer channel** (quickstart, "agent edits a 1h vlog in 10 min" benchmark repo, roundup presence) | Mei-Lin #5 | Low effort; steady drumbeat, not a headline — schedule alongside 4b |

### 4d. Table stakes (must simply work — audit items, not features)
From Aiden's list, each needs a verification pass (some likely already met — measure first): import robustness (mixed frame rates, 10-bit, VFR screen capture); deep undo + trustworthy autosave on 1h+ projects; keyboard-first with remappable shortcuts; queue survives restart, exports never fail silently; SRT/VTT round-trip without drift + burned-vs-preview pixel match; relink as one dialog (batch relink shipped in S26-C — verify UX); **proxies automatic per-project for big files** (N20: "don't make me think about proxies").

### 4e. Explicitly skipped (both panels)
AI avatars/generative video; built-in upload/publishing integration (API churn + cloud drift — "copy metadata to clipboard" is the 90% version); cloud collaboration/review links; music library/marketplace; live streaming; After-Effects-level motion graphics; more caption *styles* (pipeline gap, not aesthetics); any CapCut feature-parity war.

## 5. Decision points for the business owner (you)

Deduplicated from both panels — each blocks or shapes a slate item:

| # | Question | Blocks | Panel |
|---|---|---|---|
| **D1** | **Amend STANCE.md for opt-in local ASR?** If yes: model license/size/disclosure plan? If no: what is the intended caption path for users who don't run whisper? | G1 (top pain), shapes C1's ASR-adjacent decisions | Aiden Q1 |
| **D2** | **Price?** One-time number + is there a paid tier (agency seats/support) creating maintenance revenue? R4 says the price must fund the bus-factor risk. | G2, G3, launch date | Mei-Lin Q1 |
| **D3** | **Disclosure standard bet:** platform-native metadata vs sidecar files vs C2PA content credentials? | C4 design | Mei-Lin Q3 |
| **D4** | **Phase-4 primary persona:** tech-YouTuber (Q1–Q4, C2, C3), podcaster (C5), or agency/EU buyer (C4, C6, G2)? Effort is finite. | Slate ordering | Aiden Q5 |
| **D5** | **N20 performance budget commitment:** measured target (e.g. p95 scrub latency on a 60-min 2-cam 4K project) + automatic proxies? | Table-stakes audit, C-adjacent perf work | Aiden Q2 |
| **D6** | **zh-CN font strategy:** bundle fonts (license cost, size) vs system-font detection with documented fallback? | C1 | Aiden Q4 |
| **D7** | **Agency/team edition timing:** phase 4 or 5? Multi-seat licensing affects architecture now. | G2 | Mei-Lin Q4 |
| **D8** | **EU GTM sequencing:** target EU creators/agencies in the first wave (Art. 50 is a compliance-buying moment) or post-launch? | GTM plan | Mei-Lin Q5 |
| **D9** | **Second pair of hands / maintenance runway:** if nobody yet, R4 should gate the launch date, not just the roadmap. Reproducible builds + contributor docs + security SLA are the cheap halves. | Launch readiness | Mei-Lin Q6 |
| **D10** | **Success metric:** a concrete "editor fired" measure (hours/video, deliverables/week) phase-4 features must move — keeps the roadmap honest. | Measurement discipline | Aiden Q6 |

## 6. Risk register (carried from media panel, mapped to phase 4)

| Risk | L×I | Phase-4 mitigation |
|---|---|---|
| R1 AI-disclosure exposure (Art. 50, €15M fines; platform synthetic labels) | High×Med | **C4** disclosure layer + docs mapped per platform |
| R2 CapCut/ByteDance squeeze (Pro $7.99 + EditPilot; Jianying owns zh-CN) | High×High-if-feature-war | Refuse the war: **C6** sovereignty proof, **G2** agency/NDA workflows, **G3** APAC pricing; content ready for the next CapCut controversy cycle |
| R3 Privacy stance as asset vs liability | Med×Med | **C6** published data-flow doc; market privacy as *professional liability protection*, not ideology |
| R4 Single-maintainer bus factor | Med×**Critical** | **D9** gates launch: funded runway via pricing (D2), reproducible builds, contributor docs, security SLA; agency pilots (G2) create relationships |
| R5 FFmpeg/license & supply-chain (GPL codecs, HEVC patents, Electron CVEs) | Med×High | LGPL-safe bundling policy declared + enforced, SBOM per release, CI dependency audit, emergency-patch process (pairs with Q5 benchmark transparency) |

## 7. If you want REAL expert input (optional)

The panel above is simulated. To convert it into evidence:
1. **Creator survey** to your subscriber base / Discord (questions = Aiden's top-10, ranked 1–5; n≥50 makes the ranking meaningful).
2. **3–5 agency/studio interviews** (NDA-friendly; questions = Mei-Lin's buyer segments: data-residency constraints, review-handoff pain, one-time-price willingness).
3. **Reviewer kit**: give 2–3 mid-tier NLE comparison channels the test harness (Q5 benchmarks) — third-party verification converts skeptics faster than any ad (Mei-Lin GTM).
4. **Beta cohort** of zh-CN creators for C1 (the bilingual pipeline needs native reviewers, not just translations).

## 8. Recommended phase-4 sequencing (pending your D1–D10 answers)

1. **Wave 1 — quick wins + audit:** Q1–Q5 + table-stakes verification pass (D5/D6 answers needed first for Q-adjacent items).
2. **Wave 2 — core:** C1 (CJK pipeline) + C2 (publish pack) + C4 (disclosure layer, D3 answer needed) — the three H-impact builds.
3. **Wave 3 — segment depth:** C3 (Shorts v2) + C5 (podcast auto-switch) + C6 (sovereignty proof) per D4 persona focus.
4. **Gated:** G1 ships only if D1 says yes to STANCE.md amendment (with licensing/size plan); G2/G3 need D2/D7; G4 runs as a steady drumbeat.
5. **Gate discipline unchanged:** per-sprint hermetic tests + lead re-verification; release gate = full npm test + export-smoke + perf-probe + live CDP smoke + tag. Target **v2.2.0** after wave 3 (or v2.1.x releases per wave if you prefer incremental tags).

---
*Panel artifacts: [PANEL-BRIEF.md](PANEL-BRIEF.md) · [PANEL-YOUTUBER.md](PANEL-YOUTUBER.md) (encoding note inside) · [PANEL-MEDIA.md](PANEL-MEDIA.md). Citations live in the panel files.*