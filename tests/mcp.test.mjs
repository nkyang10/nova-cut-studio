// tests/mcp.test.mjs - hermetic tests for tools/mcp-server.mjs (stdio MCP).
// Spawns the server as a child process and drives it over its stdio pipes with
// a tiny inline JSON-RPC client. Everything stays FFmpeg-free: only the
// new/status/validate/help CLI commands are exercised (all pure Node).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import nodePath from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = nodePath.join(ROOT, 'tools', 'mcp-server.mjs');
const PKG_VERSION = JSON.parse(fs.readFileSync(nodePath.join(ROOT, 'package.json'), 'utf8')).version;

const EXPECTED_TOOLS = [
  'help', 'new', 'status', 'validate', 'import', 'add', 'preset', 'marker',
  'brand', 'mix', 'silence', 'autocut', 'scenes', 'montage', 'shorts',
  'export', 'recipe'
];

class JsonRpcError extends Error {
  constructor(error) {
    super(error && error.message ? error.message : 'JSON-RPC error');
    this.code = error ? error.code : undefined;
    this.data = error ? error.data : undefined;
    this.rpcError = error;
  }
}

// ---------- tiny inline JSON-RPC client over the server's stdio ----------
function startServer() {
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  });
  let buf = '';
  let nextId = 1;
  const pending = new Map();       // id -> {resolve, reject, timer}
  const notifications = [];        // server -> client notifications (progress etc.)
  const serverErrors = [];         // responses with id null (parse/invalid request)

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; } // server stdout must be clean; be tolerant
      if (msg && msg.method && msg.id === undefined) {
        notifications.push(msg);
        continue;
      }
      if (msg && msg.id === null && msg.error) {
        serverErrors.push(msg.error);
        continue;
      }
      const entry = msg && msg.id !== undefined ? pending.get(msg.id) : null;
      if (!entry) continue;
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) entry.reject(new JsonRpcError(msg.error));
      else entry.resolve(msg.result);
    }
  });
  child.stderr.resume(); // discard server logs; stdout purity is what we test

  const write = (obj) => child.stdin.write(JSON.stringify(obj) + '\n');

  function request(method, params, timeoutMs = 60000) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`timed out after ${timeoutMs}ms waiting for "${method}" response`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (v) => resolve(v),
        reject: (e) => reject(e),
        timer
      });
      write({ jsonrpc: '2.0', id, method, params });
    });
  }

  const notify = (method, params) => write({ jsonrpc: '2.0', method, params });
  const rawLine = (line) => child.stdin.write(line + '\n');

  function stop() {
    try { child.stdin.end(); } catch { /* already closed */ }
    try { child.kill(); } catch { /* already gone */ }
  }

  return { child, request, notify, rawLine, notifications, serverErrors, stop };
}

async function waitFor(pred, timeoutMs = 5000, intervalMs = 25) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const hit = pred();
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}

// Parse the text content of a tools/call result into the CLI's JSON object.
function cliPayload(result) {
  assert.ok(result && Array.isArray(result.content) && result.content.length >= 1,
    'tools/call result must carry at least one content item');
  const text = result.content[0].text;
  assert.equal(typeof text, 'string', 'content[0].text must be a string');
  return JSON.parse(text);
}

let srv;
let tmpDir;
let projectPath;

before(() => {
  srv = startServer();
  tmpDir = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'novacut-mcp-test-'));
  projectPath = nodePath.join(tmpDir, 'mcp-dogfood.ncproj');
});

after(() => {
  if (srv) srv.stop();
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ---------- handshake ----------

test('initialize negotiates 2025-06-18 and reports serverInfo', async () => {
  const result = await srv.request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'mcp-test', version: '0.0.0' }
  });
  assert.equal(result.protocolVersion, '2025-06-18');
  assert.ok(result.capabilities && typeof result.capabilities.tools === 'object',
    'capabilities.tools must be present');
  assert.equal(result.serverInfo.name, 'novacut-studio');
  assert.equal(result.serverInfo.version, PKG_VERSION);

  srv.notify('notifications/initialized');
  // The notification must NOT produce a reply; the next request proves liveness.
  const pong = await srv.request('ping');
  assert.deepEqual(pong, {});
});

test('initialize echoes 2024-11-05 and falls back for unknown versions', async () => {
  const older = await srv.request('initialize', { protocolVersion: '2024-11-05' });
  assert.equal(older.protocolVersion, '2024-11-05');
  const weird = await srv.request('initialize', { protocolVersion: '1999-01-01' });
  assert.equal(weird.protocolVersion, '2025-06-18');
});

// ---------- tools/list ----------

test('tools/list exposes every NovaCut tool with an inputSchema', async () => {
  const result = await srv.request('tools/list');
  assert.ok(Array.isArray(result.tools), 'tools must be an array');
  const names = result.tools.map((t) => t.name);
  for (const name of EXPECTED_TOOLS) {
    assert.ok(names.includes(name), `missing tool "${name}" (got ${names.join(', ')})`);
  }
  for (const tool of result.tools) {
    assert.equal(typeof tool.description, 'string', `${tool.name} needs a description`);
    assert.ok(tool.description.length > 0, `${tool.name} description must not be empty`);
    assert.ok(tool.inputSchema && typeof tool.inputSchema === 'object',
      `${tool.name} needs an inputSchema`);
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.inputSchema.additionalProperties, false,
      `${tool.name} schema must reject unknown keys`);
  }
});

// ---------- tools/call: happy path (dogfooding the server's own tools) ----------

test('tools/call help returns the CLI help payload', async () => {
  const result = await srv.request('tools/call', { name: 'help', arguments: {} });
  assert.notEqual(result.isError, true, 'help must not be an isError result');
  const payload = cliPayload(result);
  assert.equal(payload.ok, true);
  assert.equal(payload.command, 'help');
  assert.ok(Array.isArray(payload.data.commands) && payload.data.commands.includes('new'));
  assert.ok(payload.data.commands.includes('export'));
});

test('dogfood: new -> status -> validate on a temp project', async () => {
  // 1. new (the server's own tool creates the fixture)
  const created = await srv.request('tools/call', {
    name: 'new',
    arguments: { out: projectPath }
  });
  assert.notEqual(created.isError, true);
  const createdPayload = cliPayload(created);
  assert.equal(createdPayload.ok, true);
  assert.equal(createdPayload.command, 'new');
  assert.equal(createdPayload.data.saved, true);
  assert.ok(fs.existsSync(projectPath), 'the .ncproj file must exist on disk');

  // 2. status (read-only summary of the project we just made)
  const status = await srv.request('tools/call', {
    name: 'status',
    arguments: { project: projectPath }
  });
  assert.notEqual(status.isError, true);
  const statusPayload = cliPayload(status);
  assert.equal(statusPayload.ok, true);
  assert.equal(statusPayload.command, 'status');
  assert.equal(typeof statusPayload.data.name, 'string');
  assert.ok(statusPayload.data.width > 0 && statusPayload.data.height > 0);
  assert.ok(Array.isArray(statusPayload.data.tracks));
  assert.equal(statusPayload.data.duration, 0, 'a fresh project has an empty timeline');

  // 3. validate
  const validated = await srv.request('tools/call', {
    name: 'validate',
    arguments: { project: projectPath }
  });
  assert.notEqual(validated.isError, true);
  const validatedPayload = cliPayload(validated);
  assert.equal(validatedPayload.ok, true);
  assert.equal(validatedPayload.data.valid, true);
});

