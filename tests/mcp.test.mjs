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
import { fileURLToPath } from 'node:url';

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