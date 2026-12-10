// tools/mcp-server.mjs - NovaCut Studio stdio MCP server. ZERO npm dependencies.
//
// Lets Claude/ChatGPT/Codex-style agents drive NovaCut directly over MCP
// (Model Context Protocol). The server is a thin, typed wrapper around the
// headless CLI (cli/cli.mjs): every tool call is validated against the
// tool's JSON inputSchema, then executed as
//   [process.execPath, cli/cli.mjs, <command>, ...flags]
// via spawn() in ARRAY form - no shell is ever involved - with cwd = repo root.
//
// TRANSPORT / FRAMING
//   JSON-RPC 2.0 over stdio using NEWLINE-DELIMITED JSON: exactly one JSON
//   object per line, no Content-Length header framing. This is the stdio
//   convention every MCP client (Claude Desktop, Codex-style runners, ...)
//   uses; Content-Length framing is an LSP-ism not required by MCP stdio.
//   stdout carries ONLY JSON-RPC frames - all server logging goes to stderr.
//
// PROTOCOL VERSIONS
//   '2025-06-18' and '2024-11-05' are supported. The client's requested
//   version is echoed back when supported; anything else negotiates to
//   '2025-06-18'.
//
// METHODS
//   initialize / notifications/initialized / ping / tools/list / tools/call.
//   Unknown method -> JSON-RPC error -32601. Malformed JSON line -> -32700
//   (the server keeps serving). Unknown tool -> -32602. Schema-violating
//   arguments -> an isError tool result (no CLI spawn).
//
// PROGRESS REPORTING (documented choice)
//   The CLI streams {type:'progress',...} JSON lines on stderr. When the
//   tools/call request carries params._meta.progressToken, each progress line
//   is forwarded as an MCP notifications/progress frame (progress = pct,
//   total = 100) AS IT ARRIVES. When no progressToken is supplied the lines
//   are dropped (the final JSON result carries everything durable).
//
// TIMEOUTS
//   Default per-call timeout 120 s (env NOVACUT_MCP_TIMEOUT_MS). Long-running
//   tools (export) get 30 min (env NOVACUT_MCP_EXPORT_TIMEOUT_MS). On timeout
//   the CLI child is killed and an isError result is returned.
//
// Exit-code mapping from the CLI contract (docs/CLI.md):
//   0 -> result content (the CLI's single JSON object as text)
//   2 -> isError result, errorKind 'usage-error'
//   3 -> isError result, errorKind 'ffmpeg-failure'
//   spawn failure / timeout / other -> isError result with errorKind.
//
// SPRINT 93-A SPEC CONFORMANCE (N53, MCP 2025-06-18)
//   Every tool entry in tools/list carries, on top of the legacy
//   name/description/inputSchema triple:
//     - title: a short human-readable label (spec Tool.title).
//     - annotations: { readOnlyHint, destructiveHint, openWorldHint } per the
//       spec's ToolAnnotations semantics. readOnlyHint:true means EVERY mode of
//       the tool only reads state (help/status/validate/silence/scenes/covers).
//       destructiveHint:true means some mode can overwrite project state or
//       files (all mutating tools; mixed-mode tools are annotated with their
//       WORST mode - preset/recipe/marker/shorts read OR mutate, so they are
//       NOT readOnly). openWorldHint:false everywhere: every tool rides the
//       LOCAL headless CLI; nothing here reaches the network.
//   ADDITIVE-ONLY CONTRACT (S93-A): the pre-existing tools' names,
//   descriptions and inputSchemas are byte-stable; tests/mcp.test.mjs pins
//   them (title/annotations are ADDITIVE metadata - the spec's Tool fields
//   outside name/description/inputSchema - and never change tool behavior).
//   S93-C extends the catalogue ADDITIVELY (library-list / library-apply /
//   bundle-export / bundle-import appended after the legacy 20; the legacy
//   entries stay byte-identical and the new entries get the same pin
//   discipline in tests/mcp.test.mjs).
//
// ERROR TAXONOMY (two planes, deliberately distinct)
//   PROTOCOL plane - JSON-RPC error frames (id null when the frame itself is
//   unreadable):
//     -32700 parse error      malformed JSON line (server keeps serving)
//     -32600 invalid request  non-object frame / missing "method"
//     -32601 method not found unknown method (e.g. prompts/list - this server
//                             implements initialize/ping/tools.* only)
//     -32602 invalid params   missing/non-string tool name, non-object args
//     -32603 internal error   unexpected throw inside dispatch
//   TOOL plane - tools/call results with isError:true whose text content is
//   the CLI contract JSON {ok:false,command,error,errorKind,...}:
//     invalid-arguments       schema/cross-field check failed BEFORE any CLI
//                             spawn (no exitCode field - nothing executed)
//     usage-error             CLI exited 2 (bad flag, unknown preset, ...)
//     ffmpeg-failure          CLI exited 3 (render/analysis path)
//     spawn                   the CLI child could not be started
//     timeout                 CLI killed after TIMEOUT_MS/EXPORT_TIMEOUT_MS
//     no-json                 CLI exited 0 but printed no parsable JSON
//     cli-reported-failure    CLI exited 0 but the envelope said ok:false
//     cli-failure             any other CLI exit code (exitCode + tails)
//   Rule: protocol problems answer with an error frame; tool-execution
//   problems answer with an isError result so the agent can read the CLI's
//   own message. New tools must keep this taxonomy exactly.
//
// S93-A DEFERRED SURFACES (documented judgment calls - the CLI has NO commands
// to ride; see docs/product/ROADMAP-S93-100.md §Sprint 93 / signals N54-N56).
// S93-C UPDATE (task-158): the LIBRARY class is no longer deferred - the CLI
// library surface (library/bundle commands) landed and the four action-plane
// tools ride it (library-list / library-apply / bundle-export / bundle-import,
// appended below with the additive catalogue pin discipline). The remaining
// deferrals stay accurate as written:
//   - macro (record start/stop/play/list): macro.js is renderer-side; the CLI
//     exposes no macro commands. Deferred until a CLI/store macro surface
//     exists (macro state is renderer session state the headless CLI cannot
//     reach - kept deferred through S93-C).
//   - queue/batch ops (enqueue/status): the P7 batch surface (batch.js /
//     batchRender.js / chain.js / projectTemplate.js) is renderer-side; the CLI
//     only EMITS shorts export job specs (legacy shorts --export-queue) - queue
//     execution is GUI-side by design. Deferred. (S93-C note: chain COMPOSITION
//     rides library-apply --engine chains through the recipe op path, but queue
//     EXECUTION stays GUI-side.)
//   - ~~library-aware preset apply~~ COVERED by S93-C: library-apply rides the
//     nine engines through the new CLI library command with an honest
//     per-engine support matrix (looks/luts/textTemplates/textPresets/
//     gradeRecipes -> group-apply functions; chains/recipes -> op replay;
//     presets -> caption-style patch; templates REFUSES - catalog references
//     with no headless project-apply semantics; never faked). The interchange
//     half rides bundle-export/bundle-import (presetio.js, S97-A).
//   - report reads (health/scale/memory/startup sessions): renderer app.js
//     state; the headless CLI cannot read them (the app may not even run).
//     Deferred - the S93-B panel reads them via the app's dev hooks.
//     status/validate remain the headless project-health proxies.
//   - resources primitive (resources/list|read): this server does not
//     implement it, and the legacy test suite pins unknown-method -32601 for
//     resources/list; adding the primitive would break the additive-only pin.
//     Tools-only + documented (project summaries ride the legacy status tool).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import nodePath from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------- locations ----------
const ROOT = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = nodePath.join(ROOT, 'cli', 'cli.mjs');

function readPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(nodePath.join(ROOT, 'package.json'), 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}
const PKG_VERSION = readPackageVersion();

// ---------- protocol constants ----------
const SUPPORTED_VERSIONS = ['2025-06-18', '2024-11-05'];
const DEFAULT_VERSION = '2025-06-18';
const SERVER_NAME = 'novacut-studio';

function envInt(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
const TIMEOUT_MS = envInt('NOVACUT_MCP_TIMEOUT_MS', 120000);          // default per call
const EXPORT_TIMEOUT_MS = envInt('NOVACUT_MCP_EXPORT_TIMEOUT_MS', 30 * 60 * 1000); // export = real render

function log(...parts) {
  try { process.stderr.write('[mcp] ' + parts.map(String).join(' ') + '\n'); } catch { /* stderr gone */ }
}

// ---------- JSON-RPC plumbing ----------
class RpcError extends Error {
  constructor(code, message, data) {
    super(message);
    this.rpcCode = code;
    this.data = data;
  }
}

let shuttingDown = false;
const runningChildren = new Set();

function send(msg) {
  if (shuttingDown) return;
  try {
    process.stdout.write(JSON.stringify(msg) + '\n');
  } catch {
    shutdown(0);
  }
}

function sendResult(id, result) { send({ jsonrpc: '2.0', id, result }); }
function sendError(id, code, message, data) {
  send({ jsonrpc: '2.0', id, error: data === undefined ? { code, message } : { code, message, data } });
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of runningChildren) {
    try { child.kill('SIGKILL'); } catch { /* already gone */ }
  }
  runningChildren.clear();
  process.exitCode = code;
  // Let pending stdout frames flush, then exit.
  setTimeout(() => process.exit(code), 50).unref();
}

// ---------- tool result helpers ----------
function textResult(obj) {
  return { content: [{ type: 'text', text: JSON.stringify(obj) }] };
}
function errorResult(obj) {
  return { content: [{ type: 'text', text: JSON.stringify(obj) }], isError: true };
}

// ---------- schema validation (hand-rolled, JSON-Schema subset) ----------
// Supported property spec keys: type (string|number|integer|boolean|array),
// items {type}, enum, minimum, maximum, exclusiveMinimum, exclusiveMaximum,
// minItems. Object level: properties, required, additionalProperties:false.
// Number properties also accept finite numeric STRINGS (coerced to Number),
// because LLM clients frequently stringify numerics; everything else is strict.

function rangeCheck(name, n, spec) {
  if (spec.minimum !== undefined && !(n >= spec.minimum)) {
    return { error: `"${name}" must be >= ${spec.minimum} (got ${n})` };
  }
  if (spec.maximum !== undefined && !(n <= spec.maximum)) {
    return { error: `"${name}" must be <= ${spec.maximum} (got ${n})` };
  }
  if (spec.exclusiveMinimum !== undefined && !(n > spec.exclusiveMinimum)) {
    return { error: `"${name}" must be > ${spec.exclusiveMinimum} (got ${n})` };
  }
  if (spec.exclusiveMaximum !== undefined && !(n < spec.exclusiveMaximum)) {
    return { error: `"${name}" must be < ${spec.exclusiveMaximum} (got ${n})` };
  }
  return { value: n };
}

function checkValue(name, v, spec) {
  switch (spec.type) {
    case 'string': {
      if (typeof v !== 'string') return { error: `"${name}" must be a string` };
      if (spec.enum && !spec.enum.includes(v)) {
        return { error: `"${name}" must be one of: ${spec.enum.join(', ')} (got "${v}")` };
      }
      return { value: v };
    }
    case 'boolean':
      return typeof v === 'boolean' ? { value: v } : { error: `"${name}" must be a boolean` };
    case 'number': {
      let n = v;
      if (typeof n === 'string' && n.trim() !== '' && Number.isFinite(Number(n))) n = Number(n);
      if (typeof n !== 'number' || !Number.isFinite(n)) return { error: `"${name}" must be a number` };
      return rangeCheck(name, n, spec);
    }
    case 'integer': {
      let n = v;
      if (typeof n === 'string' && n.trim() !== '' && Number.isFinite(Number(n))) n = Number(n);
      if (typeof n !== 'number' || !Number.isInteger(n)) return { error: `"${name}" must be an integer` };
      return rangeCheck(name, n, spec);
    }
    case 'array': {
      if (!Array.isArray(v)) return { error: `"${name}" must be an array of ${spec.items ? spec.items.type : 'string'}s` };
      if (spec.minItems !== undefined && v.length < spec.minItems) {
        return { error: `"${name}" needs at least ${spec.minItems} item(s) (got ${v.length})` };
      }
      const itemSpec = spec.items || { type: 'string' };
      const items = [];
      for (let i = 0; i < v.length; i++) {
        const r = checkValue(`${name}[${i}]`, v[i], itemSpec);
        if (r.error) return r;
        items.push(r.value);
      }
      return { value: items };
    }
    default:
      return { value: v };
  }
}

function validateToolArgs(tool, args) {
  const schema = tool.inputSchema;
  const errors = [];
  for (const key of Object.keys(args)) {
    if (!schema.properties || !(key in schema.properties)) {
      errors.push(`unknown argument "${key}"`);
    }
  }
  for (const req of schema.required || []) {
    if (args[req] === undefined) errors.push(`missing required argument "${req}"`);
  }
  const value = {};
  for (const [key, spec] of Object.entries(schema.properties || {})) {
    if (!(key in args)) continue;
    const r = checkValue(key, args[key], spec);
    if (r.error) errors.push(r.error);
    else value[key] = r.value;
  }
  if (errors.length) return { error: errors.join('; ') };
  if (typeof tool.check === 'function') {
    const extra = tool.check(value);
    if (extra) return { error: extra };
  }
  return { value };
}

// ---------- tool catalogue ----------
// Each tool: name, description, CLI command, inputSchema (the single source
// of truth for validation), flags map (property -> [cliFlag, kind]) where kind
// is 'str' (--flag value), 'num' (--flag <number>), 'bool' (--flag true|false),
// 'bare' (flag present only when true, e.g. --dry-run), 'join' (array joined
// with commas, e.g. --files a,b,c). 'longRunning' raises the timeout to
// EXPORT_TIMEOUT_MS. 'check' adds tool-specific cross-field validation.