// ---------- tools/call: error handling ----------

test('bad arguments are rejected without spawning the CLI', async () => {
  // Unknown key.
  const unknownKey = await srv.request('tools/call', {
    name: 'status',
    arguments: { project: projectPath, bogus: 1 }
  });
  assert.equal(unknownKey.isError, true);
  assert.match(cliPayload(unknownKey).error, /unknown argument "bogus"/);
  assert.equal(cliPayload(unknownKey).errorKind, 'invalid-arguments');

  // Wrong type (at must be a number; "abc" is not a numeric string).
  const wrongType = await srv.request('tools/call', {
    name: 'add',
    arguments: { project: projectPath, media: 'x.mp4', at: 'abc' }
  });
  assert.equal(wrongType.isError, true);
  assert.match(cliPayload(wrongType).error, /"at" must be a number/);

  // Range violation (min-silence must be > 0).
  const badRange = await srv.request('tools/call', {
    name: 'autocut',
    arguments: { project: projectPath, minSilence: -1 }
  });
  assert.equal(badRange.isError, true);
  assert.match(cliPayload(badRange).error, /"minSilence" must be > 0/);

  // Missing required field.
  const missing = await srv.request('tools/call', {
    name: 'new',
    arguments: {}
  });
  assert.equal(missing.isError, true);
  assert.match(cliPayload(missing).error, /missing required argument "out"/);

  // Recipe mode rules (cross-field check hook).
  const recipeModes = await srv.request('tools/call', {
    name: 'recipe',
    arguments: { list: true, check: 'x.ncrecipe' }
  });
  assert.equal(recipeModes.isError, true);
  assert.match(cliPayload(recipeModes).error, /only one mode/);
});

test('tools/call with an unknown tool name is a JSON-RPC error', async () => {
  await assert.rejects(
    srv.request('tools/call', { name: 'no-such-tool', arguments: {} }),
    (e) => e instanceof JsonRpcError && e.code === -32602
  );
});

test('unknown method yields -32601 and the server keeps serving', async () => {
  await assert.rejects(
    srv.request('resources/list'),
    (e) => e instanceof JsonRpcError && e.code === -32601
  );
  const pong = await srv.request('ping');
  assert.deepEqual(pong, {});
});

test('malformed JSON line yields -32700 and the server survives', async () => {
  srv.rawLine('{"jsonrpc": "2.0", id: 999, oops not json');
  const err = await waitFor(() => srv.serverErrors.find((e) => e.code === -32700));
  assert.ok(err, 'expected a -32700 parse error frame');
  // Still serving: a normal request round-trips afterwards.
  const pong = await srv.request('ping');
  assert.deepEqual(pong, {});
});

test('CLI usage errors (exit 2) surface as isError results', async () => {
  const missing = nodePath.join(tmpDir, 'does-not-exist.ncproj');
  const result = await srv.request('tools/call', {
    name: 'status',
    arguments: { project: missing }
  });
  assert.equal(result.isError, true);
  const payload = cliPayload(result);
  assert.equal(payload.ok, false);
  assert.equal(payload.exitCode, 2);
  assert.equal(payload.errorKind, 'usage-error');
  assert.equal(typeof payload.error, 'string');
  assert.ok(payload.error.length > 0);
});

// ---------------------------------------------------------------------------
// Sprint 25 (task-54): the deepened agent surface - the transcript-clean,
// feedback-import and covers tools plus the Sprint 24A shorts flags
// (materialize/exportQueue/fit/noSave). Hermetic + FFmpeg-free: covers is
// project-free, and the project-bound tools are exercised on temp projects
// created through the server's own `new` tool.
// ---------------------------------------------------------------------------

test('tools/list exposes the Sprint 25 tools and the shorts materialize flags', async () => {
  const result = await srv.request('tools/list');
  const names = result.tools.map((t) => t.name);
  for (const name of ['transcript-clean', 'feedback-import', 'covers']) {
    assert.ok(names.includes(name), `missing tool "${name}" (got ${names.join(', ')})`);
  }
  const shorts = result.tools.find((t) => t.name === 'shorts');
  assert.ok(shorts, 'the shorts tool must still exist');
  for (const prop of ['materialize', 'exportQueue', 'fit', 'noSave']) {
    assert.ok(shorts.inputSchema.properties[prop], `shorts schema must expose "${prop}"`);
  }
});

test('covers builds a plan and an A/B variant set (project-free, no writes)', async () => {
  const plan = await srv.request('tools/call', {
    name: 'covers',
    arguments: { template: 'bold-banner', size: 'youtube', headline: '10 Tips Tonight', palette: 'candy' }
  });
  assert.notEqual(plan.isError, true, JSON.stringify(cliPayload(plan)));
  const p = cliPayload(plan);
  assert.equal(p.ok, true);
  assert.equal(p.command, 'covers');
  assert.equal(p.data.mode, 'plan');
  assert.equal(p.data.plan.template, 'bold-banner');
  assert.ok(Array.isArray(p.data.plan.blocks) && p.data.plan.blocks.length >= 1);
  assert.equal(p.data.fileName, '10-tips-tonight-cover-youtube');

  const vars = await srv.request('tools/call', {
    name: 'covers',
    arguments: { headline: 'Hello World', variants: 2 }
  });
  assert.notEqual(vars.isError, true, JSON.stringify(cliPayload(vars)));
  const vp = cliPayload(vars);
  assert.equal(vp.data.mode, 'variants');
  assert.equal(vp.data.count, 2);
  assert.deepEqual(vp.data.variants.map((v) => v.name), ['Cover A', 'Cover B']);
  assert.equal(vp.data.variants[1].plan.headline, 'HELLO WORLD', 'odd variants uppercase the headline');
});

test('covers rejects schema violations without spawning the CLI', async () => {
  const bad = await srv.request('tools/call', {
    name: 'covers',
    arguments: { variants: 9 } // maximum 5
  });
  assert.equal(bad.isError, true);
  const payload = cliPayload(bad);
  assert.equal(payload.errorKind, 'invalid-arguments');
  assert.match(payload.error, /"variants" must be <= 5/);
});

test('transcript-clean wiring: exit-2 usage error on a project without cues', async () => {
  const p = nodePath.join(tmpDir, 'mcp-s25-tc.ncproj');
  const created = await srv.request('tools/call', { name: 'new', arguments: { out: p } });
  assert.notEqual(created.isError, true);
  const before = fs.readFileSync(p, 'utf8');
  const r = await srv.request('tools/call', {
    name: 'transcript-clean',
    arguments: { project: p }
  });
  assert.equal(r.isError, true, 'a cue-less project must be a usage error');
  const payload = cliPayload(r);
  assert.equal(payload.exitCode, 2);
  assert.equal(payload.errorKind, 'usage-error');
  assert.match(payload.error, /transcript words|subtitle cues/i);
  assert.equal(fs.readFileSync(p, 'utf8'), before, 'a rejected transcript-clean must not write');
  // schema range check: minPause must be >= 0 (rejected before any spawn)
  const bad = await srv.request('tools/call', {
    name: 'transcript-clean',
    arguments: { project: p, minPause: -1 }
  });
  assert.equal(bad.isError, true);
  assert.equal(cliPayload(bad).errorKind, 'invalid-arguments');
});

