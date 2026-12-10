# NovaCut Studio — MCP Server for AI Agents

NovaCut Studio ships a **dependency-free Model Context Protocol (MCP) server** so
Claude, ChatGPT-plugin-style agents, Codex-style runners and any other MCP client
can drive the editor directly — no GUI, no screenshots, no clicking. The server
is a thin, typed wrapper around the [headless CLI](CLI.md): every tool call is
validated against a JSON inputSchema, then executed as a `spawn` **array-form**
subprocess (`node cli/cli.mjs <command> ...flags`) — no shell is ever involved.

This is NovaCut's answer to the 2026 agent-distribution trend (CapCut's ChatGPT
plugin, hosted OpusClip/Tella MCP servers): a **local, zero-dependency** MCP
server that runs on the creator's own machine with the user's own permissions.

---

## Running it

```text
node tools/mcp-server.mjs
```

Requirements: Node.js (the repo already targets Node 24) and nothing else —
**zero npm dependencies**. The server finds `cli/cli.mjs` relative to its own
location, so it works from any working directory. All server logging goes to
**stderr**; **stdout carries only JSON-RPC frames**.

### Wire format

- **JSON-RPC 2.0 over stdio, newline-delimited JSON**: exactly one JSON object
  per line. No `Content-Length` header framing — that is an LSP-ism; the stdio
  transport convention every MCP client uses is line-delimited JSON.
- **Protocol versions:** `2025-06-18` and `2024-11-05`. The version the client
  requests is echoed back when supported; anything else negotiates to
  `2025-06-18`.
- **Methods:** `initialize`, `notifications/initialized` (ignored), `ping`
  (answers `{}`), `tools/list`, `tools/call`.
  - Unknown method → JSON-RPC error `-32601`.
  - Malformed JSON line → error `-32700` (the server keeps serving).
  - Unknown tool name → error `-32602`.
  - Schema-violating arguments → an `isError` tool result (the CLI is **not**
    spawned).

### Client configuration

