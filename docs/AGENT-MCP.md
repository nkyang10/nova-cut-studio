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
| `silence` | `silence` | `project`, `media` (required), `thresholdDb?`, `minSilence?` |
| `autocut` | `autocut` | `project` (required), `track?`, `thresholdDb?`, `minSilence?`, `pad?`, `maxCut?`, `dryRun?`, `noSave?` |
| `scenes` | `scenes` | `project`, `media` (required), `threshold?` |
| `montage` | `montage` | `project` (required), `media[]?`, `shot?`, `transition?`, `transitionDuration?`, `beat?`, `music?`, `duration?`, `trackName?` |
| `shorts` | `shorts` | `project` (required), `count?`, `targetSec?`, `minSec?`, `maxSec?`, `scenes?`, `silences?`, `dryRun?`, `out?` |
| `export` | `export` | `project`, `out` (required), `format?`, `quality?`, `targets[]?`, `width?`, `height?`, `fps?`, `loudnorm?`, `ducking?`, `fit?` |
| `recipe` | `recipe` | exactly one of `list` / `check` (file) / `run` (file + `project`), `dryRun?`, `noSave?` |
| `help` | `help` | — |

Full flag semantics, return shapes and validation limits: [docs/CLI.md](CLI.md).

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
   "capabilities":{"tools":{}},"serverInfo":{"name":"novacut-studio","version":"1.2.0"},...}}

→ {"jsonrpc":"2.0","method":"notifications/initialized"}
→ {"jsonrpc":"2.0","id":2,"method":"tools/list"}
← {"jsonrpc":"2.0","id":2,"result":{"tools":[ ...17 tools... ]}}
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

### Recipes interplay (Sprint 16-A)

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
```

Hermetic: spawns `tools/mcp-server.mjs` as a child, drives the handshake,
`tools/list`, a dogfooded `new → status → validate` session on a temp project,
argument-validation rejections, JSON-RPC error cases (`-32601`, `-32602`,
`-32700`) and exit-code mapping — all FFmpeg-free.