test('feedback-import wiring: comments land as markers + comments on a temp project', async () => {
  const p = nodePath.join(tmpDir, 'mcp-s25-fb.ncproj');
  const created = await srv.request('tools/call', { name: 'new', arguments: { out: p } });
  assert.notEqual(created.isError, true);
  const review = nodePath.join(tmpDir, 'mcp-s25-review.json');
  fs.writeFileSync(review, JSON.stringify({
    format: 'novacut-review', version: 1,
    comments: [{ time: 1.5, author: 'MCP Agent', text: 'punchier intro' }],
    annotations: []
  }));
  const r = await srv.request('tools/call', {
    name: 'feedback-import',
    arguments: { project: p, file: review }
  });
  assert.notEqual(r.isError, true, JSON.stringify(cliPayload(r)));
  const payload = cliPayload(r);
  assert.equal(payload.ok, true);
  assert.equal(payload.command, 'feedback-import');
  assert.equal(payload.data.imported, 1);
  assert.equal(payload.data.markersAdded, 1);
  assert.equal(payload.data.commentsAdded, 1);
  const saved = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.ok(saved.project.markers.some((m) => /punchier intro/.test(m.label || '')), 'the 💬 marker must exist');
  // a missing review file is a usage error (exit 2)
  const missing = await srv.request('tools/call', {
    name: 'feedback-import',
    arguments: { project: p, file: nodePath.join(tmpDir, 'no-such-review.json') }
  });
  assert.equal(missing.isError, true);
  assert.equal(cliPayload(missing).exitCode, 2);
  assert.equal(cliPayload(missing).errorKind, 'usage-error');
});

test('shorts materialize/exportQueue flags wire through (empty timeline = no-op)', async () => {
  const p = nodePath.join(tmpDir, 'mcp-s25-shorts.ncproj');
  const created = await srv.request('tools/call', { name: 'new', arguments: { out: p } });
  assert.notEqual(created.isError, true);
  const r = await srv.request('tools/call', {
    name: 'shorts',
    arguments: { project: p, count: 1, materialize: true, exportQueue: true }
  });
  assert.notEqual(r.isError, true, JSON.stringify(cliPayload(r)));
  const payload = cliPayload(r);
  assert.equal(payload.ok, true);
  assert.equal(payload.command, 'shorts');
  // empty timeline: 0 shorts planned, materialize is a no-op, jobs []
  assert.equal(payload.data.shorts.length, 0);
  assert.equal(payload.data.materialized.applied, true);
  assert.equal(payload.data.materialized.tracks, 0);
  assert.deepEqual(payload.data.jobs, []);
  // the CLI's strict shorts validation still applies through the tool:
  // only the two reframe ids are meaningful for --fit
  const bad = await srv.request('tools/call', {
    name: 'shorts',
    arguments: { project: p, fit: 'stretch' }
  });
  assert.equal(bad.isError, true);
  assert.equal(cliPayload(bad).exitCode, 2);
  assert.equal(cliPayload(bad).errorKind, 'usage-error');
});

// ---------------------------------------------------------------------------
// Sprint 93-A (task-155): spec-conformant catalogue (N53, MCP 2025-06-18) and
// the ADDITIVE-ONLY contract pin. S93-A ships metadata only - title +
// ToolAnnotations on every tool - because the CLI exposes NO commands for the
// roadmap's new tool classes (macro / queue-batch / library preset-apply /
// health reports are renderer- or GUI-side; see the server header's documented
// deferrals). These tests pin (a) the legacy catalogue byte-stability, (b) the
// annotation conformance, (c) that the deferred tool classes stay absent, and
// (d) the two-plane error taxonomy. Hermetic + FFmpeg-free: catalogue metadata
// plus one schema-rejection and one protocol-error probe (no CLI spawns beyond
// the validation surface).
// ---------------------------------------------------------------------------

const LEGACY_CATALOGUE_NAMES = [
  'help', 'new', 'status', 'validate', 'import', 'add', 'preset', 'marker',
  'brand', 'mix', 'silence', 'autocut', 'transcript-clean', 'scenes',
  'montage', 'shorts', 'export', 'recipe', 'feedback-import', 'covers'
];

// Sprint 93-C (task-158): the action-plane tools APPENDED after the legacy 20
// (the additive catalogue contract - the legacy entries stay byte-identical,
// the new entries get the SAME pin discipline below: names in order + exact
// inputSchema JSON bytes per tool).
const S93C_NEW_TOOLS = ['library-list', 'library-apply', 'bundle-export', 'bundle-import'];