const projectProp = { type: 'string', description: 'Path to the .ncproj project file.' };
const mediaProp = { type: 'string', description: 'Media reference: exact media id, file name, or unique base name.' };

const TOOLS = [
  {
    name: 'help',
    description: 'NovaCut CLI help: usage line, every command, example invocations and notes. No arguments.',
    command: 'help',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    flags: {}
  },
  {
    name: 'new',
    description: 'Create a new empty NovaCut project (.ncproj) at the given path. Modifying commands auto-save unless noSave is true.',
    command: 'new',
    inputSchema: {
      type: 'object',
      properties: {
        out: { type: 'string', description: 'Path of the new .ncproj file to create.' },
        noSave: { type: 'boolean', description: 'Skip writing the file (dry preview); default false.' }
      },
      required: ['out'],
      additionalProperties: false
    },
    flags: { out: ['--out', 'str'], noSave: ['--no-save', 'bare'] }
  },
  {
    name: 'status',
    description: 'Read-only project summary: name, width, height, fps, duration, tracks with clips, media list, subtitles, preset, markers, brand, mix, beats, warnings.',
    command: 'status',
    inputSchema: { type: 'object', properties: { project: projectProp }, required: ['project'], additionalProperties: false },
    flags: { project: ['--project', 'str'] }
  },
  {
    name: 'validate',
    description: 'Validate a project file: { valid, errors[], warnings[] }. Exits 0 whenever the file is readable - inspect data.valid; repairs are reported as warnings.',
    command: 'validate',
    inputSchema: { type: 'object', properties: { project: projectProp }, required: ['project'], additionalProperties: false },
    flags: { project: ['--project', 'str'] }
  },
  {
    name: 'import',
    description: 'Import local media files into the project. Paths are resolved to absolute local paths; unreachable/unsupported files are reported under data.skipped.',
    command: 'import',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        files: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Absolute local file paths to import (video, audio or image).' }
      },
      required: ['project', 'files'],
      additionalProperties: false
    },
    flags: { project: ['--project', 'str'], files: ['--files', 'join'] }
  },
  {
    name: 'add',
    description: 'Add a media item as a clip on the timeline. Overlapping clips are reconciled into transitions automatically.',
    command: 'add',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        media: mediaProp,
        at: { type: 'number', minimum: 0, maximum: 1e7, description: 'Timeline start position in seconds.' },
        track: { type: 'string', description: 'Target track: "video", "audio", "first", or a track id. Default: auto-pick by media kind.' }
      },
      required: ['project', 'media', 'at'],
      additionalProperties: false
    },
    flags: { project: ['--project', 'str'], media: ['--media', 'str'], at: ['--at', 'num'], track: ['--track', 'str'] }
  },
  {
    name: 'preset',
    description: 'Set the project format preset (rescales titles/captions/watermark margins) or an explicit width/height/fps. list:true returns the preset + export-target catalogue (project is then ignored).',
    command: 'preset',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        name: { type: 'string', description: 'Preset id, e.g. youtube | shorts | square | portrait | landscape720 (see preset list).' },
        width: { type: 'number', exclusiveMinimum: 0, description: 'Explicit frame width in pixels (alternative to name).' },
        height: { type: 'number', exclusiveMinimum: 0, description: 'Explicit frame height in pixels.' },
        fps: { type: 'number', exclusiveMinimum: 0, description: 'Frames per second.' },
        list: { type: 'boolean', description: 'Return { presets[], targets[] } instead of changing the project.' }
      },
      required: ['project'],
      additionalProperties: false
    },
    flags: {
      project: ['--project', 'str'], name: ['--name', 'str'],
      width: ['--width', 'num'], height: ['--height', 'num'], fps: ['--fps', 'num'],
      list: ['--list', 'bare']
    }
  },
  {
    name: 'marker',
    description: 'Timeline markers. Exactly one mode: add (seconds + optional label), rename (id + new label), remove (id), or clear. With no mode, lists the current markers.',
    command: 'marker',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        add: { type: 'number', minimum: 0, maximum: 1e7, description: 'Add a marker at this timeline second.' },
        label: { type: 'string', description: 'Marker label (for add/rename).' },
        rename: { type: 'string', description: 'Marker id to relabel.' },
        remove: { type: 'string', description: 'Marker id to remove.' },
        clear: { type: 'boolean', description: 'Remove all markers.' }
      },
      required: ['project'],
      additionalProperties: false
    },
    flags: {
      project: ['--project', 'str'], add: ['--add', 'num'], label: ['--label', 'str'],
      rename: ['--rename', 'str'], remove: ['--remove', 'str'], clear: ['--clear', 'bare']
    }
  },
  {
    name: 'brand',
    description: 'Brand watermark settings. At least one of on/media/corner/scale/margin/opacity is required. Setting media (an image) turns the watermark on; "none" clears it.',
    command: 'brand',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        on: { type: 'boolean', description: 'Show/hide the watermark.' },
        media: { type: 'string', description: 'Image media reference (name/id) or "none".' },
        corner: { type: 'string', description: 'Position: tl | tc | tr | ml | mr | bl | bc | br.' },
        scale: { type: 'number', minimum: 0, maximum: 1, description: 'Watermark scale 0..1 (clamped 0.01..1 by the CLI).' },
        opacity: { type: 'number', minimum: 0, maximum: 1, description: 'Watermark opacity 0..1.' },
        margin: { type: 'number', minimum: 0, description: 'Margin from the frame edge in pixels.' }
      },
      required: ['project'],
      additionalProperties: false
    },
    flags: {
      project: ['--project', 'str'], on: ['--on', 'bool'], media: ['--media', 'str'],
      corner: ['--corner', 'str'], scale: ['--scale', 'num'], opacity: ['--opacity', 'num'],
      margin: ['--margin', 'num']
    }
  },
  {
    name: 'mix',
    description: 'Audio mix / finishing settings. At least one flag is required. music/voice gains may reach 2 (the CLI clamps 0..2).',
    command: 'mix',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        ducking: { type: 'boolean', description: 'Duck music under voice.' },
        loudnorm: { type: 'boolean', description: 'Apply EBU loudness normalization.' },
        music: { type: 'number', minimum: 0, maximum: 2, description: 'Music gain 0..2.' },
        voice: { type: 'number', minimum: 0, maximum: 2, description: 'Voice gain 0..2.' },
        noiseRemove: { type: 'boolean', description: 'FFmpeg afftdn denoise on every audio track.' },
        voicePreset: { type: 'string', description: 'Voice finishing chain: podcast | punchy | asmr | none (none clears).' }
      },
      required: ['project'],
      additionalProperties: false
    },
    flags: {
      project: ['--project', 'str'], ducking: ['--ducking', 'bool'], loudnorm: ['--loudnorm', 'bool'],
      music: ['--music', 'num'], voice: ['--voice', 'num'],
      noiseRemove: ['--noise-remove', 'bool'], voicePreset: ['--voice-preset', 'str']
    }
  },
  {
    name: 'silence',
    description: 'Read-only FFmpeg silencedetect analysis of one media file. Times are source seconds. Never writes the project.',
    command: 'silence',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        media: mediaProp,
        thresholdDb: { type: 'number', description: 'Silence threshold in dB (default -35).' },
        minSilence: { type: 'number', exclusiveMinimum: 0, description: 'Minimum silence duration in seconds to report (default 0.5).' },
        presets: { type: 'string', enum: ['talkinghead', 'vlog', 'podcast'], description: 'Sensitivity preset (talkinghead -25 dB/0.35 s, vlog -35 dB/0.5 s default, podcast -45 dB/0.8 s); explicit thresholdDb/minSilence override it.' }
      },
      required: ['project', 'media'],
      additionalProperties: false
    },
    flags: {
      project: ['--project', 'str'], media: ['--media', 'str'],
      thresholdDb: ['--threshold-db', 'num'], minSilence: ['--min-silence', 'num'],
      presets: ['--presets', 'str']
    }
  },
  {
    name: 'autocut',
    description: 'Talking-head cleanup: detect silences in every clip media, plan ripple trims (cut clips become contiguous fragments) and apply them. dryRun:true previews the plan without writing. Uses FFmpeg.',
    command: 'autocut',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        track: { type: 'string', description: 'Restrict to one track: id, name or kind (default: every unlocked track).' },
        thresholdDb: { type: 'number', description: 'Silence threshold in dB.' },
        minSilence: { type: 'number', exclusiveMinimum: 0, description: 'Minimum silence seconds to cut.' },
        pad: { type: 'number', minimum: 0, description: 'Seconds of audio to keep around each cut.' },
        maxCut: { type: 'number', exclusiveMinimum: 0, description: 'Maximum seconds removed per clip.' },
        presets: { type: 'string', enum: ['talkinghead', 'vlog', 'podcast'], description: 'Sensitivity preset (flag > preset > default).' },
        list: { type: 'boolean', description: 'Preview the review list (one entry per planned cut) without applying or saving.' },
        dryRun: { type: 'boolean', description: 'Preview the plan; never write the project.' },
        noSave: { type: 'boolean', description: 'Skip saving even when not a dry run.' }
      },
      required: ['project'],
      additionalProperties: false
    },
    flags: {
      project: ['--project', 'str'], track: ['--track', 'str'],
      thresholdDb: ['--threshold-db', 'num'], minSilence: ['--min-silence', 'num'],
      pad: ['--pad', 'num'], maxCut: ['--max-cut', 'num'],
      presets: ['--presets', 'str'], list: ['--list', 'bare'],
      dryRun: ['--dry-run', 'bare'], noSave: ['--no-save', 'bare']
    }
  },
  {
    name: 'transcript-clean',
    description: 'Text-based transcript cleanup (Sprint 21A): build the transcript model from the caption cues, detect filler words and long pauses, and cut them out of the timeline like autocut cuts silences. FFmpeg-free. Needs subtitle cues with words (exit 2 otherwise); locked tracks stay untouched. dryRun:true previews the plan without writing.',
    command: 'transcript-clean',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        fillers: { type: 'string', description: '"en,zh" language ids or a csv list of literal filler words (default: both built-in lists).' },
        minPause: { type: 'number', minimum: 0, description: 'Flag same-cue silence gaps >= S seconds as pause candidates (default 0.4).' },
        pad: { type: 'number', minimum: 0, description: 'Seconds of audio kept around each cut (default 0.05).' },
        dryRun: { type: 'boolean', description: 'Preview the plan; never write the project.' },
        noSave: { type: 'boolean', description: 'Skip saving even when not a dry run.' }
      },
      required: ['project'],
      additionalProperties: false
    },
    flags: {
      project: ['--project', 'str'], fillers: ['--fillers', 'str'],
      minPause: ['--min-pause', 'num'], pad: ['--pad', 'num'],
      dryRun: ['--dry-run', 'bare'], noSave: ['--no-save', 'bare']
    }
  },
  {
    name: 'scenes',
    description: 'Read-only scene-change detection over one media file (FFmpeg select scene scoring). time is source seconds; score may be null on FFmpeg builds without scene scores.',
    command: 'scenes',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        media: mediaProp,
        threshold: { type: 'number', minimum: 0, maximum: 1, description: 'Scene-change threshold 0..1 (default 0.35).' }
      },
      required: ['project', 'media'],
      additionalProperties: false
    },
    flags: { project: ['--project', 'str'], media: ['--media', 'str'], threshold: ['--threshold', 'num'] }
  },
  {
    name: 'montage',
    description: 'Build a new video track of shots from media (optionally cut exactly on the cached beat grid) and drop a music bed underneath.',
    command: 'montage',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        media: { type: 'array', items: { type: 'string' }, description: 'Video/photo media references to cut shots from. Default: every non-audio media item.' },
        shot: { type: 'number', exclusiveMinimum: 0, description: 'Seconds per shot (default 2).' },
        transition: { type: 'string', description: 'Transition type between shots (default fade; one of the 16 supported types).' },
        transitionDuration: { type: 'number', minimum: 0, description: 'Transition duration in seconds (default 0.35).' },
        beat: { type: 'boolean', description: 'Cut exactly on the cached beat grid (requires beats detection first).' },
        music: { type: 'string', description: 'Audio media reference for the music bed.' },
        duration: { type: 'number', description: 'Target total seconds. Default: music length, otherwise one pass over the clips.' },
        trackName: { type: 'string', description: 'Name for the new video track (max 120 chars).' }
      },
      required: ['project'],
      additionalProperties: false
    },
    flags: {
      project: ['--project', 'str'], media: ['--media', 'join'], shot: ['--shot', 'num'],
      transition: ['--transition', 'str'], transitionDuration: ['--transition-duration', 'num'],
      beat: ['--beat', 'bare'], music: ['--music', 'str'], duration: ['--duration', 'num'],
      trackName: ['--track-name', 'str']
    }
  },
  {
    name: 'shorts',
    description: 'Highlight scoring (markers, scene density, beat alignment, silence penalties) planning non-overlapping Shorts. Fast + FFmpeg-free by default; scenes/silences true re-run detection. materialize:true applies each planned short to the project as its own new 9:16 reframe video track (fit: blur|cover overrides the default); exportQueue:true emits per-short export job specs in data.jobs (queue execution stays GUI-side). Plain planning never writes the project; --out writes the plan JSON.',
    command: 'shorts',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        count: { type: 'integer', minimum: 1, maximum: 64, description: 'Number of shorts to plan (default 3).' },
        targetSec: { type: 'number', exclusiveMinimum: 0, description: 'Target short length in seconds (default 50).' },
        minSec: { type: 'number', minimum: 0, description: 'Minimum short length in seconds (default 15).' },
        maxSec: { type: 'number', exclusiveMinimum: 0, description: 'Maximum short length in seconds (default 90).' },
        scenes: { type: 'boolean', description: 'Re-run FFmpeg scene detection per clip media (default false = use project cache).' },
        silences: { type: 'boolean', description: 'Re-run FFmpeg silence detection per clip media (default false).' },
        materialize: { type: 'boolean', description: 'Apply each planned short as its own new 9:16 reframe video track (Sprint 24A pipeline). Saves unless noSave/dryRun.' },
        exportQueue: { type: 'boolean', description: 'Emit per-short export job specs into data.jobs (the GUI export queue owns actual rendering).' },
        fit: { type: 'string', description: 'Reframe fit override for materialized clips: blur | cover (default: blur when the project aspect differs from 1080x1920).' },
        dryRun: { type: 'boolean', description: 'Preview; never write the project (with materialize, previews the counts only).' },
        noSave: { type: 'boolean', description: 'Skip saving even when not a dry run.' },
        out: { type: 'string', description: 'Write the plan JSON here (path must end in .json).' }
      },
      required: ['project'],
      additionalProperties: false
    },
    flags: {
      project: ['--project', 'str'], count: ['--count', 'num'], targetSec: ['--target-sec', 'num'],
      minSec: ['--min-sec', 'num'], maxSec: ['--max-sec', 'num'],
      scenes: ['--scenes', 'bare'], silences: ['--silences', 'bare'],
      materialize: ['--materialize', 'bare'], exportQueue: ['--export-queue', 'bare'],
      fit: ['--fit', 'str'], dryRun: ['--dry-run', 'bare'], noSave: ['--no-save', 'bare'],
      out: ['--out', 'str']
    }
  },
  {
    name: 'export',
    description: 'RENDER the project to a final video/audio file. This is a REAL, potentially minutes-long render - there is no dry run. Streams progress (forwarded as MCP progress notifications when the client supplies _meta.progressToken). Batch targets write one extra file per size (out.<targetId>.mp4).',
    command: 'export',
    longRunning: true,
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        out: { type: 'string', description: 'Output file path (e.g. C:\\edit\\promo.mp4).' },
        format: { type: 'string', description: 'Container/codec: mp4 | mov | webm | mp3 | wav (default mp4).' },
        quality: { type: 'string', description: 'high | medium | low (default medium).' },
        targets: { type: 'array', items: { type: 'string' }, description: 'Extra export target ids, e.g. ["youtube","shorts","square"]; each writes out.<targetId>.mp4.' },
        width: { type: 'number', exclusiveMinimum: 0, description: 'Override render width.' },
        height: { type: 'number', exclusiveMinimum: 0, description: 'Override render height.' },
        fps: { type: 'number', exclusiveMinimum: 0, description: 'Override render fps.' },
        loudnorm: { type: 'boolean', description: 'Override the project loudnorm setting for this render.' },
        ducking: { type: 'boolean', description: 'Override the project ducking setting for this render.' },
        fit: { type: 'string', description: 'Fit mode when aspect changes: contain | cover | blur | stretch.' }
      },
      required: ['project', 'out'],
      additionalProperties: false
    },
    flags: {
      project: ['--project', 'str'], out: ['--out', 'str'], format: ['--format', 'str'],
      quality: ['--quality', 'str'], targets: ['--targets', 'join'],
      width: ['--width', 'num'], height: ['--height', 'num'], fps: ['--fps', 'num'],
      loudnorm: ['--loudnorm', 'bool'], ducking: ['--ducking', 'bool'], fit: ['--fit', 'str']
    }
  },
  {
    name: 'recipe',
    description: 'Automation recipes (.ncrecipe JSON, Sprint 16-A). Modes (exactly one): list (built-in packs + schema), check (validate one recipe file), run (replay a recipe on a project; dryRun previews against a throwaway copy).',
    command: 'recipe',
    inputSchema: {
      type: 'object',
      properties: {
        list: { type: 'boolean', description: 'List built-in recipes + the .ncrecipe schema.' },
        check: { type: 'string', description: 'Validate this .ncrecipe file (STRICT: any validation error fails, exit 2).' },
        run: { type: 'string', description: 'Replay this .ncrecipe file on the project (fail-fast; earlier steps stay applied).' },
        project: projectProp,
        dryRun: { type: 'boolean', description: 'Preview the run against a throwaway copy; never write the project.' },
        noSave: { type: 'boolean', description: 'Alias for preview mode (same effect as dryRun).' }
      },
      required: [],
      additionalProperties: false
    },
    flags: {
      list: ['--list', 'bare'], check: ['--check', 'str'], run: ['--run', 'str'],
      project: ['--project', 'str'], dryRun: ['--dry-run', 'bare'], noSave: ['--no-save', 'bare']
    },
    check(args) {
      const modes = ['list', 'check', 'run'].filter(k => args[k] !== undefined);
      if (modes.length === 0) return 'recipe needs one of "list", "check" (recipe file) or "run" (recipe file)';
      if (modes.length > 1) return `recipe accepts only one mode at a time (got ${modes.join(', ')})`;
      if (args.run !== undefined && args.project === undefined) return 'recipe run requires "project"';
      return null;
    }
  },
  {
    name: 'feedback-import',
    description: 'Ingest a Review & Feedback Lite file (JSON, format "novacut-review", version 1): comments are clamped to the timeline and attached twice - as jump markers labelled with the author/text AND as full-fidelity project.comments entries (deduped on re-import, skipped duplicates counted in data.commentsSkipped). dryRun previews without writing.',
    command: 'feedback-import',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        file: { type: 'string', description: 'Path to the review .json file ({format:"novacut-review",version:1,comments:[{time,author,text}],annotations:[]}).' },
        dryRun: { type: 'boolean', description: 'Preview without writing the project.' },
        noSave: { type: 'boolean', description: 'Skip saving (same effect as dryRun).' }
      },
      required: ['project', 'file'],
      additionalProperties: false
    },
    flags: {
      project: ['--project', 'str'], file: ['--file', 'str'],
      dryRun: ['--dry-run', 'bare'], noSave: ['--no-save', 'bare']
    }
  },
  {
    name: 'covers',
    description: 'Build cover/thumbnail plans with the Cover Studio engine - pure, deterministic and PROJECT-FREE (no project argument): a cover plan JSON (template layout blocks + safe zone + export filename), or a deterministic A/B variant set with variants (1..5). Covers are DELIVERABLES, not project state: nothing is ever written. template: bold-banner|face-circle|arrow-callout|split-compare|big-number; size: youtube|shorts|igSquare|igPortrait; palette: candy|mint|sunset|ocean|grape|midnight or a {from,to,accent,ink} JSON object.',
    command: 'covers',
    inputSchema: {
      type: 'object',
      properties: {
        template: { type: 'string', description: 'Cover template: bold-banner | face-circle | arrow-callout | split-compare | big-number (default bold-banner).' },
        size: { type: 'string', description: 'Platform size: youtube (1280x720) | shorts (1080x1920) | igSquare (1080x1080) | igPortrait (1080x1350). Default youtube.' },
        headline: { type: 'string', description: 'Headline text (engine caps at 60 code points).' },
        subtext: { type: 'string', description: 'Supporting line (engine caps at 48 code points).' },
        number: { type: 'string', description: 'big-number numeral (digits/%/./+; the engine sanitizes + caps it).' },
        palette: { type: 'string', description: 'Brand palette id (candy|mint|sunset|ocean|grape|midnight) or a {"from","to","accent","ink"} JSON object.' },
        variant: { type: 'integer', minimum: 0, description: 'Single-plan A/B variant index: odd -> mirrored layout + accent bar above.' },
        variants: { type: 'integer', minimum: 1, maximum: 5, description: 'Emit a deterministic A/B variant set of this many plans instead of one.' },
        before: { type: 'string', description: 'split-compare left panel label.' },
        after: { type: 'string', description: 'split-compare right panel label.' },
        caption: { type: 'string', description: 'big-number caption line.' }
      },
      required: [],
      additionalProperties: false
    },
    flags: {
      template: ['--template', 'str'], size: ['--size', 'str'],
      headline: ['--headline', 'str'], subtext: ['--subtext', 'str'],
      number: ['--number', 'str'], palette: ['--palette', 'str'],
      variant: ['--variant', 'num'], variants: ['--variants', 'num'],
      before: ['--before', 'str'], after: ['--after', 'str'], caption: ['--caption', 'str']
    }
  },
  // ---- Sprint 93-C (task-158): the action plane - library + interchange.
  // Additive: the legacy 20 entries above stay byte-stable; these four ride
  // the new CLI `library`/`bundle` commands (the S93-A pattern). The mode
  // flags ride tool.fixedFlags (the CLI commands are multi-mode; each tool
  // pins its mode). Annotations: library-list/bundle-export are READ-ONLY
  // (the export writes ONLY its --out deliverable - never a project or an
  // existing library; the covers deliverable precedent), library-apply
  // mutates a project and bundle-import writes library files -> destructive.
  {
    name: 'library-list',
    description: 'List the entries of one NovaCut library engine (Sprint 93-C library surface). engine: looks | luts | textTemplates | textPresets | gradeRecipes | chains | recipes | templates | presets. The six creator-data engines (looks/luts/textTemplates/textPresets/gradeRecipes/chains) read their GUI userData library file from libraryDir (--library-dir / NOVACUT_LIBRARY_DIR; the CLI never guesses - a missing dir or file is a usage error). templates/presets/recipes are engine-owned catalogs (no file; data.source "engine-catalog"). READ-ONLY: nothing is ever written. data { engine, source, dir?, file?, entries[], count, warnings[] }.',
    command: 'library',
    fixedFlags: ['--list'],
    inputSchema: {
      type: 'object',
      properties: {
        engine: {
          type: 'string',
          enum: ['looks', 'luts', 'textTemplates', 'textPresets', 'gradeRecipes', 'chains', 'recipes', 'templates', 'presets'],
          description: 'Library engine id (the nine engines).'
        },
        libraryDir: { type: 'string', description: 'Directory holding the GUI library files (looks.json, luts.json, ...). Required for the six file engines; defaults to NOVACUT_LIBRARY_DIR when absent.' }
      },
      required: ['engine'],
      additionalProperties: false
    },
    flags: { engine: ['--engine', 'str'], libraryDir: ['--library-dir', 'str'] }
  },
  {
    name: 'library-apply',
    description: 'Apply one library entry to a project (Sprint 93-C action plane). Per-engine support matrix (honest - the CLI never fakes an apply): looks/luts/textTemplates/textPresets/gradeRecipes ride the engines\' group-apply functions through the mutateProject discipline (clip.color / clip.title / per-cue stylePatch); chains compose via chainToPatch and replay through the recipe execution path (the GUI\'s CHAIN_UNSUPPORTED_OPS boundary refuses whole chains carrying autocut/filler-clean/shorts-materialize/cover-generate/broll-suggest); recipes replay the built-in packs; presets applies a caption style as the project-level subtitleStyle patch. templates REFUSES (engine-owned placement-plan references; no headless project-apply semantics). targets: clip ids (default: every clip on unlocked tracks; locked tracks stay untouched with a warning). dryRun previews without writing. Mutates the project unless dryRun/noSave.',
    command: 'library',
    fixedFlags: ['--apply'],
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        engine: {
          type: 'string',
          enum: ['looks', 'luts', 'textTemplates', 'textPresets', 'gradeRecipes', 'chains', 'recipes', 'templates', 'presets'],
          description: 'Library engine id.'
        },
        entry: { type: 'string', description: 'Entry id (chains: the chain name; recipes: the built-in pack id) or the entry name/label.' },
        targets: { type: 'array', items: { type: 'string' }, description: 'Clip ids to apply to (default: every clip on unlocked tracks).' },
        libraryDir: { type: 'string', description: 'Directory holding the GUI library files. Required for the six file engines; defaults to NOVACUT_LIBRARY_DIR when absent.' },
        dryRun: { type: 'boolean', description: 'Preview the apply; never write the project.' },
        noSave: { type: 'boolean', description: 'Skip saving even when not a dry run.' }
      },
      required: ['project', 'engine', 'entry'],
      additionalProperties: false
    },
    flags: {
      project: ['--project', 'str'], engine: ['--engine', 'str'], entry: ['--entry', 'str'],
      targets: ['--targets', 'join'], libraryDir: ['--library-dir', 'str'],
      dryRun: ['--dry-run', 'bare'], noSave: ['--no-save', 'bare']
    }
  },
  {
    name: 'bundle-export',
    description: 'Export the creator-data libraries from libraryDir into ONE interchange bundle file (Sprint 93-C, riding presetio.js: per-entry validation on the way out + the accept/reject report; the no-local-paths rule refuses machine-specific paths with a reason). Engines: the six file engines (looks/luts/textTemplates/textPresets/gradeRecipes/chains); engines restricts; a missing library file is skipped WITH a warning, a corrupt file is a usage error. Writes ONLY the --out deliverable (atomic) - never a project or an existing library (read-only worst-mode annotation). data { out, libraryDir, engines[], manifest, report { ok, accepted, rejected[], warnings[] } }.',
    command: 'bundle',
    fixedFlags: ['--export'],
    inputSchema: {
      type: 'object',
      properties: {
        out: { type: 'string', description: 'Path of the bundle JSON file to write (novacut-preset-bundle v1).' },
        libraryDir: { type: 'string', description: 'Directory holding the GUI library files. Required; defaults to NOVACUT_LIBRARY_DIR when absent.' },
        engines: { type: 'array', items: { type: 'string' }, description: 'Restrict to these engine ids (default: all six file engines).' },
        creator: { type: 'string', description: 'Optional honest share-manifest creator label (no telemetry).' }
      },
      required: ['out'],
      additionalProperties: false
    },
    flags: {
      out: ['--out', 'str'], libraryDir: ['--library-dir', 'str'],
      engines: ['--engines', 'join'], creator: ['--creator', 'str']
    }
  },
  {
    name: 'bundle-import',
    description: 'Import an interchange bundle file (Sprint 93-C, riding presetio.js validatePresetBundle: per-entry validation through each engine\'s own normalizer, never half-loaded, the rejection report never silent). DEFAULT mode is the REPORT (data.report { ok, errors, warnings, accepted[], rejected[] } - nothing is written; structural breakage is a usage error). apply:true LANDS the accepted entries into the libraryDir library files - all-or-nothing per engine (existing identities are skipped + reported, re-imports never overwrite; every serialization is pre-computed before the first write). Engine-owned catalog engines (templates/presets/recipes) carry reference entries - reported under data.notLanded with a precise reason. Writes library files when apply:true (destructive).',
    command: 'bundle',
    fixedFlags: ['--import'],
    inputSchema: {
      type: 'object',
      properties: {
        in: { type: 'string', description: 'Path of the bundle JSON file to read.' },
        libraryDir: { type: 'string', description: 'Directory the accepted entries land in (required with apply:true; defaults to NOVACUT_LIBRARY_DIR when absent).' },
        apply: { type: 'boolean', description: 'Land the accepted entries into the library files (default false = report only).' }
      },
      required: ['in'],
      additionalProperties: false
    },
    flags: { in: ['--in', 'str'], libraryDir: ['--library-dir', 'str'], apply: ['--apply', 'bare'] }
  }
];