**Claude Desktop** (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "novacut-studio": {
      "command": "node",
      "args": ["C:/path/to/video-editing-nova-cut-studio/tools/mcp-server.mjs"],
      "cwd": "C:/path/to/video-editing-nova-cut-studio"
    }
  }
}
```

**Generic `mcpServers` JSON** (Codex-style runners, any MCP client):

```json
{
  "mcpServers": {
    "novacut": {
      "command": "node",
      "args": ["tools/mcp-server.mjs"],
      "cwd": "."
    }
  }
}
```

Use absolute paths (or a `cwd` pointing at the repo root) in production configs.
On Windows, `"command": "node"` must resolve on the client's PATH; otherwise use
the full path to `node.exe`.

---

## Tools

Every tool mirrors one CLI command; its `inputSchema` mirrors the command's
flags. Required fields are marked in each schema, unknown keys are rejected, and
numeric fields also accept numeric strings (LLM clients stringify numbers a
lot). Results are the CLI's single JSON object as text:
`{ok, command, data}` or `{ok: false, command, error, warnings}`.

| Tool | CLI command | Key parameters |
|---|---|---|
| `new` | `new` | `out` (required), `noSave?` |
| `status` | `status` | `project` (required) |
| `validate` | `validate` | `project` (required) |
| `import` | `import` | `project`, `files[]` (required) |
| `add` | `add` | `project`, `media`, `at` (required), `track?` |
| `preset` | `preset` | `project` (required), `name?` or `width`/`height`/`fps`, `list?` |
| `marker` | `marker` | `project` (required), `add?`/`rename?`/`remove?`/`clear?`, `label?` |
| `brand` | `brand` | `project` (required), `on?`, `media?`, `corner?`, `scale?`, `opacity?`, `margin?` |
| `mix` | `mix` | `project` (required), `ducking?`, `loudnorm?`, `music?`, `voice?`, `noiseRemove?`, `voicePreset?` |
| `silence` | `silence` | `project`, `media` (required), `thresholdDb?`, `minSilence?`, `presets?` (`talkinghead`\|`vlog`\|`podcast`) |
| `autocut` | `autocut` | `project` (required), `track?`, `thresholdDb?`, `minSilence?`, `pad?`, `maxCut?`, `presets?` (`talkinghead`\|`vlog`\|`podcast`), `list?`, `dryRun?`, `noSave?` |
| `transcript-clean` | `transcript-clean` | `project` (required), `fillers?`, `minPause?`, `pad?`, `dryRun?`, `noSave?` |
| `scenes` | `scenes` | `project`, `media` (required), `threshold?` |
| `montage` | `montage` | `project` (required), `media[]?`, `shot?`, `transition?`, `transitionDuration?`, `beat?`, `music?`, `duration?`, `trackName?` |
| `shorts` | `shorts` | `project` (required), `count?`, `targetSec?`, `minSec?`, `maxSec?`, `scenes?`, `silences?`, `materialize?`, `exportQueue?`, `fit?` (`blur`\|`cover`), `dryRun?`, `noSave?`, `out?` |
| `export` | `export` | `project`, `out` (required), `format?`, `quality?`, `targets[]?`, `width?`, `height?`, `fps?`, `loudnorm?`, `ducking?`, `fit?` |
| `recipe` | `recipe` | exactly one of `list` / `check` (file) / `run` (file + `project`), `dryRun?`, `noSave?` |
| `feedback-import` | `feedback-import` | `project`, `file` (required), `dryRun?`, `noSave?` |
| `covers` | `covers` | no project — `template?`, `size?`, `headline?`, `subtext?`, `number?`, `palette?`, `variant?`, `variants?` (1..5), `before?`, `after?`, `caption?` |
| `library-list` | `library --list` | `engine` (required: looks / luts / textTemplates / textPresets / gradeRecipes / chains / recipes / templates / presets), `libraryDir?` (the six file engines; defaults to `NOVACUT_LIBRARY_DIR`). READ-ONLY. |
| `library-apply` | `library --apply` | `project`, `engine`, `entry` (required), `targets[]?` (clip ids; default every clip on unlocked tracks), `libraryDir?`, `dryRun?`, `noSave?`. Mutates the project unless dry-run; `templates` refuses (no headless apply semantics — the reason rides the error). |
| `bundle-export` | `bundle --export` | `out` (required), `libraryDir?`, `engines[]?` (restricts the six file engines), `creator?`. Writes the `--out` deliverable (a write, so NOT read-only). |
| `bundle-import` | `bundle --import` | `in` (required), `libraryDir?`, `apply?` (default false = the REPORT; `apply: true` lands the accepted entries into the library files — destructive). |
| `help` | `help` | — |

Full flag semantics, return shapes and validation limits: [docs/CLI.md](CLI.md).

The catalogue stands at **24 tools** (the count `tools/list` returns). The last four
(S93-C) are the exception to one-tool-per-command: `library-list` / `library-apply`
both ride the multi-mode `library` command and `bundle-export` / `bundle-import`
both ride `bundle` — each tool pins its mode via `fixedFlags`. The read-only
annotation covers `library-list`; `bundle-export` writes its `--out` file, so it is
annotated destructive (a client must not auto-approve it as read-only).

### Sprint 25 surface notes

- **`transcript-clean`** is the text-based editing core (Sprint 21A engine): it
  builds the transcript model from the caption cues, detects filler words and
  long pauses, and cuts them out of the timeline like autocut cuts silences.
  FFmpeg-free. A project without cues is an exit-2 usage error — add cues
  first (`recipe` subtitle steps or the GUI).
- **`shorts` materialize/exportQueue** (Sprint 24A pipeline): `materialize`
  applies each planned short to the project as its own new 9:16 reframe video
  track (`fit`: `blur`|`cover` override); `exportQueue` emits per-short export
  job specs into `data.jobs` — actual queue execution stays GUI-side. Plain
  planning (no `materialize`) never writes the project.
- **`feedback-import`** ingests a Review & Feedback Lite JSON file
  (`{format:"novacut-review",version:1,comments:[...]}`): comments are clamped
  to the timeline and attached twice — as 💬 jump markers AND as full-fidelity
  `project.comments` entries (deduped on re-import; skipped duplicates are
  counted in `data.commentsSkipped`).
- **`covers`** is PROJECT-FREE and writes nothing: it plans cover/thumbnail
  layouts with the Cover Studio engine (Sprint 14A) — a deterministic plan
  (template blocks + safe zone + export filename) or an A/B `variants` set
  (1..5). Covers are **deliverables, not project state**: the plan JSON rides
  in the result for the agent/GUI to render. `template`:
  `bold-banner|face-circle|arrow-callout|split-compare|big-number`; `size`:
  `youtube|shorts|igSquare|igPortrait`; `palette`: a brand palette id or a
  `{from,to,accent,ink}` JSON object.
- **Known gap (documented honestly): media & project organization.** The
  mediaorg engine (Sprint 18A/B — tags, keywords, ratings, smart albums,
  snapshots, B-roll suggestions) has NO CLI command and therefore no MCP tool
  yet. Agents reach the one piece that matters for editing flows through the
  `recipe` tool instead: the **`broll-suggest` op** (mediaorg `suggestBroll`)
  returns rated video/image B-roll candidates read-only. Tag/rating writes and
  snapshot management stay GUI-side (main.js IPC) for now.

  (The nine LIBRARY engines — looks / luts / text templates / text presets /
  grade recipes / chains / recipes / templates / presets — got their headless
  surface later: the `library` + `bundle` CLI commands and the four
  `library-*` / `bundle-*` tools above. That gap is closed; the mediaorg gap
  above is the one that stands.)

### Progress reporting (documented choice)

Long renders stream `{type:"progress",...}` JSON lines on the CLI's stderr. The
server forwards each line as an MCP `notifications/progress` frame
(`progress` = pct, `total` = 100) **only when the `tools/call` request carries
`params._meta.progressToken`** (the standard MCP opt-in). Without a token the
progress lines are dropped — the final JSON result carries everything durable.

### Timeouts

| Scope | Default | Env override |
|---|---|---|
| Every tool call | 120 s | `NOVACUT_MCP_TIMEOUT_MS` |
| `export` (real render, may take minutes) | 30 min | `NOVACUT_MCP_EXPORT_TIMEOUT_MS` |

On timeout the CLI child is killed and an `isError` result with
`errorKind: "timeout"` is returned. The server itself never times out.

---

## Worked example: an agent session

A client drives the server line-by-line over stdio (framing shown for
clarity; real traffic is one JSON object per line):

```text
→ {"jsonrpc":"2.0","id":1,"method":"initialize",
   "params":{"protocolVersion":"2025-06-18","capabilities":{},
             "clientInfo":{"name":"my-agent","version":"1.0"}}}