// Exact JSON.stringify(inputSchema) bytes per legacy tool - generated from the
// live catalogue. S93 and later sprints may ADD tools and ADD top-level Tool
// fields (title/annotations are outside name/description/inputSchema), but any
// change to a legacy tool's schema fails here ON PURPOSE. If this pin must be
// updated, do it deliberately in the sprint that legitimately changes the CLI
// surface - never as a side effect.
const LEGACY_SCHEMA_BYTES = {
  "help": "{\"type\":\"object\",\"properties\":{},\"required\":[],\"additionalProperties\":false}",
  "new": "{\"type\":\"object\",\"properties\":{\"out\":{\"type\":\"string\",\"description\":\"Path of the new .ncproj file to create.\"},\"noSave\":{\"type\":\"boolean\",\"description\":\"Skip writing the file (dry preview); default false.\"}},\"required\":[\"out\"],\"additionalProperties\":false}",
  "status": "{\"type\":\"object\",\"properties\":{\"project\":{\"type\":\"string\",\"description\":\"Path to the .ncproj project file.\"}},\"required\":[\"project\"],\"additionalProperties\":false}",
  "validate": "{\"type\":\"object\",\"properties\":{\"project\":{\"type\":\"string\",\"description\":\"Path to the .ncproj project file.\"}},\"required\":[\"project\"],\"additionalProperties\":false}",
  "import": "{\"type\":\"object\",\"properties\":{\"project\":{\"type\":\"string\",\"description\":\"Path to the .ncproj project file.\"},\"files\":{\"type\":\"array\",\"items\":{\"type\":\"string\"},\"minItems\":1,\"description\":\"Absolute local file paths to import (video, audio or image).\"}},\"required\":[\"project\",\"files\"],\"additionalProperties\":false}",
  "add": "{\"type\":\"object\",\"properties\":{\"project\":{\"type\":\"string\",\"description\":\"Path to the .ncproj project file.\"},\"media\":{\"type\":\"string\",\"description\":\"Media reference: exact media id, file name, or unique base name.\"},\"at\":{\"type\":\"number\",\"minimum\":0,\"maximum\":10000000,\"description\":\"Timeline start position in seconds.\"},\"track\":{\"type\":\"string\",\"description\":\"Target track: \\\"video\\\", \\\"audio\\\", \\\"first\\\", or a track id. Default: auto-pick by media kind.\"}},\"required\":[\"project\",\"media\",\"at\"],\"additionalProperties\":false}",
  "preset": "{\"type\":\"object\",\"properties\":{\"project\":{\"type\":\"string\",\"description\":\"Path to the .ncproj project file.\"},\"name\":{\"type\":\"string\",\"description\":\"Preset id, e.g. youtube | shorts | square | portrait | landscape720 (see preset list).\"},\"width\":{\"type\":\"number\",\"exclusiveMinimum\":0,\"description\":\"Explicit frame width in pixels (alternative to name).\"},\"height\":{\"type\":\"number\",\"exclusiveMinimum\":0,\"description\":\"Explicit frame height in pixels.\"},\"fps\":{\"type\":\"number\",\"exclusiveMinimum\":0,\"description\":\"Frames per second.\"},\"list\":{\"type\":\"boolean\",\"description\":\"Return { presets[], targets[] } instead of changing the project.\"}},\"required\":[\"project\"],\"additionalProperties\":false}",
  "marker": "{\"type\":\"object\",\"properties\":{\"project\":{\"type\":\"string\",\"description\":\"Path to the .ncproj project file.\"},\"add\":{\"type\":\"number\",\"minimum\":0,\"maximum\":10000000,\"description\":\"Add a marker at this timeline second.\"},\"label\":{\"type\":\"string\",\"description\":\"Marker label (for add/rename).\"},\"rename\":{\"type\":\"string\",\"description\":\"Marker id to relabel.\"},\"remove\":{\"type\":\"string\",\"description\":\"Marker id to remove.\"},\"clear\":{\"type\":\"boolean\",\"description\":\"Remove all markers.\"}},\"required\":[\"project\"],\"additionalProperties\":false}",
  "brand": "{\"type\":\"object\",\"properties\":{\"project\":{\"type\":\"string\",\"description\":\"Path to the .ncproj project file.\"},\"on\":{\"type\":\"boolean\",\"description\":\"Show/hide the watermark.\"},\"media\":{\"type\":\"string\",\"description\":\"Image media reference (name/id) or \\\"none\\\".\"},\"corner\":{\"type\":\"string\",\"description\":\"Position: tl | tc | tr | ml | mr | bl | bc | br.\"},\"scale\":{\"type\":\"number\",\"minimum\":0,\"maximum\":1,\"description\":\"Watermark scale 0..1 (clamped 0.01..1 by the CLI).\"},\"opacity\":{\"type\":\"number\",\"minimum\":0,\"maximum\":1,\"description\":\"Watermark opacity 0..1.\"},\"margin\":{\"type\":\"number\",\"minimum\":0,\"description\":\"Margin from the frame edge in pixels.\"}},\"required\":[\"project\"],\"additionalProperties\":false}",
  "mix": "{\"type\":\"object\",\"properties\":{\"project\":{\"type\":\"string\",\"description\":\"Path to the .ncproj project file.\"},\"ducking\":{\"type\":\"boolean\",\"description\":\"Duck music under voice.\"},\"loudnorm\":{\"type\":\"boolean\",\"description\":\"Apply EBU loudness normalization.\"},\"music\":{\"type\":\"number\",\"minimum\":0,\"maximum\":2,\"description\":\"Music gain 0..2.\"},\"voice\":{\"type\":\"number\",\"minimum\":0,\"maximum\":2,\"description\":\"Voice gain 0..2.\"},\"noiseRemove\":{\"type\":\"boolean\",\"description\":\"FFmpeg afftdn denoise on every audio track.\"},\"voicePreset\":{\"type\":\"string\",\"description\":\"Voice finishing chain: podcast | punchy | asmr | none (none clears).\"}},\"required\":[\"project\"],\"additionalProperties\":false}",
  "silence": "{\"type\":\"object\",\"properties\":{\"project\":{\"type\":\"string\",\"description\":\"Path to the .ncproj project file.\"},\"media\":{\"type\":\"string\",\"description\":\"Media reference: exact media id, file name, or unique base name.\"},\"thresholdDb\":{\"type\":\"number\",\"description\":\"Silence threshold in dB (default -35).\"},\"minSilence\":{\"type\":\"number\",\"exclusiveMinimum\":0,\"description\":\"Minimum silence duration in seconds to report (default 0.5).\"},\"presets\":{\"type\":\"string\",\"enum\":[\"talkinghead\",\"vlog\",\"podcast\"],\"description\":\"Sensitivity preset (talkinghead -25 dB/0.35 s, vlog -35 dB/0.5 s default, podcast -45 dB/0.8 s); explicit thresholdDb/minSilence override it.\"}},\"required\":[\"project\",\"media\"],\"additionalProperties\":false}",
  "autocut": "{\"type\":\"object\",\"properties\":{\"project\":{\"type\":\"string\",\"description\":\"Path to the .ncproj project file.\"},\"track\":{\"type\":\"string\",\"description\":\"Restrict to one track: id, name or kind (default: every unlocked track).\"},\"thresholdDb\":{\"type\":\"number\",\"description\":\"Silence threshold in dB.\"},\"minSilence\":{\"type\":\"number\",\"exclusiveMinimum\":0,\"description\":\"Minimum silence seconds to cut.\"},\"pad\":{\"type\":\"number\",\"minimum\":0,\"description\":\"Seconds of audio to keep around each cut.\"},\"maxCut\":{\"type\":\"number\",\"exclusiveMinimum\":0,\"description\":\"Maximum seconds removed per clip.\"},\"presets\":{\"type\":\"string\",\"enum\":[\"talkinghead\",\"vlog\",\"podcast\"],\"description\":\"Sensitivity preset (flag > preset > default).\"},\"list\":{\"type\":\"boolean\",\"description\":\"Preview the review list (one entry per planned cut) without applying or saving.\"},\"dryRun\":{\"type\":\"boolean\",\"description\":\"Preview the plan; never write the project.\"},\"noSave\":{\"type\":\"boolean\",\"description\":\"Skip saving even when not a dry run.\"}},\"required\":[\"project\"],\"additionalProperties\":false}",
  "transcript-clean": "{\"type\":\"object\",\"properties\":{\"project\":{\"type\":\"string\",\"description\":\"Path to the .ncproj project file.\"},\"fillers\":{\"type\":\"string\",\"description\":\"\\\"en,zh\\\" language ids or a csv list of literal filler words (default: both built-in lists).\"},\"minPause\":{\"type\":\"number\",\"minimum\":0,\"description\":\"Flag same-cue silence gaps >= S seconds as pause candidates (default 0.4).\"},\"pad\":{\"type\":\"number\",\"minimum\":0,\"description\":\"Seconds of audio kept around each cut (default 0.05).\"},\"dryRun\":{\"type\":\"boolean\",\"description\":\"Preview the plan; never write the project.\"},\"noSave\":{\"type\":\"boolean\",\"description\":\"Skip saving even when not a dry run.\"}},\"required\":[\"project\"],\"additionalProperties\":false}",
  "scenes": "{\"type\":\"object\",\"properties\":{\"project\":{\"type\":\"string\",\"description\":\"Path to the .ncproj project file.\"},\"media\":{\"type\":\"string\",\"description\":\"Media reference: exact media id, file name, or unique base name.\"},\"threshold\":{\"type\":\"number\",\"minimum\":0,\"maximum\":1,\"description\":\"Scene-change threshold 0..1 (default 0.35).\"}},\"required\":[\"project\",\"media\"],\"additionalProperties\":false}",
  "montage": "{\"type\":\"object\",\"properties\":{\"project\":{\"type\":\"string\",\"description\":\"Path to the .ncproj project file.\"},\"media\":{\"type\":\"array\",\"items\":{\"type\":\"string\"},\"description\":\"Video/photo media references to cut shots from. Default: every non-audio media item.\"},\"shot\":{\"type\":\"number\",\"exclusiveMinimum\":0,\"description\":\"Seconds per shot (default 2).\"},\"transition\":{\"type\":\"string\",\"description\":\"Transition type between shots (default fade; one of the 16 supported types).\"},\"transitionDuration\":{\"type\":\"number\",\"minimum\":0,\"description\":\"Transition duration in seconds (default 0.35).\"},\"beat\":{\"type\":\"boolean\",\"description\":\"Cut exactly on the cached beat grid (requires beats detection first).\"},\"music\":{\"type\":\"string\",\"description\":\"Audio media reference for the music bed.\"},\"duration\":{\"type\":\"number\",\"description\":\"Target total seconds. Default: music length, otherwise one pass over the clips.\"},\"trackName\":{\"type\":\"string\",\"description\":\"Name for the new video track (max 120 chars).\"}},\"required\":[\"project\"],\"additionalProperties\":false}",
  "shorts": "{\"type\":\"object\",\"properties\":{\"project\":{\"type\":\"string\",\"description\":\"Path to the .ncproj project file.\"},\"count\":{\"type\":\"integer\",\"minimum\":1,\"maximum\":64,\"description\":\"Number of shorts to plan (default 3).\"},\"targetSec\":{\"type\":\"number\",\"exclusiveMinimum\":0,\"description\":\"Target short length in seconds (default 50).\"},\"minSec\":{\"type\":\"number\",\"minimum\":0,\"description\":\"Minimum short length in seconds (default 15).\"},\"maxSec\":{\"type\":\"number\",\"exclusiveMinimum\":0,\"description\":\"Maximum short length in seconds (default 90).\"},\"scenes\":{\"type\":\"boolean\",\"description\":\"Re-run FFmpeg scene detection per clip media (default false = use project cache).\"},\"silences\":{\"type\":\"boolean\",\"description\":\"Re-run FFmpeg silence detection per clip media (default false).\"},\"materialize\":{\"type\":\"boolean\",\"description\":\"Apply each planned short as its own new 9:16 reframe video track (Sprint 24A pipeline). Saves unless noSave/dryRun.\"},\"exportQueue\":{\"type\":\"boolean\",\"description\":\"Emit per-short export job specs into data.jobs (the GUI export queue owns actual rendering).\"},\"fit\":{\"type\":\"string\",\"description\":\"Reframe fit override for materialized clips: blur | cover (default: blur when the project aspect differs from 1080x1920).\"},\"dryRun\":{\"type\":\"boolean\",\"description\":\"Preview; never write the project (with materialize, previews the counts only).\"},\"noSave\":{\"type\":\"boolean\",\"description\":\"Skip saving even when not a dry run.\"},\"out\":{\"type\":\"string\",\"description\":\"Write the plan JSON here (path must end in .json).\"}},\"required\":[\"project\"],\"additionalProperties\":false}",
  "export": "{\"type\":\"object\",\"properties\":{\"project\":{\"type\":\"string\",\"description\":\"Path to the .ncproj project file.\"},\"out\":{\"type\":\"string\",\"description\":\"Output file path (e.g. C:\\\\edit\\\\promo.mp4).\"},\"format\":{\"type\":\"string\",\"description\":\"Container/codec: mp4 | mov | webm | mp3 | wav (default mp4).\"},\"quality\":{\"type\":\"string\",\"description\":\"high | medium | low (default medium).\"},\"targets\":{\"type\":\"array\",\"items\":{\"type\":\"string\"},\"description\":\"Extra export target ids, e.g. [\\\"youtube\\\",\\\"shorts\\\",\\\"square\\\"]; each writes out.<targetId>.mp4.\"},\"width\":{\"type\":\"number\",\"exclusiveMinimum\":0,\"description\":\"Override render width.\"},\"height\":{\"type\":\"number\",\"exclusiveMinimum\":0,\"description\":\"Override render height.\"},\"fps\":{\"type\":\"number\",\"exclusiveMinimum\":0,\"description\":\"Override render fps.\"},\"loudnorm\":{\"type\":\"boolean\",\"description\":\"Override the project loudnorm setting for this render.\"},\"ducking\":{\"type\":\"boolean\",\"description\":\"Override the project ducking setting for this render.\"},\"fit\":{\"type\":\"string\",\"description\":\"Fit mode when aspect changes: contain | cover | blur | stretch.\"}},\"required\":[\"project\",\"out\"],\"additionalProperties\":false}",
  "recipe": "{\"type\":\"object\",\"properties\":{\"list\":{\"type\":\"boolean\",\"description\":\"List built-in recipes + the .ncrecipe schema.\"},\"check\":{\"type\":\"string\",\"description\":\"Validate this .ncrecipe file (STRICT: any validation error fails, exit 2).\"},\"run\":{\"type\":\"string\",\"description\":\"Replay this .ncrecipe file on the project (fail-fast; earlier steps stay applied).\"},\"project\":{\"type\":\"string\",\"description\":\"Path to the .ncproj project file.\"},\"dryRun\":{\"type\":\"boolean\",\"description\":\"Preview the run against a throwaway copy; never write the project.\"},\"noSave\":{\"type\":\"boolean\",\"description\":\"Alias for preview mode (same effect as dryRun).\"}},\"required\":[],\"additionalProperties\":false}",
  "feedback-import": "{\"type\":\"object\",\"properties\":{\"project\":{\"type\":\"string\",\"description\":\"Path to the .ncproj project file.\"},\"file\":{\"type\":\"string\",\"description\":\"Path to the review .json file ({format:\\\"novacut-review\\\",version:1,comments:[{time,author,text}],annotations:[]}).\"},\"dryRun\":{\"type\":\"boolean\",\"description\":\"Preview without writing the project.\"},\"noSave\":{\"type\":\"boolean\",\"description\":\"Skip saving (same effect as dryRun).\"}},\"required\":[\"project\",\"file\"],\"additionalProperties\":false}",
  "covers": "{\"type\":\"object\",\"properties\":{\"template\":{\"type\":\"string\",\"description\":\"Cover template: bold-banner | face-circle | arrow-callout | split-compare | big-number (default bold-banner).\"},\"size\":{\"type\":\"string\",\"description\":\"Platform size: youtube (1280x720) | shorts (1080x1920) | igSquare (1080x1080) | igPortrait (1080x1350). Default youtube.\"},\"headline\":{\"type\":\"string\",\"description\":\"Headline text (engine caps at 60 code points).\"},\"subtext\":{\"type\":\"string\",\"description\":\"Supporting line (engine caps at 48 code points).\"},\"number\":{\"type\":\"string\",\"description\":\"big-number numeral (digits/%/./+; the engine sanitizes + caps it).\"},\"palette\":{\"type\":\"string\",\"description\":\"Brand palette id (candy|mint|sunset|ocean|grape|midnight) or a {\\\"from\\\",\\\"to\\\",\\\"accent\\\",\\\"ink\\\"} JSON object.\"},\"variant\":{\"type\":\"integer\",\"minimum\":0,\"description\":\"Single-plan A/B variant index: odd -> mirrored layout + accent bar above.\"},\"variants\":{\"type\":\"integer\",\"minimum\":1,\"maximum\":5,\"description\":\"Emit a deterministic A/B variant set of this many plans instead of one.\"},\"before\":{\"type\":\"string\",\"description\":\"split-compare left panel label.\"},\"after\":{\"type\":\"string\",\"description\":\"split-compare right panel label.\"},\"caption\":{\"type\":\"string\",\"description\":\"big-number caption line.\"}},\"required\":[],\"additionalProperties\":false}"
};