const TOOL_BY_NAME = new Map(TOOLS.map(t => [t.name, t]));

// ---------- S93-A: spec annotations (N53, MCP 2025-06-18) ----------
// title + ToolAnnotations, derived once from the catalogue (never per-call).
// READ_ONLY_TOOLS = tools whose EVERY mode only reads state; everything else
// has at least one mutating mode and gets the worst-mode annotation (see the
// header). bundle-export writes its --out bundle file, so it is NOT read-only
// under the spec's environment semantics (it is admitted by an explicit ask).
const READ_ONLY_TOOLS = new Set(['help', 'status', 'validate', 'silence', 'scenes', 'covers', 'library-list']);
const TOOL_TITLES = {
  help: 'CLI help',
  new: 'New project',
  status: 'Project status',
  validate: 'Validate project',
  import: 'Import media',
  add: 'Add clip',
  preset: 'Format preset',
  marker: 'Timeline markers',
  brand: 'Brand watermark',
  mix: 'Audio mix',
  silence: 'Silence analysis',
  autocut: 'Auto-cut silences',
  'transcript-clean': 'Transcript cleanup',
  scenes: 'Scene detection',
  montage: 'Montage builder',
  shorts: 'Shorts planner',
  export: 'Export render',
  recipe: 'Automation recipe',
  'feedback-import': 'Import review feedback',
  covers: 'Cover plans',
  'library-list': 'Library listing',
  'library-apply': 'Apply library entry',
  'bundle-export': 'Export preset bundle',
  'bundle-import': 'Import preset bundle'
};
for (const tool of TOOLS) {
  tool.title = TOOL_TITLES[tool.name] || tool.name;
  const readOnly = READ_ONLY_TOOLS.has(tool.name);
  tool.annotations = { readOnlyHint: readOnly, destructiveHint: !readOnly, openWorldHint: false };
}