← {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18",
   "capabilities":{"tools":{}},"serverInfo":{"name":"novacut-studio","version":"2.12.0"},...}}

→ {"jsonrpc":"2.0","method":"notifications/initialized"}
→ {"jsonrpc":"2.0","id":2,"method":"tools/list"}
← {"jsonrpc":"2.0","id":2,"result":{"tools":[ ...24 tools... ]}}
```

Then a typical editing session — new project → import → add → autocut preview →
final render:

```text
→ {"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"new",
   "arguments":{"out":"C:/edit/promo.ncproj"}}}
← {"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text",
   "text":"{\"ok\":true,\"command\":\"new\",\"data\":{\"out\":\"C:/edit/promo.ncproj\",\"name\":\"...\",\"saved\":true}}"}]}}

→ {"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"import",
   "arguments":{"project":"C:/edit/promo.ncproj",
                "files":["C:/footage/intro.mp4","C:/footage/product.mp4"]}}}
← … data.imported: [{id:"m1",name:"intro.mp4",kind:"video",…}, {id:"m2",…}]

→ {"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"add",
   "arguments":{"project":"C:/edit/promo.ncproj","media":"intro.mp4","at":0}}}
→ {"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"add",
   "arguments":{"project":"C:/edit/promo.ncproj","media":"product.mp4","at":4.5}}}