test('legacy catalogue is byte-stable: 20 names in order + pinned inputSchema bytes', async () => {
  const result = await srv.request('tools/list');
  const names = result.tools.map((t) => t.name);
  // S93-A shipped metadata only (exactly the legacy 20). S93-C APPENDS the four
  // action-plane tools AFTER the legacy 20 - the legacy prefix stays byte-stable
  // and in order, the new entries are additive (the S93-C pin below pins them
  // with the same discipline).
  assert.deepEqual(names.slice(0, LEGACY_CATALOGUE_NAMES.length), LEGACY_CATALOGUE_NAMES,
    'the legacy 20 tools must stay first and in order (S93-C is additive-only)');
  assert.deepEqual(names.slice(LEGACY_CATALOGUE_NAMES.length), S93C_NEW_TOOLS,
    'the S93-C tools must be appended after the legacy 20, in order');
  for (const name of LEGACY_CATALOGUE_NAMES) {
    const tool = result.tools.find((t) => t.name === name);
    assert.equal(
      JSON.stringify(tool.inputSchema),
      LEGACY_SCHEMA_BYTES[name],
      `${name}: legacy inputSchema drifted - S93+ is additive-only`
    );
  }
});

// Sprint 93-C (task-158): the SAME pin discipline for the four appended tools -
// exact JSON.stringify(inputSchema) bytes, generated from the live catalogue.
// A later sprint that changes one of these schemas fails here ON PURPOSE.
const S93C_SCHEMA_BYTES = {
  "library-list": "{\"type\":\"object\",\"properties\":{\"engine\":{\"type\":\"string\",\"enum\":[\"looks\",\"luts\",\"textTemplates\",\"textPresets\",\"gradeRecipes\",\"chains\",\"recipes\",\"templates\",\"presets\"],\"description\":\"Library engine id (the nine engines).\"},\"libraryDir\":{\"type\":\"string\",\"description\":\"Directory holding the GUI library files (looks.json, luts.json, ...). Required for the six file engines; defaults to NOVACUT_LIBRARY_DIR when absent.\"}},\"required\":[\"engine\"],\"additionalProperties\":false}",
  "library-apply": "{\"type\":\"object\",\"properties\":{\"project\":{\"type\":\"string\",\"description\":\"Path to the .ncproj project file.\"},\"engine\":{\"type\":\"string\",\"enum\":[\"looks\",\"luts\",\"textTemplates\",\"textPresets\",\"gradeRecipes\",\"chains\",\"recipes\",\"templates\",\"presets\"],\"description\":\"Library engine id.\"},\"entry\":{\"type\":\"string\",\"description\":\"Entry id (chains: the chain name; recipes: the built-in pack id) or the entry name/label.\"},\"targets\":{\"type\":\"array\",\"items\":{\"type\":\"string\"},\"description\":\"Clip ids to apply to (default: every clip on unlocked tracks).\"},\"libraryDir\":{\"type\":\"string\",\"description\":\"Directory holding the GUI library files. Required for the six file engines; defaults to NOVACUT_LIBRARY_DIR when absent.\"},\"dryRun\":{\"type\":\"boolean\",\"description\":\"Preview the apply; never write the project.\"},\"noSave\":{\"type\":\"boolean\",\"description\":\"Skip saving even when not a dry run.\"}},\"required\":[\"project\",\"engine\",\"entry\"],\"additionalProperties\":false}",
  "bundle-export": "{\"type\":\"object\",\"properties\":{\"out\":{\"type\":\"string\",\"description\":\"Path of the bundle JSON file to write (novacut-preset-bundle v1).\"},\"libraryDir\":{\"type\":\"string\",\"description\":\"Directory holding the GUI library files. Required; defaults to NOVACUT_LIBRARY_DIR when absent.\"},\"engines\":{\"type\":\"array\",\"items\":{\"type\":\"string\"},\"description\":\"Restrict to these engine ids (default: all six file engines).\"},\"creator\":{\"type\":\"string\",\"description\":\"Optional honest share-manifest creator label (no telemetry).\"}},\"required\":[\"out\"],\"additionalProperties\":false}",
  "bundle-import": "{\"type\":\"object\",\"properties\":{\"in\":{\"type\":\"string\",\"description\":\"Path of the bundle JSON file to read.\"},\"libraryDir\":{\"type\":\"string\",\"description\":\"Directory the accepted entries land in (required with apply:true; defaults to NOVACUT_LIBRARY_DIR when absent).\"},\"apply\":{\"type\":\"boolean\",\"description\":\"Land the accepted entries into the library files (default false = report only).\"}},\"required\":[\"in\"],\"additionalProperties\":false}"
};