function publicTool(tool) {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    title: tool.title,
    annotations: tool.annotations
  };
}

// ---------- argv building ----------
// tool.fixedFlags (S93-C, additive): fixed CLI flags a tool ALWAYS passes -
// the library/bundle tools ride the multi-mode `library`/`bundle` CLI commands
// and pin their mode (--list/--apply/--export/--import) this way. Legacy tools
// carry no fixedFlags, so their argv is byte-identical to the S93-A contract.
function buildFlags(tool, args) {
  const flags = [];
  const map = tool.flags || {};
  // Iterate the schema's property order so flag order is deterministic.
  for (const key of Object.keys(tool.inputSchema.properties || {})) {
    if (!(key in args)) continue;
    const entry = map[key];
    if (!entry) continue;
    const [flag, kind] = entry;
    const v = args[key];
    if (kind === 'bare') {
      if (v === true) flags.push(flag);
      continue;
    }
    if (v === undefined || v === null) continue;
    if (kind === 'join') { flags.push(flag, v.join(',')); continue; }
    if (kind === 'bool') { flags.push(flag, v ? 'true' : 'false'); continue; }
    flags.push(flag, String(v)); // 'str' and 'num'
  }
  return flags;
}

// ---------- CLI stdout parsing (defensive) ----------
// The CLI contract is exactly one JSON object on stdout. Parse it strictly
// first; if that fails, scan lines and keep the first object that looks like
// a CLI envelope (trailing noise is ignored).
function parseCliStdout(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;
  try {
    const o = JSON.parse(text);
    if (o && typeof o === 'object' && !Array.isArray(o)) return o;
  } catch { /* fall through to line scan */ }
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      const o = JSON.parse(t);
      if (o && typeof o === 'object' && !Array.isArray(o) && o.ok !== undefined) return o;
    } catch { /* keep scanning */ }
  }
  return null;
}