→ {"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"autocut",
   "arguments":{"project":"C:/edit/promo.ncproj","dryRun":true},
   "_meta":{"progressToken":"cut-1"}}}
← progress notifications (if any) + final plan JSON: cuts, removedSec, ops…

→ {"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"autocut",
   "arguments":{"project":"C:/edit/promo.ncproj"}}}          // apply the plan

→ {"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"export",
   "arguments":{"project":"C:/edit/promo.ncproj","out":"C:/edit/promo.mp4",
                "format":"mp4","quality":"high"},"_meta":{"progressToken":"exp-1"}}}
← notifications/progress while ffmpeg renders, then
  {"ok":true,"command":"export","data":{"out":"C:/edit/promo.mp4","outputs":[…]}}
```

**`export` is a real render — there is no dry run.** Agents should preview with
`validate`, `status`, read-only analysis (`silence`/`scenes`/`shorts`) or
`autocut --dry-run` before committing to a full-quality export.

### Worked example 2: transcript cleanup + cover generation (Sprint 25)

The phase-3 engines make a talking-head publish flow fully agentic: clean the
fillers out of the transcript, then design the thumbnail — neither step needs
ffmpeg, and the cover never touches the project (it is a deliverable):

```text
// 1. Build the project (as in example 1) ... the cues carry word timings
//    (the GUI transcript editor or a `recipe` subtitle-import step can add
//    them; transcript-clean needs words, not just cue text).

→ {"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"transcript-clean",
   "arguments":{"project":"C:/edit/promo.ncproj","fillers":"en","dryRun":true}}}
← {"ok":true,"command":"transcript-clean","data":{"dryRun":true,
   "words":{"wordCount":132,"cueCount":18,"clipCount":3,"fillerCount":9},
   "cutCount":9,"removedSec":4.1,
   "fillers":[{"from":12,"to":12,"filler":"um","start":84.1,"end":84.5,"confidence":1}, …],
   "warnings":[…]}}
   // the dry-run IS the word-timing check: the model summary + every detected
   // filler ride in the result BEFORE a single byte is written.

→ {"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"transcript-clean",
   "arguments":{"project":"C:/edit/promo.ncproj","fillers":"en"}}}
← {"ok":true,…,"data":{"cutCount":9,"removedSec":4.1,…}}   // the plan is applied

→ {"jsonrpc":"2.0","id":12,"method":"tools/call","params":{"name":"covers",
   "arguments":{"template":"face-circle","size":"youtube",
                "headline":"10 Editing Tricks","palette":"candy","variants":2}}}
← {"ok":true,"command":"covers","data":{"mode":"variants","count":2,
   "variants":[{"name":"Cover A","fileName":"10-editing-tricks-cover-youtube-a",
                "plan":{"template":"face-circle","size":{…},"blocks":[…],"zone":{…},…}},
               {"name":"Cover B","fileName":"10-editing-tricks-cover-youtube-b","plan":{…}}],
   "warnings":[]}}
   // no project argument, nothing written: the agent/GUI renders the plans
   // (or hands them to an image renderer) as deliverables.