test('S93-C tools are pinned: names in order + exact inputSchema bytes', async () => {
  const result = await srv.request('tools/list');
  for (const name of S93C_NEW_TOOLS) {
    const tool = result.tools.find((t) => t.name === name);
    assert.ok(tool, `S93-C tool "${name}" must exist`);
    assert.equal(
      JSON.stringify(tool.inputSchema),
      S93C_SCHEMA_BYTES[name],
      `${name}: S93-C inputSchema drifted - later sprints are additive-only`
    );
  }
});

test('every tool carries a title and spec-conformant annotations (N53)', async () => {
  const result = await srv.request('tools/list');
  // Tools whose EVERY mode only reads state (worst-mode annotation rule:
  // mixed-mode tools like preset/recipe/marker/shorts are NOT read-only).
  // S93-C adds library-list. bundle-export writes its --out bundle file, so it
  // is destructively annotated (a client must not auto-approve it as read-only).
  const readOnlySet = ['help', 'status', 'validate', 'silence', 'scenes', 'covers', 'library-list'];
  assert.equal(result.tools.length, LEGACY_CATALOGUE_NAMES.length + S93C_NEW_TOOLS.length);
  for (const tool of result.tools) {
    assert.equal(typeof tool.title, 'string', `${tool.name} needs a title`);
    assert.ok(tool.title.length > 0, `${tool.name} title must not be empty`);
    const a = tool.annotations;
    assert.ok(a && typeof a === 'object', `${tool.name} needs annotations`);
    for (const key of ['readOnlyHint', 'destructiveHint', 'openWorldHint']) {
      assert.equal(typeof a[key], 'boolean', `${tool.name} annotations.${key} must be a boolean`);
    }
    assert.equal(a.openWorldHint, false,
      `${tool.name}: every tool rides the LOCAL CLI - openWorldHint must be false`);
    assert.equal(a.readOnlyHint, readOnlySet.includes(tool.name),
      `${tool.name} readOnlyHint must reflect its worst mode`);
    assert.equal(a.destructiveHint, !readOnlySet.includes(tool.name),
      `${tool.name} destructiveHint must complement readOnlyHint`);
  }
});