// ---------- CLI execution ----------
function runCliTool(tool, args, params) {
  const flags = buildFlags(tool, args);
  const timeoutMs = tool.longRunning ? EXPORT_TIMEOUT_MS : TIMEOUT_MS;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(process.execPath, [CLI_PATH, tool.command, ...(tool.fixedFlags || []), ...flags], {
        cwd: ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: process.env
      });
    } catch (e) {
      resolve(errorResult({
        ok: false, command: tool.command,
        error: `failed to start CLI: ${(e && e.message) || e}`,
        errorKind: 'spawn'
      }));
      return;
    }
    runningChildren.add(child);

    let stdout = '';
    let stderr = '';
    let stderrBuf = '';
    let settled = false;
    let timedOut = false;
    const progressToken = params && params._meta && params._meta.progressToken;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      runningChildren.delete(child);
      resolve(result);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      log(`tool "${tool.name}" timed out after ${timeoutMs}ms; killing the CLI child`);
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => { stdout += d; });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => {
      stderr += d;
      stderrBuf += d;
      let idx;
      while ((idx = stderrBuf.indexOf('\n')) >= 0) {
        const line = stderrBuf.slice(0, idx);
        stderrBuf = stderrBuf.slice(idx + 1);
        // Forward CLI progress lines as MCP notifications when the client opted in.
        if (progressToken === undefined || progressToken === null) continue;
        const t = line.trim();
        if (!t) continue;
        let o;
        try { o = JSON.parse(t); } catch { continue; }
        if (o && o.type === 'progress' && typeof o.pct === 'number') {
          send({
            jsonrpc: '2.0',
            method: 'notifications/progress',
            params: { progressToken, progress: o.pct, total: 100 }
          });
        }
      }
    });

    child.on('error', (err) => {
      finish(errorResult({
        ok: false, command: tool.command,
        error: `failed to spawn CLI: ${(err && err.message) || err}`,
        errorKind: 'spawn'
      }));
    });

    child.on('close', (code, signal) => {
      if (timedOut) {
        finish(errorResult({
          ok: false, command: tool.command,
          error: `CLI timed out after ${timeoutMs}ms and was killed`,
          errorKind: 'timeout', timeoutMs
        }));
        return;
      }
      const parsed = parseCliStdout(stdout);
      if (code === 0) {
        if (parsed && parsed.ok === false) {
          // Defensive: the contract says exit 0 always carries ok:true.
          finish(errorResult({ ...parsed, exitCode: 0, errorKind: 'cli-reported-failure' }));
        } else if (parsed) {
          finish(textResult(parsed));
        } else {
          finish(errorResult({
            ok: false, command: tool.command,
            error: 'CLI exited 0 but produced no parsable JSON on stdout',
            stdoutTail: String(stdout).slice(-500),
            errorKind: 'no-json'
          }));
        }
        return;
      }
      if (code === 2) {
        finish(errorResult({
          ...(parsed || { ok: false, command: tool.command, error: String(stderr).slice(-500) || 'usage error' }),
          exitCode: 2, errorKind: 'usage-error'
        }));
        return;
      }
      if (code === 3) {
        finish(errorResult({
          ...(parsed || { ok: false, command: tool.command, error: String(stderr).slice(-500) || 'ffmpeg failure' }),
          exitCode: 3, errorKind: 'ffmpeg-failure'
        }));
        return;
      }
      finish(errorResult({
        ok: false, command: tool.command,
        error: `CLI exited with code ${code}${signal ? ` (signal ${signal})` : ''}`,
        exitCode: code, errorKind: 'cli-failure',
        stdoutTail: String(stdout).slice(-500),
        stderrTail: String(stderr).slice(-500)
      }));
    });
  });
}