```

### Recipes interplay (Sprint 16-A, deepened in Sprint 25)

The `recipe` tool exposes the same `.ncrecipe` automation packs as the CLI's
`recipe` command:

- `{"list": true}` — built-in recipe packs + the `.ncrecipe` schema.
- `{"check": "my-pack.ncrecipe"}` — STRICT validation of one recipe file.
- `{"run": "my-pack.ncrecipe", "project": "…", "dryRun": true}` — replay a
  recipe on a project; `dryRun`/`noSave` preview against a throwaway copy and
  never write the project file.

A recipe replays steps through the very same command handlers the individual
tools use, so a recipe behaves exactly like the equivalent tool-call sequence —
including fail-fast semantics and exit-code behavior. An agent can
`recipe --list` → `recipe --check` → `recipe --run --dry-run` → `recipe --run`
to preview, verify and commit a canned edit.

**Op catalogue** (`recipe --list` → `schema.ops`): the mutator ops
(`preset`, `import`, `add`, `split`, `trim`, `move`, `props`, `transition`,
`delete`, `subtitle-add`, `subtitle-import`, `marker`, `brand`, `mix`,
`autocut`), the recipe-only ops (`subtitle-style`, `props scope:"all"`), the
v1 no-ops (`template-insert`, `scenes-info`), and the **Sprint 25 engine
ops**:

| Op | Mirrors | Notes |
|---|---|---|
| `filler-clean` | `transcript-clean` | filler/pause cuts from the caption transcript (`fillers`, `min-pause`, `pad`). Content-dependent: a project without cue words fails the step (exit 2). |
| `shorts-materialize` | `shorts --materialize` | apply the planned shorts as 9:16 reframe tracks (`count`, `target-sec`, `min-sec`, `max-sec`, `fit`). No plannable highlights = no tracks, still exit 0. |
| `cover-generate` | `covers` | the cover plan rides in the **step result** (`data.plan` / `data.variants`) — covers are deliverables, not project state; nothing is written. |
| `broll-suggest` | mediaorg `suggestBroll` | read-only rated B-roll candidates (`rating-min`, `limit`, `kinds`, `exclude-media-ids`) in the step result; nothing is written. |

**Built-in packs** (`recipe --list` → `recipes`): `vertical-reframe-pack`,
`caption-punchy-pack`, `clean-audio-pack` and — new in Sprint 25 —
`shorts-repurpose-pack` (plan + materialize the shorts; it runs on ANY
project, an empty one included: no plannable highlights simply creates no
tracks).

Content-dependent workflow packs deliberately stay OUT of the built-in set —
they are copy-pasteable `.ncrecipe` files instead. The **talking-head
cleanup** pack (preview the word model + detected fillers with `--dry-run`,
then commit the cuts):

```json
{
  "format": "novacut-recipe",
  "version": 1,
  "name": "Talking Head Cleanup Pack",
  "description": "Detects filler words and long pauses in the caption transcript and cuts them out of the timeline (ripple). Preview first with --dry-run: the step result reports the word model + every detected filler before a single byte is written.",
  "steps": [
    { "op": "filler-clean", "args": { "fillers": "en", "min-pause": 0.4, "pad": 0.05 } }
  ]
}
```

### N21 batch-project pattern (Sprint 25)

The CLI already scripts the whole project lifecycle (`new` → `import` →
`add` → refine), so a **batch project** is just a recipe: one `.ncrecipe`
file that an agent (or a cron-style scheduler via `recipe --run`) replays per
customer/campaign. The steps below script a full episode build — import the
footage, lay the clips, set the format, clean the transcript, brand and mix
it — with zero hand-clicking:

```json
{
  "format": "novacut-recipe",
  "version": 1,
  "name": "Weekly Episode Build",
  "description": "Batch pattern (N21): import a week's footage, lay it out, reframe for the channel, clean the talk, brand + mix. Run per project file with recipe --run.",
  "steps": [
    { "op": "import", "args": { "files": ["C:/footage/ep-42/intro.mp4", "C:/footage/ep-42/main.mp4", "C:/footage/ep-42/theme.mp3"] } },
    { "op": "add", "args": { "media": "intro.mp4", "at": 0 } },
    { "op": "add", "args": { "media": "main.mp4", "at": 12 } },
    { "op": "add", "args": { "media": "theme.mp3", "at": 0, "track": "audio" } },
    { "op": "preset", "args": { "name": "youtube" } },
    { "op": "mix", "args": { "ducking": true, "loudnorm": true, "voice-preset": "podcast" } },
    { "op": "brand", "args": { "media": "logo.png", "corner": "br", "scale": 0.16, "opacity": 0.9 } },
    { "op": "filler-clean", "args": { "fillers": "en", "min-pause": 0.4 } }
  ]
}
```

Batch drivers stay thin: for N projects, spawn `recipe --run
weekly-episode.ncrecipe --project episode-N.ncproj` (or drive the same steps
through the MCP `recipe` tool) — fail-fast semantics mean a bad step aborts
that project's run without touching the others, and `--dry-run` rehearses the
whole batch against throwaway copies.

---

## Safety notes

- **Local only.** The server opens no network ports, downloads nothing, and
  reads/writes only the files you point it at (projects, media, exports).
- **No shell.** argv is built exclusively from schema-validated values and
  passed to `spawn` in array form — there is no shell interpolation, so quoting
  tricks cannot escape into a command.
- **Schema-gated.** Unknown keys, wrong types and out-of-range values are
  rejected before the CLI is spawned.
- **The CLI's own guards still apply** (project locking, atomic writes, media
  path validation, timeline limits) — see [docs/CLI.md](CLI.md).
- Concurrent `tools/call`s are allowed; the CLI serializes project writes with
  a `<project>.lock` file, so concurrent edits cannot lose each other.

---

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `isError` with `errorKind: "usage-error"` (exit 2) | Bad arguments, missing file, locked track, bad id… The CLI's `error` message says what to fix; retry with corrected arguments. |
| `isError` with `errorKind: "ffmpeg-failure"` (exit 3) | FFmpeg/ffprobe failed (missing source, bad codec, full disk). Read `error` + `warnings`, fix the underlying condition, retry. |
| `isError` with `errorKind: "timeout"` | The call exceeded `NOVACUT_MCP_TIMEOUT_MS` (default 120 s; export 30 min). For long exports raise `NOVACUT_MCP_EXPORT_TIMEOUT_MS`; the CLI child was killed, so a partial output file may exist. |
| `isError` with `errorKind: "invalid-arguments"` | The MCP schema rejected the arguments (nothing was run). Fix the argument names/types/ranges per the tool's `inputSchema`. |
| Client cannot see the server | Verify `node tools/mcp-server.mjs` starts and that stdout is not being polluted — the server writes logs to stderr only. |
| A write seems stuck | Another CLI invocation may hold `<project>.lock` (waits up to 30 s; locks older than 60 s are treated as stale and removed). |
| `validate` returns `ok:true` but `data.valid:false` | That is normal: `validate` exits 0 whenever the file is readable — inspect `data.errors`/`data.warnings` and repair. |

Exit-code contract (from the CLI): **0** ok · **2** usage/validation error ·
**3** external tool (ffmpeg/ffprobe) failure.

---

## Tests

```text
node --test tests/mcp.test.mjs
node --test tests/cli.test.mjs      # includes the covers command contract
node --test tests/recipes.test.mjs  # Sprint 25 recipe ops (registered in package.json "test")
```

Hermetic: spawns `tools/mcp-server.mjs` as a child, drives the handshake,
`tools/list`, a dogfooded `new → status → validate` session on a temp project,
argument-validation rejections, JSON-RPC error cases (`-32601`, `-32602`,
`-32700`) and exit-code mapping — all FFmpeg-free. The Sprint 25 additions
cover the `transcript-clean` / `feedback-import` / `covers` tools and the
`shorts` materialize flags on temp projects (the `covers` tool is project-free
and needs no fixture at all).