test('documented S93 deferrals stay absent (macro/queue/report tools; library is COVERED by S93-C)', async () => {
  // S93-C update: the LIBRARY tool class is no longer a deferral - library-list/
  // library-apply/bundle-export/bundle-import ride the new CLI library/bundle
  // commands (pinned above). The remaining deferrals stay accurate: macro.js is
  // renderer session state, the P7 queue/batch surface is GUI-side execution,
  // and health/scale/memory/startup reports are renderer app.js state - none
  // has a headless CLI command to ride. A future sprint that adds one of these
  // tool classes updates this pin deliberately - not by accident.
  const result = await srv.request('tools/list');
  const names = new Set(result.tools.map((t) => t.name));
  for (const banned of [
    'macro', 'macro-play', 'queue', 'batch', 'enqueue',
    'looks', 'grade-recipes', 'text-templates', 'text-presets', 'chains',
    'reports', 'health', 'memory', 'startup'
  ]) {
    assert.ok(!names.has(banned),
      `"${banned}" must not exist until its CLI surface exists (S93-A deferral, S93-C-verified)`);
  }
  // the library class IS present now (the S93-C action plane):
  for (const tool of ['library-list', 'library-apply', 'bundle-export', 'bundle-import']) {
    assert.ok(names.has(tool), `"${tool}" must exist (S93-C action plane)`);
  }
});

test('error taxonomy: invalid-arguments never claims a CLI exit; protocol errors stay distinct', async () => {
  // TOOL plane: schema violations are isError results carrying errorKind
  // 'invalid-arguments' and NO exitCode - nothing was spawned.
  const bad = await srv.request('tools/call', {
    name: 'preset',
    arguments: { project: projectPath, list: 'yes' } // boolean property got a string
  });
  assert.equal(bad.isError, true);
  const p = cliPayload(bad);
  assert.equal(p.ok, false);
  assert.equal(p.command, 'preset');
  assert.equal(p.errorKind, 'invalid-arguments');
  assert.equal(p.exitCode, undefined, 'invalid-arguments must not carry an exitCode (no spawn)');
  assert.match(p.error, /"list" must be a boolean/);
  // PROTOCOL plane: an unknown method is a -32601 JSON-RPC error frame (never
  // an isError tool result), and the server keeps serving afterwards.
  await assert.rejects(
    srv.request('prompts/list'),
    (e) => e instanceof JsonRpcError && e.code === -32601
  );
  const pong = await srv.request('ping');
  assert.deepEqual(pong, {});
});

// ---------------------------------------------------------------------------
// Sprint 93-C (task-158): the ACTION PLANE dogfood - library-list,
// library-apply, bundle-export, bundle-import over the server's own stdio.
// Hermetic + FFmpeg-free: the library/bundle CLI commands are pure Node + file
// I/O. The fixtures are a temp library dir seeded through the engines' OWN
// serializers (imported by file URL) + a synthetic temp project written
// directly (no ffprobe). Each tool call spawns the CLI exactly like a real
// client would, so this exercises the fixedFlags mode pin + the two-plane
// taxonomy end to end.
// ---------------------------------------------------------------------------

// Import one renderer/js engine by file URL (the test file has no helpers.mjs
// `core` binding, so it resolves the module the same way the CLI does).
const coreEngine = (name) => import(pathToFileURL(nodePath.join(ROOT, 'renderer', 'js', `${name}.js`)).href);

let s93cLibDir;
let s93cProject;

before(async () => {
  // Seed a library dir: one look + one pack LUT (the engines' serializers make
  // the files exactly what the GUI's <userData> would hold).
  s93cLibDir = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'novacut-s93c-lib-'));
  const looks = await coreEngine('looks');
  const lut = await coreEngine('lutmanager');
  fs.writeFileSync(nodePath.join(s93cLibDir, 'looks.json'),
    looks.serializeLookLibrary([
      { id: 'teal-pop', name: 'Teal Pop', category: 'cinematic', patch: { exposure: 0.1, saturation: 0.05 } }
    ]));
  fs.writeFileSync(nodePath.join(s93cLibDir, 'luts.json'),
    lut.serializeLutLibrary([{ id: 'teal-orange', name: 'Teal & Orange (saved)', kind: 'pack', path: '' }]));
  // A synthetic project: two video clips on one unlocked track (no media files
  // touched - color/title apply never probe). The media path must be an
  // ABSOLUTE local path (validate.js normalizeProject drops non-absolute media
  // - and clips referencing dropped media - the cli.test.mjs fixture precedent).
  s93cProject = nodePath.join(os.tmpdir(), `novacut-s93c-proj-${Date.now()}.ncproj`);
  const mediaPath = nodePath.join(ROOT, 'testmedia', 'clip1.mp4').replace(/\\/g, '/');
  const clip = (id, start) => ({
    id, mediaId: 'media_a', start, inPoint: 0, duration: 6, speed: 1, volume: 1, opacity: 1, muted: false,
    transform: { x: 0, y: 0, scale: 1, rotation: 0 }, fadeIn: 0, fadeOut: 0,
    title: { on: false, text: '', x: 960, y: 540, size: 64, color: '#ffffff' }, transition: null
  });
  fs.writeFileSync(s93cProject, JSON.stringify({
    format: 'novacut-project', version: 2,
    project: {
      name: 's93c-mcp', width: 1920, height: 1080, fps: 30, preset: 'youtube',
      tracks: [{ id: 'track_v1', kind: 'video', name: 'Video 1', height: 64, muted: false, locked: false, visible: true,
        clips: [clip('clip_a', 0), clip('clip_b', 8)] }],
      media: [{ id: 'media_a', path: mediaPath, name: 'clip1.mp4', kind: 'video', duration: 30, width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true, thumbUrl: null }],
      subtitles: [], subtitleStyle: { on: true, size: 48, color: '#ffffff', bottom: 60, outline: true },
      markers: [], mix: { ducking: false, loudnorm: false, musicVolume: 1, voiceVolume: 1, noiseRemove: false, voicePreset: null }
    }
  }));
});