// ---------- request dispatch ----------
function handleInitialize(params) {
  const requested = params && typeof params.protocolVersion === 'string' ? params.protocolVersion : null;
  const protocolVersion = SUPPORTED_VERSIONS.includes(requested) ? requested : DEFAULT_VERSION;
  return {
    protocolVersion,
    capabilities: { tools: {} },
    serverInfo: { name: SERVER_NAME, title: 'NovaCut Studio', version: PKG_VERSION },
    instructions:
      'NovaCut Studio video editing over MCP. Every tool maps to the headless CLI (docs/CLI.md): ' +
      'build a project with new, add media with import/add, refine with preset/marker/brand/mix, ' +
      'analyze with silence/scenes/shorts/validate/status, clean up talking heads with autocut or ' +
      'transcript-clean (filler/pause cuts from the caption transcript), plan and materialize Shorts ' +
      'with shorts, ingest review comments with feedback-import, design covers with covers ' +
      '(deliverables - never project state), replay canned edits with recipe (its ops include ' +
      'filler-clean, shorts-materialize, cover-generate and broll-suggest), and render with export ' +
      '(a real, minutes-long render - no dry run). ' +
      'Library + interchange (Sprint 93-C): list the GUI libraries with library-list (the CLI must be ' +
      'pointed at the GUI userData library directory via libraryDir/NOVACUT_LIBRARY_DIR - it never ' +
      'guesses), apply a library entry to a project with library-apply (honest per-engine support ' +
      'matrix: looks/luts/textTemplates/textPresets/gradeRecipes group-apply, chains/recipes op ' +
      'replay, presets caption-style patch; templates refuses - catalog references), share libraries ' +
      'as interchange bundles with bundle-export/bundle-import (validatePresetBundle report by ' +
      'default, apply:true lands the accepted entries all-or-nothing). ' +
      'Tool results are the CLI\'s JSON contract: {ok,command,data} or {ok:false,command,error,warnings}. ' +
       'Spec annotations (MCP 2025-06-18): every tool carries a title plus readOnlyHint/destructiveHint; ' +
       'mixed-mode tools (preset/recipe/marker/shorts) are annotated with their WORST mode, so a tool ' +
       'without readOnlyHint=true may still write project state. Macro recording, queue/batch ' +
       'execution and health/memory/startup reports remain GUI-side only - the CLI has no headless ' +
       'commands for them; status/validate are the headless project-health proxies.'
  };
}

