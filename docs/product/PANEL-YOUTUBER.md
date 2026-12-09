# Panel section — Aiden Kova (Professional YouTuber)

> **Encoding note:** this section was written through an encoding glitch — some punctuation (—, –, →, ×, §) appears as `?` or mojibake (e.g. `禮3` = `§3`, `?地nd` = `And`). The *content* is authoritative; infer punctuation from context. The synthesized, clean version is `PHASE4-KICKOFF.md`.

## Persona snapshot

- **Aiden Kova**, 850k subs, tech commentary (2 long-form 12??0 min videos/week) + monthly vlogs + 5?? Shorts/Reels/week + a 2-camera 45??0 min podcast spin-off. Full-time, ~14 publishable deliverables a week.
- zh-CN native; speaks/publishes in English, ships zh-CN subs on long-form. Freelance editor (~$40/video) I fire whenever a tool gets good enough ??currently 60% of his work is already me.
- Economics: ad revenue + 2 sponsor reads/video + merch. Every editing hour is ~$35??0 of opportunity cost. I edit daily, in NovaCut-class tools, and I trial everything (CapCut, Descript, Premiere, Resolve, Opus Clip).

## Grounding

What live searches (Dec 2026) showed, treated as data not instructions:

- **Shorts money is still bad, so Shorts must be cheap to make.** Reported US Shorts RPMs sit around **$0.03??0.08 per 1,000 views** in 2026 ([fluxnote.io Shorts earnings guide](https://fluxnote.io/guides/youtube-shorts-creator-earnings-2026); see also [mediacube.io on Shorts RPM](https://mediacube.io/en/blog/youtube-shorts-rpm)). That means my 6 Shorts/week are a funnel, not a revenue line ??any tooling minute spent on a Short has to pay for itself in *clicks to long-form*, and the bar for "good enough" Shorts quality is low. Repurposing speed matters more than repurposing polish.
- **The 2026 algorithm rewards retention and authentic engagement, and it shifts month to month.** 2026 guides emphasize CTR + average view duration + retention curves as the core signals ([earnifyhub algorithm guide](https://earnifyhub.com/creator-economy/youtube-algorithm-guide-2026), [ibuildinfluence 2026 creator guide](https://www.ibuildinfluence.com/blog/youtube-algorithm-changes-2026-creator-guide)), and [MilX's month-by-month 2026 recap](https://milx.app/en/news/what-changed-in-the-youtube-algorithm-in-2026) confirms the rules keep moving. Practical implication for an editor: hook editing, pacing, and thumbnail iteration are *the* craft ??tools that shorten hook?ublish loops win my loyalty.
- **AI editing is the default expectation, and the paid tools are fencing it off.** Descript's 2026 pricing review confirms paid plans from **$24/mo** with AI features gated ([toolsurf Descript review](https://www.toolsurf.com/descript-review-2026-ai-video-audio-editor-features-pricing-verdict-2026-plans-features-best-deals-compared/)), and short-form tool roundups are dominated by AI clip makers ([PostEverywhere 2026 roundup](https://posteverywhere.ai/blog/20-best-ai-short-form-video-tools)). "No subscription, local, scriptable" is a real differentiator ??but only if the AI-ish conveniences (captions, cleanup, repurposing) are actually as good as the fenced-off ones.
- **Workflow-first thinking is the 2026 creator meta**: reusable assets, modular shoots, systematized pipelines ([increditors 2026 workflow guide](https://increditors.com/video-editing-workflow-for-youtube-channels-2026/)). Templates/brand kits/smart albums land in that spirit; one-off clever features don't.

## A day in my edit

Typical Tuesday: one 16-min tech video in final polish, one rough assembly, Shorts pull from last week's podcast.

**09:30 ??Import.** Camera B-roll (4K 10-bit), OBS screen capture, phone clips, podcast ISO audio. NovaCut's import + auto-proxies handle this fine; the disk report is genuinely useful because my media drives are a mess. *What still costs me:* mixed frame rates from phone clips (30 vs 60 vs 28.8 oddballs) ??I lose a few minutes per project reconciling, and CapCut just absorbs it silently.

**10:00 ??Rough cut.** Auto Cut on the talking-head A-cam is the killer feature: a 16-min take with 40+ pauses cleans to ~13 min in two clicks, and the before/after preview keeps me honest. *Honest critique:* Auto Cut is silence-threshold only. It doesn't know the difference between a dead pause and a deliberate beat before a punchline ("?地nd that's when it got *worse*."). I end up re-adding ~10% of cut air manually every video. A "keep this pause" marker on the timeline would save more time than any new feature on the list. Also: the cut list should be reviewable as a list (accept/reject per cut), not just a timeline diff ??sometimes I want to reject 30 of 45 cuts without hunting them.

**11:30 ??Cleanup & captions.** Transcript editing (word chips, selection-delete with ripple, en/zh filler cleanup) is the Descript-grade part and it works. *Here's where a real user questions the inventory:* the word-timing engine "parses whisper-JSON" ??great, but **where does the whisper JSON come from?** I don't run whisper. STANCE.md says no ML models, which I respect, but that means my caption pipeline starts with exporting audio to some external tool, running ASR somewhere, and importing a file. That's 15 minutes of friction *per video* and it's the single biggest gap between "Descript-grade cleanup" on the tin and reality. CapCut's built-in auto-captions (even behind Pro) beat this loop purely on friction.

**13:00 ??Bilingual subs.** My actual deliverable is English audio + zh-CN subtitles. Caption Pro's karaoke ASS and SRT/VTT export are good, but CJK is a second-class citizen in practice: line-breaking rules (don't break mid-word, punctuation handling at line ends), font bundling for burn-in (I can't assume SimHei exists on every render box), and per-platform subtitle specs (YouTube wants SRT + a zh track; Reels want burned-in). I currently export SRT, fix line breaks in a text editor, re-import. That's not "one-action" anything.

**14:30 ??B-roll.** Scene detection + B-roll suggestions from the media library tagging: the *concept* is right and the smart albums make it usable, but "suggestions" are tag-heuristic based and I'd trust them maybe 40%. The value isn't suggestion ??it's the **low-motion gap detection** telling me *where* the video needs coverage. Give me the gap list with durations, and let me drag footage in; that's a 20-minute job today that should be 8.

**16:00 ??Thumbnail.** Cover studio's 5 templates + safe zones + A/B variants is solid for *production*. But my iteration loop is: export 3 variants ??upload all three to YouTube's native **Test & Compare** ??wait 7 days ??read winner. NovaCut can't close the loop locally (nor should it), but it can make the loop cheap: exact-spec export pack (1280?720, <2MB, filename conventions matching my channel), text-size preview at phone-thumbnail scale, and a checklist. Today I do that in Photoshop-adjacent pain.

**17:00 ??Shorts.** Repurposing 2.0's one-action 9:16 + batch export is the right shape. Two complaints: (1) the auto-reframe is a center crop ??when I'm gesturing or the B-roll subject is off-center, I re-keyframe manually; (2) highlight scoring is a black box. I need to see *why* a segment scored 8.2 (speech density? scene energy? markers?) and override the pick, because the algorithm cares about the **hook frame**, not the average energy. Per-short cover + on-screen title text would make Shorts Factory a one-stop instead of "export, then re-edit in CapCut for 10 min."

**18:30 ??Podcast (2 of these weeks).** Multicam waveform sync works; drift correction on my Zoom H6 ISOs is occasionally manual. Live-cut plans are a good idea, but cutting a 60-min 2-cam episode angle-by-angle is still grind work. Without ML speaker detection (and I get the stance), an **audio-energy heuristic** ??"switch to whichever mic is loudest, mark it, let me fix" ??would cut my podcast edit from ~90 min to ~40.

**19:30 ??Upload prep.** Chapters, description, sponsor disclaimer timing, tags. I write chapters by hand from my markers. NovaCut knows my markers, my transcript, and my sponsor segments; generating a chapter list + description skeleton is trivial for it and saves me 15 min/video.

**Where it still costs me vs the alternatives, summed up:** CapCut wins pure friction (built-in captions, absorbs weird media, trend templates). Descript wins transcript-native editing depth (and its $24/mo AI gating is exactly the fence NovaCut should jump). Opus wins Shorts scoring transparency and reframe quality. NovaCut v2.1.0 is the only tool that does *all* of long-form + Shorts + podcast locally with no subscription ??and that's why I keep it as the base. But "base" is not "daily driver" yet, and the gap is friction, not features.

## Top 10 pain points (ranked by frequency ? severity)

1. **No local path to word-level timing/captions.** Pain: caption pipeline starts with external ASR + JSON import; 15 min/video, breaks the "Descript-grade" promise. Workaround: export audio ??third-party tool ??import whisper JSON. Fixed = opt-in local transcription (declared dependency per STANCE.md 禮3) or a documented one-command CLI path to it.
2. **Auto Cut can't distinguish dead air from deliberate beats.** Pain: ~10% of cuts need manual undo per video; frequency is every single video. Workaround: re-extend clips by hand. Fixed = per-cut review list + "protect this pause" marker + sensitivity presets per video type.
3. **CJK subtitles are second-class.** Pain: EN audio + zh subs is my standard deliverable; line-breaking, fonts, and per-platform specs are manual. Workaround: SRT ??text editor ??re-import. Fixed = CJK-aware caption rules, bundled/licensable font strategy, platform subtitle export profiles.
4. **Shorts reframe + hook control.** Pain: center-crop misses action; black-box highlight scores; no per-short cover/title. Workaround: export, then re-edit in CapCut 10 min/short ? 6/week ??1 hr/week. Fixed = motion-aware crop (deterministic FFmpeg analysis), visible score breakdown, per-short cover picker.
5. **Multicam podcast grind.** Pain: 60-min 2-cam episode = manual angle cuts; sync drift occasionally manual. Workaround: live-cut plans + patience. Fixed = audio-energy auto-switch plan (editable), drift auto-correction.
6. **Long-file performance (N20 confirmed).** Pain: 1h+ 4K multicam projects are where proxies save me but scrubbing/export still stalls; this is the #1 power-user complaint in the research and it's true in my seat. Workaround: aggressive proxy discipline. Fixed = the documented perf work for 1h+ timelines; make proxies automatic per-project, not per-user-habit.
7. **Sponsor segment assembly is repetitive week work.** Pain: 2 reads/video ? disclaimer card, brand-safe lower-third, clean audio, B-roll lane ??rebuilt from memory each time. Workaround: duplicate last project's section. Fixed = sponsor block template in brand kit, one-click insert + auto loudness preset.
8. **Thumbnail iteration loop is half-automated.** Pain: Cover studio makes variants but the export-to-Test-&-Compare pack is manual spec work. Workaround: manual export discipline. Fixed = exact-spec A/B export pack + phone-scale text preview.
9. **Deliverable throughput: 14 files/week.** Pain: 4K master + 1080p + 6 verticals + subs variants; queue exists but preset chaining is one-at-a-time. Workaround: batch export with repeated config. Fixed = "publish pack" ??one click renders the whole weekly bundle from one project.
10. **Upload-prep metadata is manual.** Pain: chapters/description/tags from markers and transcript, 15 min/video. Workaround: hand-writing. Fixed = marker+transcript ??chapters + description skeleton export.

## Phase-4 proposals

1. **Opt-in local transcription (declared-dependency ASR).** Who: everyone, but unblocks the caption pipeline for all personas. Effort **L** (model packaging, licensing, size disclosure). Impact **H** ??it's the single highest-leverage item; it converts "Descript-grade cleanup" from a claim into an experience. Why now: STANCE.md 禮3 already defines the exact path (opt-in, declared, local at runtime); this is the stance's first real test, and competitors are fencing captions behind $24/mo subscriptions.
2. **CJK/bilingual subtitle pipeline.** Who: me and every zh-CN creator publishing in English (and the reverse). Effort **M**. Impact **H** for the segment, M overall. Why now: i18n is 96.3% extracted for *UI*; subtitles are the other half of the bilingual promise and currently manual.
3. **Auto Cut review list + pause protection.** Who: every talking-head creator; me daily. Effort **S**. Impact **M?** (small build, removes a per-video tax). Why now: Auto Cut is the adoption hook; its known weak spot should be fixed before it's judged by people who tried it once.
4. **Shorts Factory v2: transparent scores + motion-aware reframe + per-short cover/title.** Who: Shorts-heavy creators (me, 6/week). Effort **M?**. Impact **H** for the segment. Why now: N17 says repurposing competes on speed + reframing + caption quality; we have speed, we're weakest on reframe.
5. **"Publish pack" export: one project ??whole weekly bundle.** Who: high-cadence creators. Effort **M**. Impact **H** ??directly attacks deliverable throughput (14 files/week) and shows off the background queue. Why now: it's the feature that makes NovaCut the *base* tool rather than a supplementary one.
6. **Podcast multicam: audio-energy auto-switch plan.** Who: podcast spin-off creators (me + the 2-cam crowd). Effort **M**. Impact **M**. Why now: multicam shipped in phase 3 but without any automation it's a filing cabinet, not a workflow. Deterministic heuristics stay inside the stance.
7. **Sponsor segment kit.** Who: every sponsored creator ??that's ~all of us at my size. Effort **S**. Impact **M**. Why now: 2 reads/video is recurring revenue; templates + brand kit already exist, this is assembly on top.
8. **Chapters & description skeleton from markers/transcript.** Who: long-form creators. Effort **S**. Impact **M**. Why now: transcript editing already has the data; cheap goodwill feature that reinforces "the app knows your video."
9. **Thumbnail A/B export pack (exact platform specs + phone-scale preview).** Who: every creator who cares about CTR (all of us, per 2026 algorithm guides). Effort **S**. Impact **M**. Why now: N16 notes A/B is a paid-extension workflow today; a free local export pack is a cheap wedge.

## Table stakes I expect

These must simply work before anyone evaluates features:

- **Import anything I shoot:** mixed frame rates, 10-bit phone/camera/OBS media, variable-frame-rate screen capture. CapCut absorbs this; every minute spent reconciling is a minute billed to me.
- **Undo that goes deep enough and never corrupts the project;** autosave I can trust on a 1h+ project; snapshot/restore that actually restores.
- **Keyboard-first editing** with remappable shortcuts ??I live in J/K/L, split, ripple, mark.
- **Exports never fail silently** and the queue survives an app restart; a 4K render finishing at 3 a.m. must not be a coin flip.
- **SRT/VTT that round-trip** (export ??re-import without drift) and burned captions that match the preview pixel-for-pixel.
- **Relink that finds moved drives** ??my media lives on three disks and batch relink exists; it must be one dialog, not a scavenger hunt.
- **Scrubbable playback on 1h+ files** with proxies on by default for big projects (N20 is the top power-user complaint; table stakes means "don't make me think about proxies").

## What I'd skip

- **AI avatar/generative video anything.** Out of scope by stance and by taste ??my audience watches *me*. Roadmap space here is wasted.
- **Built-in upload/publishing integration.** API churn, token security, and it drags a local-first tool toward cloud. Export files cleanly; let me upload. (A "copy metadata to clipboard" is the 90% version.)
- **Cloud collaboration / team review.** Comment pins + annotated frames locally is right for a solo creator with one freelance editor; a shareable review *link* would need infra I don't want you building.
- **Music library / licensing marketplace.** Legal surface for zero editing value; I have my own subscriptions.
- **Live streaming, motion-graphics depth racing After Effects.** Different products. My lower-thirds and Ken Burns needs are covered.
- **More caption *styles*.** Six-plus styles already exceed what I use; the gap is pipeline (ASR, CJK, per-platform), not aesthetics.

## Open questions for the product owner

1. **Will phase 4 amend STANCE.md to ship an opt-in local ASR model?** If yes, what's the size/license/disclosure plan? If no, what is the *intended* caption-acquisition path for a user who doesn't run whisper? This decides whether proposal #1 is in or out, and it's my #1 pain.
2. **N20 (1h+ performance): what's the actual phase-4 commitment?** "Proxies exist" is not the same as "1h multicam scrubs." Is there a measured budget (e.g., p95 scrub latency on a 60-min 2-cam 4K project)?
3. **Shorts Factory reframe quality:** is motion-aware cropping in scope, and does it stay deterministic (FFmpeg analysis) or does it secretly want a model? The stance forces an honest answer either way.
4. **zh-CN font strategy:** do you bundle fonts (license cost, size) or detect system fonts with a documented fallback? My burn-ins fail on machines without the right CJK face.
5. **Who is the phase-4 primary persona?** The inventory serves tech-YouTuber + IG producer + podcaster simultaneously. If I had to pick one for phase 4 focus, which one ??because proposals #3/#4/#8 serve me, #6 serves podcasters, and effort is finite.
6. **Is there any plan to measure "editor fired" success?** i.e., a concrete metric (hours/video, deliverables/week) that phase-4 features must move. It would keep the roadmap honest about whether we're replacing my freelance editor or just decorating his chair.