after(() => {
  if (s93cLibDir) fs.rmSync(s93cLibDir, { recursive: true, force: true });
  if (s93cProject) { try { fs.unlinkSync(s93cProject); } catch { /* gone */ } }
});

test('S93-C library-list: reads a seeded dir, engine-catalog fallback, usage error on a missing dir', async () => {
  const file = await srv.request('tools/call', {
    name: 'library-list', arguments: { engine: 'looks', libraryDir: s93cLibDir }
  });
  assert.notEqual(file.isError, true, JSON.stringify(cliPayload(file)));
  const fp = cliPayload(file);
  assert.equal(fp.ok, true);
  assert.equal(fp.command, 'library');
  assert.equal(fp.data.engine, 'looks');
  assert.equal(fp.data.source, 'library-file');
  assert.equal(fp.data.entries[0].id, 'teal-pop');

  // engine-owned catalog: no dir needed, source engine-catalog
  const cat = await srv.request('tools/call', { name: 'library-list', arguments: { engine: 'presets' } });
  assert.notEqual(cat.isError, true, JSON.stringify(cliPayload(cat)));
  assert.equal(cliPayload(cat).data.source, 'engine-catalog');

  // a missing dir is a usage error (the CLI never guesses)
  const missing = await srv.request('tools/call', {
    name: 'library-list', arguments: { engine: 'looks', libraryDir: nodePath.join(os.tmpdir(), 'novacut-s93c-nope') }
  });
  assert.equal(missing.isError, true);
  assert.equal(cliPayload(missing).errorKind, 'usage-error');
  assert.match(cliPayload(missing).error, /library directory not found/);

  // an unknown engine enum value is rejected BEFORE any CLI spawn
  const bad = await srv.request('tools/call', { name: 'library-list', arguments: { engine: 'nope' } });
  assert.equal(bad.isError, true);
  assert.equal(cliPayload(bad).errorKind, 'invalid-arguments');
  assert.equal(cliPayload(bad).exitCode, undefined);
});

test('S93-C library-apply: mutates the temp project (looks) + dry-run previews', async () => {
  const apply = await srv.request('tools/call', {
    name: 'library-apply',
    arguments: { project: s93cProject, engine: 'looks', entry: 'teal-pop', libraryDir: s93cLibDir }
  });
  assert.notEqual(apply.isError, true, JSON.stringify(cliPayload(apply)));
  const ap = cliPayload(apply);
  assert.equal(ap.ok, true);
  assert.equal(ap.command, 'library');
  assert.equal(ap.data.engine, 'looks');
  assert.equal(ap.data.applied.clips, 2);
  // the save landed: clip.color carries the look patch
  const saved = JSON.parse(fs.readFileSync(s93cProject, 'utf8'));
  const clipA = saved.project.tracks[0].clips.find(c => c.id === 'clip_a');
  assert.equal(clipA.color.on, true);
  assert.equal(clipA.color.exposure, 0.1);

  // dry-run previews without writing
  const before = fs.readFileSync(s93cProject, 'utf8');
  const dry = await srv.request('tools/call', {
    name: 'library-apply',
    arguments: { project: s93cProject, engine: 'looks', entry: 'teal-pop', libraryDir: s93cLibDir, dryRun: true }
  });
  assert.notEqual(dry.isError, true, JSON.stringify(cliPayload(dry)));
  assert.equal(cliPayload(dry).data.dryRun, true);
  assert.equal(fs.readFileSync(s93cProject, 'utf8'), before, 'dry-run must not write');
});

test('S93-C library-apply: templates refuses (usage error, never faked)', async () => {
  const r = await srv.request('tools/call', {
    name: 'library-apply', arguments: { project: s93cProject, engine: 'templates', entry: 'intro' }
  });
  assert.equal(r.isError, true);
  const p = cliPayload(r);
  assert.equal(p.errorKind, 'usage-error');
  assert.match(p.error, /no headless project-apply semantics/);
});

test('S93-C bundle-export -> bundle-import round trip through the server', async () => {
  const bundlePath = nodePath.join(os.tmpdir(), `novacut-s93c-bundle-${Date.now()}.json`);
  // export from the seeded dir
  const ex = await srv.request('tools/call', {
    name: 'bundle-export', arguments: { out: bundlePath, libraryDir: s93cLibDir, creator: 'MCP Round Trip' }
  });
  assert.notEqual(ex.isError, true, JSON.stringify(cliPayload(ex)));
  const ep = cliPayload(ex);
  assert.equal(ep.ok, true);
  assert.equal(ep.command, 'bundle');
  assert.equal(ep.data.report.ok, true, 'a clean library exports with no rejections');
  assert.ok(fs.existsSync(bundlePath), 'the bundle file was written');
  const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
  assert.equal(bundle.format, 'novacut-preset-bundle');
  assert.equal(bundle.manifest.creator, 'MCP Round Trip');

  // import preview (default): the report, nothing written
  const destDir = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'novacut-s93c-dest-'));
  try {
    const preview = await srv.request('tools/call', {
      name: 'bundle-import', arguments: { in: bundlePath, libraryDir: destDir }
    });
    assert.notEqual(preview.isError, true, JSON.stringify(cliPayload(preview)));
    assert.equal(cliPayload(preview).data.dryRun, true);
    assert.equal(fs.existsSync(nodePath.join(destDir, 'looks.json')), false, 'a preview writes nothing');

    // import --apply: the accepted entries land
    const apply = await srv.request('tools/call', {
      name: 'bundle-import', arguments: { in: bundlePath, libraryDir: destDir, apply: true }
    });
    assert.notEqual(apply.isError, true, JSON.stringify(cliPayload(apply)));
    const ap = cliPayload(apply);
    assert.equal(ap.data.dryRun, false);
    assert.ok(fs.existsSync(nodePath.join(destDir, 'looks.json')), 'looks landed');
    assert.ok(fs.existsSync(nodePath.join(destDir, 'luts.json')), 'luts landed');
    assert.equal(ap.data.landed.looks.added, 1);

    // the round-tripped library reads back identically through library-list
    const back = await srv.request('tools/call', {
      name: 'library-list', arguments: { engine: 'looks', libraryDir: destDir }
    });
    assert.notEqual(back.isError, true, JSON.stringify(cliPayload(back)));
    assert.equal(cliPayload(back).data.entries[0].id, 'teal-pop');
  } finally {
    fs.rmSync(destDir, { recursive: true, force: true });
    try { fs.unlinkSync(bundlePath); } catch { /* gone */ }
  }
});

test('S93-C bundle-import: a missing bundle file is a usage error', async () => {
  const r = await srv.request('tools/call', {
    name: 'bundle-import', arguments: { in: nodePath.join(os.tmpdir(), 'novacut-s93c-no-bundle.json') }
  });
  assert.equal(r.isError, true);
  assert.equal(cliPayload(r).errorKind, 'usage-error');
  assert.match(cliPayload(r).error, /bundle file not found/);
});