async function dispatch(msg) {
  switch (msg.method) {
    case 'initialize':
      return handleInitialize(msg.params);
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: TOOLS.map(publicTool) };
    case 'tools/call': {
      const p = msg.params || {};
      if (typeof p.name !== 'string' || !p.name) {
        throw new RpcError(-32602, 'invalid params: "name" (string) is required');
      }
      const tool = TOOL_BY_NAME.get(p.name);
      if (!tool) throw new RpcError(-32602, `unknown tool "${p.name}"`);
      let args = p.arguments;
      if (args === undefined || args === null) args = {};
      if (typeof args !== 'object' || Array.isArray(args)) {
        throw new RpcError(-32602, 'invalid params: "arguments" must be a JSON object');
      }
      const v = validateToolArgs(tool, args);
      if (v.error) {
        // Schema violations are tool-execution errors (isError), not protocol errors.
        return errorResult({
          ok: false, command: tool.command,
          error: `argument validation failed: ${v.error}`,
          errorKind: 'invalid-arguments'
        });
      }
      return await runCliTool(tool, v.value, p);
    }
    default:
      throw new RpcError(-32601, `Method not found: ${msg.method}`);
  }
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    sendError(null, -32600, 'Invalid Request');
    return;
  }
  const isRequest = msg.id !== undefined && msg.id !== null;
  const method = typeof msg.method === 'string' ? msg.method : null;
  if (!method) {
    if (isRequest) sendError(msg.id, -32600, 'Invalid Request: missing "method"');
    return;
  }
  if (!isRequest) {
    // Notifications (notifications/initialized and anything else) get no reply.
    return;
  }
  try {
    const result = await dispatch(msg);
    sendResult(msg.id, result);
  } catch (e) {
    if (e && e.rpcCode !== undefined) {
      sendError(msg.id, e.rpcCode, e.message, e.data);
    } else {
      sendError(msg.id, -32603, (e && e.message) || String(e));
    }
  }
}

// ---------- stdio line loop (newline-delimited JSON) ----------
let lineBuf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  lineBuf += chunk;
  let idx;
  while ((idx = lineBuf.indexOf('\n')) >= 0) {
    const line = lineBuf.slice(0, idx);
    lineBuf = lineBuf.slice(idx + 1);
    const trimmed = line.trim();
    if (!trimmed) continue;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      // Malformed JSON: report a parse error and KEEP SERVING.
      sendError(null, -32700, 'Parse error: line is not valid JSON');
      continue;
    }
    // Fire-and-forget: concurrent requests are fine, each answers by its id.
    handleMessage(msg);
  }
});
process.stdin.on('end', () => shutdown(0));
process.stdin.on('error', () => shutdown(0));
process.stdout.on('error', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

log(`novacut-studio MCP server ready (protocol ${SUPPORTED_VERSIONS.join('/')}, cli ${CLI_PATH})`);