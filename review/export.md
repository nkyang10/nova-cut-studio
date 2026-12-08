# NovaCut Studio — export engine review (`renderer/js/exporter.js` + export IPC in `main.js`)
Reviewer: export-reviewer · 2026-12-08 · task-4 · Windows, node v24.22.3, ffmpeg/ffprobe 6.1.1 (ffmpeg-static).
Scope: `buildExportArgs`/`runExport` and `export:start`/`export:cancel`. No project source modified.
Artifacts: `review/artifacts/export/` — `proj/*.ncproj` (generated JSON), `out/` renders, `logs/` ffmpeg stderr,
`frames/` PNG evidence; harness `gen.mjs dump.mjs runff.mjs analyze.mjs patchtest.mjs chartest*.mjs glyphtest.mjs progresssim.mjs`.
Method: same builder the GUI/CLI use (`node cli/cli.mjs export|frame`, plus `buildExportArgs`+ffmpeg for full stderr),
measured with ffprobe, raw-RGB24 frame sampling (mean/quadrant/pixel), `volumedetect`/`astats`, MD5. All renders ≤3 s at
640×360 (one 2 s 4K), `--quality low` unless stated. Fixtures are 3 s unless noted.

## Findings
| id | sev | finding | file:line | verified |
|----|-----|---------|-----------|----------|
| F1 | HIGH | Transition type is always `fade`: `prevClipFor()` gets a string so `label.label` is `undefined` → always `null` | exporter.js:161, 304–307 | execution |
| F2 | HIGH | `clip.muted` never read → muted clip audio exported at full level | exporter.js:99–119 | execution |
| F3 | HIGH | `track.muted` never read → muted audio/video track audio still exported | exporter.js:44 | execution |
| F4 | HIGH | `track.visible` never read → hidden video track still composited | exporter.js:44 | execution |
| F5 | HIGH | `transform.x`/`transform.y` never used → position silently ignored | exporter.js:72–80 | execution |
| F6 | HIGH | `'` in a title **or** subtitle breaks the filter graph → exit 3 | util.js:38, exporter.js:11/90/251 | execution |
| F7 | HIGH | 100 clips → `spawn ENAMETOOLONG`; `main.js:300` unguarded → IPC rejects, `exporting` stuck | main.js:300 | execution (CLI) / static (GUI) |
| F8 | MED | webm ignores quality (hardcoded `-crf 32`) | exporter.js:282 | execution |
| F9 | MED | mp3/wav ignore quality (fixed 320k / pcm_s16le) | exporter.js:283–286 | execution |
| F10 | MED | `clip.transition.duration` never read; length = geometric overlap | exporter.js:159–172, 210–220 | execution |
| F11 | MED | Transition longer than shorter clip: no error, black tail, A/V length mismatch | exporter.js:164, 212 | execution |
| F12 | MED | Video fadeIn/Out fades RGB to opaque black instead of alpha (hides lower tracks) | exporter.js:85–86 | execution |
| F13 | MED | `amix normalize=0`, no limiter → clipping when tracks sum > 0 dBFS | exporter.js:272 | execution |
| F14 | MED | Progress parser: `out_time_ms=N/A` → `NaN%`; negative → `-50%` | main.js:304–318 | execution (replayed) |
| F15 | MED | Chained `atempo` truncates audio at 0.1× (1.829 s vs 2.000 s) | exporter.js:19–27, 102 | execution |
| F16 | MED | Title newlines collapsed to spaces (`\n`→`' '`); preview renders multiline | util.js:43 | execution |
| F17 | MED | CJK/emoji titles render as `.notdef` tofu (arial.ttf pinned, no fallback) | exporter.js:6, 90 | execution |
| F18 | MED | `st.size \|\| 48` / `st.bottom \|\| 60` treat a legitimate `0` as unset | exporter.js:251–252 | static |
| F19 | LOW | `state.masterVolume` preview-only, absent from export | exporter.js (absent), preview.js:234 | execution (grep) |
| F20 | LOW | Threshold mismatch: exporter 0.08 s vs `store.MIN_TRANSITION` 0.1 s | exporter.js:159 vs store.js:4 | execution |
| F21 | LOW | Exactly 0.08 s overlap → `concat` (`1.0−0.92 = 0.0799…`) | exporter.js:159 | execution |
| F22 | LOW | `%` emits `Stray %` per frame; a lone `\` is silently dropped | util.js:37–38 | execution |
| F23 | LOW | Clip with `mediaId` absent from `project.media` silently dropped, exit 0 | exporter.js:51–52 | execution |
| F24 | LOW | Odd width/height silently rounded down (641×361 → 640×360) | exporter.js:129, 241 | execution |
| F25 | LOW | `--fps 0`/negative, `--width 0`/negative → opaque lavfi input error, no validation | exporter.js:129 | execution |
| F26 | LOW | Output extension never validated: mp4 settings into `.avi` succeed as AVI (dur drift 1.088 s) | exporter.js:278–299 | execution |
| F27 | LOW | Raw ffmpeg status (`4294967294`) surfaced; GUI only says "see console" | main.js:330, exporter.js:356 | execution |
| F28 | LOW | Double-export race breaks cancel and misreports the killed job | main.js:298, 324–333 | static |
| F29 | LOW | `total=0` unguarded in progress math (Infinity → 100%) | main.js:311–313 | static |
| F30 | LOW | `concat` ignores `clip.start` for offsets <20 ms / overlaps <0.08 s | exporter.js:152–172 | execution |

Verified-correct, no action: audio-only truly skips video encode; image clips; opacity; scale+rotation; gaps
(`tpad`/`apad`); `adelay`; 4K; vertical letterbox math; overwrite; empty-timeline error (exit 2); overlay order.

## A. Formats (fixture `fmt`: 1 clip, 3 s, 640×360)
| variant | container | video | audio | bytes |
|---|---|---|---|---|
| mp4 low / med / high | mp4 | h264 640×360 yuv420p | aac | 169 229 / 269 488 / 372 910 |
| mov low / high | mov | h264 | aac | 169 280 / 372 961 |
| webm low / high | webm | vp9 | opus | **258 541 / 258 541 (same size, preset has no effect)** |
| mp3 low / high | mp3 | — | libmp3lame | **122 068 / 122 068 (MD5 identical)** |
| wav low | wav | — | pcm_s16le | 576 078 |
Quality is honored for mp4 **and** mov (crf 18/21/26, exporter.js:279/288): size 1× / 1.59× / 2.20×.
**Hypothesis confirmed:** webm ignores quality — exporter.js:282 hardcodes `-crf 32 -b:v 0`; graph for `--quality high`:
`-c:v libvpx-vp9 -crf 32 -b:v 0 -c:a libopus -b:a 192k`. mp3/wav likewise (fixed 320 kbps / pcm).
Audio-only really skips video encode ✓: mp3 graph has no `[0:v]` chain, no lavfi `color` input, `-map [aout] -vn`,
and no video stream in the output; `au_videoonly.mp3` (video-only project → mp3) is 2.04 s of silence (−91 dB).
mp4 from an audio-only project works (black h264 + audio, `au_only_audio.mp4`, 2 s).

## B. Semantics vs README
`sem_base` (clip1 2 s) = `volumedetect mean −24.1 dB / max −20.6 dB`. `clip.muted=true`: **−24.1/−20.6 (identical, F2)**;
`track.muted=true` on the video track: **identical (F3)**; `track.muted=true` on an audio track (`au_atrackmuted`,
−6.2/−2.9) equals the unmuted reference `au_clip1` → **F3 confirmed for audio tracks too**. Grep of exporter.js:
`muted` 0 hits, `visible` 0 hits, `transform.x`/`.y` 0 hits, `masterVolume` 0 hits.
`track.visible=false` on the top track (`sem_hidden_off` vs `sem_hidden`): both frames mean `[189.8,0,0]`, mad **0** → **F4**.
`transform.x=220,y=120` vs `0,0`: frames identical, mad **0** → **F5**. `state.masterVolume` referenced only by
`app.js:409` (UI) and `preview.js:234` (playback) → **preview-only (F19)**.

## C. Transitions (red 0–3 s + green 2–5 s, overlap 1 s; frames at 2.25/2.50/2.75 s)
**All 16 `TRANSITION_LIST` types produce the same file** — MD5 `73916094E855A620E1AF55696C56A7A9` for fade, fadeblack,
wipeleft/right/up/down, slideleft/right, smoothleft/right, circleopen, radial, pixelize, dissolve, distance, zoomin.
Graph dump for `tr_wipeleft`: `[vc0][vc2]xfade=transition=fade:duration=1.000:offset=2.000[txftt_cs]`.
Root cause (F1): exporter.js:161 passes the label **string** to `prevClipFor`, which compares `l.label === label.label`
(304–307) → `undefined` → `-1` → `null` → `type='fade'` (162). Preview *does* honour the type (preview.js:91–99,194–208).
Proof the pipeline is capable: substituting only the type string in the identical graph (`patchtest.mjs`) gives 16 distinct
files, all exit 0, min pairwise 4×3-grid distance 0.8 (fade↔dissolve), no identical pair. Incoming-clip coverage at p=0.5:

| type | green frac (L/R/T/B/C) | semantics |
|---|---|---|
| fade | means 138.8→94.6→44.3 (r) | uniform crossfade |
| fadeblack | 0,0,0 at p=.5 | dips to black |
| wipeleft / wiperight | R **0.744** / L **0.75** | incoming from right / left — matches preview.js:202–203 |
| wipeup / wipedown | B **0.742** / T **0.75** | incoming from bottom / top — matches preview.js:204–205 |
| slideleft / slideright | R 0.75 / L 0.75 | mirrors wipe*; preview only approximates |
| smoothleft/right | soft edge (R 0.36) | preview has no smooth* branch → alpha fallback |
| circleopen (centre 1.0, quads 0.17), radial, pixelize, dissolve, distance, zoomin | all distinct | — |

Failure modes: **overlap 0.08 s** (`tr_thr_008`) → no `xfade`, `concat` used (F21, float `1.0−0.92=0.0799…`);
0.099 s and 0.100 s both emit `xfade … duration=0.099/0.100` (F20 — UI calls <0.1 s "no transition").
**Overlap > shorter clip** (`tr_fail_overlap`: A 0–1 s, B start 0.1 s dur 0.2 s) → xfade `duration=0.900 offset=0.100`
on a 0.2 s input: ffmpeg exits **0**, CLI reports `ok:true`, but the tail is black (mean `[0,0,0]` at 0.5 s and 0.9 s) and
audio is 0.800 s vs 1.000 s video → **silent corruption, no exit 3 (F11)**. The construction always makes
`offset+duration == accumulated end`, so xfade's "first input too short" error is unreachable; only the second-input case
exists and ffmpeg tolerates it. **3 clips chained** (`tr_chain3`, 5 s): two 0.5 s xfades, frames 1.75 s `[88.5,50.3,0]`,
2.0 s green, 3.25 s `[0.1,44.3,100.6]`, 3.75 s blue → correct. **Transition on a 0.1 s clip** (`tr_short`): overlap 0.05 s →
`concat`; declared total 0.15 s but file is 0.234 s and clip B starts 50 ms late (F30).

## D. Speed (`clip1`, 2 s timeline, video+audio)
| fixture | speed | `-t` src | atempo | setpts | out dur | audio dur |
|---|---|---|---|---|---|---|
| sp_01 | 0.1 | 0.200 | 0.5,0.5,0.5,0.8 | /0.1 | 2.000 | **1.818** |
| sp_05 | 0.5 | 1.000 | 0.5 | /0.5 | 2.000 | 1.972 |
| sp_2 | 2 | 4.000 | 2 | /2 | 2.000 | 2.000 |
| sp_10v | 10 | 10.000 | 2,2,2,1.25 | /10 | 1.000 | 1.000 |
| sp_01s (audio-only clip) | 0.1 | 0.200 | 0.5,0.5,0.5,0.8 | — | 2.000 | **1.829** |
| sp_noaudio (solid_red) | 2 | 4.000 | — | /2 | 2.000 | 2.000 (silent −91 dB) |
setpts math matches `clip.duration` in every case ✓; video without audio gets an `anullsrc` segment ✓.
**F15:** chained `atempo` loses ~8.5 % at 0.1× and ~1.4 % at 0.5× → audio ends early (silence tail, A/V drift).
A crafted `duration=2, speed=10` (needs 20 s of a 10 s source; unreachable through `store.setClipProp`) yields 1 s of motion
+ 1 s frozen frame and 1 s audio — exporter clamps/validates nothing (related F23).

## E. Audio
| fixture | mean / max dB | verdict |
|---|---|---|
| volume 0 / 0.5 / 2 | −91/−91 · −30.1/−24.8 · −18.1/−13.1 | ✓ (−6 / +6 dB vs base; no clipping with this source, no limiter exists) |
| fadeIn=5, fadeOut=5 on 2 s clip | ramp −54.7 → −36.6 | runs; differs from preview when fadeOut > duration |
| gap 1 s between clips (`au_gap`, 3 s) | 1.2–1.8 s = **−91 dB** | ✓ `apad` correct |
| overlap 0.5 s (`au_overlap`, 3.5 s) | audio 3.5 s, mid −24.5 | ✓ `acrossfade` correct |
| video-only project (`au_videoonly`) | −91 dB, audio stream present | ✓ silent track created |
| 2 audio tracks, two −0.2 dBFS sines (`au_clip2`) | **max 0.0 dB, `histogram_0db: 17486`** | **F13 clipping** (single-track ref `au_clip1`: −2.9 dB) |
| missing media on audio track (`au_missing`) | exit **3**, `Error opening input file …does_not_exist.mp4` | ✓ clear error |

## F. Video composition
Overlay order: red on track[0], green on track[1] → frame mean `[189.8,0,0]` = **red (index 0) wins**; preview.js:111 draws
`i = length-1 … 0` (index 0 last) → consistent with the "draw bottom-most first" comment ✓. opacity 0.5 on the top track
`[95.3,46.5,0]` ✓, opacity 0 → black ✓. `scale=0.5, rotation=45` → 19.1 % non-black, centre `[253,0,0]`, corners black ✓.
Image clip (`still.png`) 2 s and 6 s (media duration 5 s) ✓. Gaps (`red 0–1`, `green 2–3`): 1.5 s black, total 3 s ✓;
no gaps: hard cut at 1.0 s ✓. **F12:** top red clip `fadeIn=1` over a green track → t=0.05 `[0,0,0]`, 0.25 `[39.8,0,0]`,
0.5 `[87,0,0]`, 0.75 `[142.5,0,0]`: the fade paints **opaque black** over the lower track (preview would blend ≈`[95,95,0]`).

## G. Titles & subtitles
Character matrix (title and subtitle; same escaping path, `chartest*.mjs`):
| char | title | subtitle | rendered? |
|---|---|---|---|
| `[` `]` `[x]` `;` `,` `:` `=` | ok | ok | yes (mad 0.6–0.7 vs "AB") — **brackets are safe** |
| `%` | ok, `Stray % near 'B'` ×59 | ×47 | rendered with per-frame warning (F22) |
| `\` | ok | ok | **silently dropped** (mad 0 vs "AB") |
| `'` | **exit 3** `Invalid alpha value specifier '0.5,format=yuva420p,settb=AVTB[vc0];[1'` | **exit 3** `No such filter: '0.200'` | **hard failure (F6)** |
`escapeDrawtext`/`escapeSub` escape `'` as `\'`, but inside a single-quoted filtergraph argument a backslash does not escape
a quote — the quote closes the string and the rest of the graph is parsed as drawtext options. Same cause for `ti_meta`
(CLI: `Error applying option 'bordercolor' to filter 'drawtext': Invalid argument`) and `sub_meta`. Any real title such as
"It's a wrap" cannot be exported. Title size/x/y honored (`ti_plain`: ink rows y=169–190 for size 32 at y=180) ✓; title at
x=y=5000 renders nothing with no error ✓. **F16:** `"LINE1\nLINE2"` renders on **one** line (22 ink rows, same as "HELLO")
because util.js:43 maps `\n`→`' '`; preview renders two lines (preview.js:279–283). **F17:** CJK/emoji are tofu — single-char
ink counts with the exporter's pinned `arial.ttf`: `A`=587 px, `你`=**202**, `🎬`=**202**, U+E000 (guaranteed missing)=**202**,
`你好世界`=808 (4×202) → `.notdef` boxes, no fallback.
Subtitles (pixel checks): `sub_multiline` → 7 231 white px over rows y=210–299 = **two lines** (real newlines survive into the
filtergraph ✓); `sub_long` wraps to 3 lines (15 873 px, rows 145–299) ✓; `sub_style` (size 24, `#00ff00`, bottom 20, outline
off) → 291 green px, 0 white ✓; `sub_off` → 0 px ✓; `sub_beyond` (cue 10–12 s on a 2 s timeline) → 0 px, no error ✓.
**F18 (static):** `st.size || 48` / `st.bottom || 60` silently replace a legitimate `0`.

## H. Settings
`--fps 24.5` ok → `49/2`, 25 frames, 1.021 s (one extra frame for a 1 s clip). `--fps 1000` ok → 1000 fps, 1000 frames, 1.000 s.
`--fps 0`/`-1` → exit 3 `Error opening input file color=c=black:s=640x360:r=0.` (misleading; F25). `--width 0`/`-100` → exit 3
`…s=0x360…` / `…s=-100x360…`. `--width 641 --height 361` → **exit 0 but 640×360**: lavfi `color` rounds odd sizes down and the
overlay crops (F24). 4K 2 s (`comp_image`) → ok, 58 811 B, 60 frames, yuv420p. Vertical 1080×1920 from a 4:3 source → content
rows 554–1365 (810 px) centred with black bands ⇒ pad math correct. `--format mp4 --out x.avi` → **exit 0**, AVI container with
h264+aac, duration 1.000→1.088 s, `-movflags +faststart` silently ignored (F26). Overwrite works (`-y`), low→high replaced.

## I. Robustness
Empty timeline → exit **2** `Timeline is empty - add some clips first.` ✓. Single clip / 0.1 s clip → 1.000 s / 0.100 s (3 frames) ✓.
100 clips → exit 3 `ffmpeg failed to start: spawn ENAMETOOLONG` (filtergraph exceeds the Windows 32 767-char command line; F7).
Duplicate clip id on two tracks (`rb_dup`) → ok, labels are `…${track.id}_${clip.id}`, top track wins ✓ (a hand-edited duplicate
**track** id would still collide — static). `start=0.1234` (`rb_frac`) → video 1.134 s (34 f) vs audio 1.123 s (`adelay=123`),
leading silence 0.02–0.08 s = −91 dB ✓, ~11 ms A/V mismatch from `Math.round(start*1000)` + frame rounding. Clip whose `mediaId`
is not in `project.media` (`rb_nomedia`) → exit **0**, 2 s black+silent, clip silently dropped (F23). Deleted media file
(`rb_missingmedia`) → exit 3 `Error opening input file …does_not_exist.mp4`, raw status `4294967294` surfaced (F27).
Progress parsing (replayed verbatim from main.js:304–318, `progresssim.mjs`): ffmpeg's **first** progress block always contains
`out_time_us=N/A` / `out_time_ms=N/A`; `parseInt('N/A')` → `NaN`, `NaN != null` is true → GUI gets `seconds: NaN` →
bar width `"NaN%"`, label `Encoding… NaN%`; `out_time_ms=-500000` → `-50%`. The CLI guards with `isFinite` (cli.mjs:206); main.js
does not (F14). Cancel (static): `export:cancel` sets `killedByUser` then `kill('SIGKILL')` and the close handler reads the flag
before nulling `exportProc` ✓ for one export; but `export:start` killing a previous job does **not** set the flag (previous
promise resolves `canceled:false` → "Export failed") and the previous close handler nulls the shared `exportProc`, so a later
`export:cancel` cannot reach the live process (F28).

## Suggested fixes (highest value first)
1. Pass the label entry (or match by string) in `prevClipFor`; keep the `'fade'` fallback. (F1)
2. Honour `track.visible`, `track.muted`, `clip.muted` (skip / `volume=0`) and apply `transform.x/y` via overlay offsets. (F2–F5)
3. Use `textfile=` (temp file) or `'\''` quoting for drawtext; emit real newlines for titles. (F6, F16)
4. Wrap `spawn()` in try/catch in `export:start`; reset `exporting` in `try/finally`. (F7)
5. Validate `fps>0`, even `width/height>0`, and extension↔format before building args. (F24–F26)
6. Use `clip.transition.duration`, clamp to `min(overlap, shorter clip)`, error when it cannot fit. (F10, F11)
7. Guard the progress parser (`isFinite(outMs) && outMs >= 0`); reuse the CLI helper. (F14)
8. Add a limiter (or `normalize=1`) for multi-track mixes; fade alpha, not RGB, for video fades. (F12, F13)

```json
{"findings":[
{"id":"F1","severity":"high","title":"Transition type always 'fade': prevClipFor receives a string, returns null","file":"renderer/js/exporter.js","line":161,"verified":true},
{"id":"F2","severity":"high","title":"clip.muted ignored - muted clip audio exported at full level","file":"renderer/js/exporter.js","line":113,"verified":true},
{"id":"F3","severity":"high","title":"track.muted ignored for video and audio tracks","file":"renderer/js/exporter.js","line":44,"verified":true},
{"id":"F4","severity":"high","title":"track.visible ignored - hidden video track still composited","file":"renderer/js/exporter.js","line":44,"verified":true},
{"id":"F5","severity":"high","title":"transform.x/y ignored - only scale/rotation applied","file":"renderer/js/exporter.js","line":72,"verified":true},
{"id":"F6","severity":"high","title":"Apostrophe in title or subtitle breaks the filter graph (exit 3)","file":"renderer/js/util.js","line":38,"verified":true},
{"id":"F7","severity":"high","title":"100 clips -> spawn ENAMETOOLONG; unguarded spawn leaves GUI export stuck","file":"main.js","line":300,"verified":true},
{"id":"F8","severity":"medium","title":"webm ignores quality preset (hardcoded crf 32)","file":"renderer/js/exporter.js","line":282,"verified":true},
{"id":"F9","severity":"medium","title":"mp3/wav ignore quality preset","file":"renderer/js/exporter.js","line":283,"verified":true},
{"id":"F10","severity":"medium","title":"clip.transition.duration never read; transition length = geometric overlap","file":"renderer/js/exporter.js","line":164,"verified":true},
{"id":"F11","severity":"medium","title":"Transition longer than shorter clip silently truncates video and audio","file":"renderer/js/exporter.js","line":164,"verified":true},
{"id":"F12","severity":"medium","title":"Video fadeIn/fadeOut fades RGB to opaque black instead of alpha","file":"renderer/js/exporter.js","line":85,"verified":true},
{"id":"F13","severity":"medium","title":"amix normalize=0 clips when tracks sum above 0 dBFS","file":"renderer/js/exporter.js","line":272,"verified":true},
{"id":"F14","severity":"medium","title":"Progress parser turns out_time_ms=N/A into NaN% and negatives into negative %","file":"main.js","line":310,"verified":true},
{"id":"F15","severity":"medium","title":"Chained atempo truncates audio at 0.1x (1.829s vs 2.000s)","file":"renderer/js/exporter.js","line":19,"verified":true},
{"id":"F16","severity":"medium","title":"Title newlines collapsed to spaces (preview renders multiline)","file":"renderer/js/util.js","line":43,"verified":true},
{"id":"F17","severity":"medium","title":"CJK/emoji titles render as notdef tofu boxes with pinned arial.ttf","file":"renderer/js/exporter.js","line":90,"verified":true},
{"id":"F18","severity":"medium","title":"subtitleStyle size/bottom of 0 treated as unset via ||","file":"renderer/js/exporter.js","line":251,"verified":false},
{"id":"F19","severity":"low","title":"state.masterVolume not applied on export (preview only)","file":"renderer/js/exporter.js","line":113,"verified":true},
{"id":"F20","severity":"low","title":"Overlap threshold 0.08 in exporter vs MIN_TRANSITION 0.1 in store","file":"renderer/js/exporter.js","line":159,"verified":true},
{"id":"F21","severity":"low","title":"Exactly 0.08s overlap falls to concat via float error","file":"renderer/js/exporter.js","line":159,"verified":true},
{"id":"F22","severity":"low","title":"Percent sign emits stray-% warning per frame; lone backslash dropped","file":"renderer/js/util.js","line":37,"verified":true},
{"id":"F23","severity":"low","title":"Clip with mediaId absent from project.media silently dropped, exit 0","file":"renderer/js/exporter.js","line":52,"verified":true},
{"id":"F24","severity":"low","title":"Odd width/height silently rounded down (641x361 -> 640x360)","file":"renderer/js/exporter.js","line":129,"verified":true},
{"id":"F25","severity":"low","title":"fps/width 0 or negative produce opaque lavfi input errors","file":"renderer/js/exporter.js","line":129,"verified":true},
{"id":"F26","severity":"low","title":"Output extension not validated; mp4 settings into .avi succeed","file":"renderer/js/exporter.js","line":278,"verified":true},
{"id":"F27","severity":"low","title":"Raw ffmpeg status (4294967294) surfaced; GUI only says see console","file":"main.js","line":330,"verified":true},
{"id":"F28","severity":"low","title":"Double-export race breaks cancel and misreports the killed job","file":"main.js","line":324,"verified":false},
{"id":"F29","severity":"low","title":"total=0 not guarded in progress math","file":"main.js","line":311,"verified":false},
{"id":"F30","severity":"low","title":"concat ignores clip.start for offsets <20ms / overlaps <0.08s","file":"renderer/js/exporter.js","line":169,"verified":true}
]}
```
