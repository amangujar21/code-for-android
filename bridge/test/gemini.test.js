import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import WebSocket from 'ws';
import { GEMINI_TOOL, GeminiRelay, geminiMcpServer, runGeminiTool } from '../gemini.js';
import { createBridge } from '../server.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const harness = path.join(here, '..', 'claude', 'templates', 'novel-harness');

function workdir() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gemini-'));
  writeFileSync(path.join(dir, 'brief.md'), 'Write about rain.\n');
  return dir;
}

/** A relay whose only client answers every write with [answer] (a function of the push). */
function relayAnswering(answer) {
  const relay = new GeminiRelay();
  const pushes = [];
  relay.addClient((push) => {
    pushes.push(push);
    setImmediate(() => relay.result({ requestId: push.requestId, ...answer(push) }));
  });
  return { relay, pushes };
}

test('the gemini tool sends the prompt, model and thinking level, and writes the reply to the file', async () => {
  const dir = workdir();
  const { relay, pushes } = relayAnswering(() => ({ text: 'The rain came in sideways.\n\nShe let it.', words: 8, seconds: 41, label: 'Neon Medium' }));
  const result = await runGeminiTool(relay, dir, { prompt_file: 'brief.md', out_file: 'scenes/001.md', model: 'neon', thinking: 'medium' });
  assert.equal(result.isError, undefined);
  assert.equal(result.content[0].text, 'Wrote 8 words to scenes/001.md (Gemini Neon Medium, 41s).');
  assert.equal(readFileSync(path.join(dir, 'scenes/001.md'), 'utf8'), 'The rain came in sideways.\n\nShe let it.\n');
  assert.equal(pushes[0].type, 'gemini.write');
  assert.equal(pushes[0].prompt, 'Write about rain.');
  assert.equal(pushes[0].model, 'neon');
  assert.equal(pushes[0].thinking, 'medium');
});

test('the gemini tool reports failures without writing anything', async () => {
  const dir = workdir();
  const off = relayAnswering(() => ({ error: 'the Gemini writer is off' }));
  const r1 = await runGeminiTool(off.relay, dir, { prompt_file: 'brief.md', out_file: 'a.md' });
  assert.equal(r1.isError, true);
  assert.match(r1.content[0].text, /Gemini writer failed: the Gemini writer is off/);
  assert.equal(existsSync(path.join(dir, 'a.md')), false);

  const limit = relayAnswering(() => ({ text: "You've reached your limit. Try again later.", words: 7, seconds: 2 }));
  const r2 = await runGeminiTool(limit.relay, dir, { prompt_file: 'brief.md', out_file: 'b.md' });
  assert.equal(r2.isError, true);
  assert.match(r2.content[0].text, /Gemini says/);

  writeFileSync(path.join(dir, 'taken.md'), 'x');
  const r3 = await runGeminiTool(off.relay, dir, { prompt_file: 'brief.md', out_file: 'taken.md' });
  assert.match(r3.content[0].text, /already exists/);

  const r4 = await runGeminiTool(new GeminiRelay(), dir, { prompt_file: 'brief.md', out_file: 'c.md' });
  assert.match(r4.content[0].text, /not connected/);
});

test('the gemini MCP server is offered to the SDK with one write tool', () => {
  const sdk = {
    tool: (name, description, schema, handler) => ({ name, description, schema, handler }),
    createSdkMcpServer: (config) => ({ type: 'sdk', ...config }),
  };
  const server = geminiMcpServer(sdk, new GeminiRelay(), '/tmp');
  assert.equal(server.name, 'gemini');
  assert.deepEqual(server.tools.map((t) => t.name), ['write']);
  assert.ok(server.tools[0].schema.model.safeParse('carbon').success);
  assert.equal(server.tools[0].schema.thinking.safeParse('extreme').success, false);
  assert.equal(GEMINI_TOOL, 'mcp__gemini__write');
  assert.equal(geminiMcpServer({}, new GeminiRelay(), '/tmp'), null);
});

test('the bridge relays gemini.write to the app and the app answers with gemini.result', async () => {
  const TOKEN = 'test-token-0123456789abcdef';
  let captured;
  const sdk = {
    query: ({ options }) => {
      captured = options;
      return { initializationResult: () => new Promise(() => {}), [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) };
    },
    listSessions: async () => [],
    getSessionMessages: async () => [],
    getSessionInfo: async () => null,
    tool: (name, description, schema, handler) => ({ name, handler }),
    createSdkMcpServer: (config) => config,
  };
  const home = mkdtempSync(path.join(os.tmpdir(), 'bridge-home-'));
  const bridge = createBridge({ token: TOKEN, sdk, home, agyPath: null, wakeLock: null });
  const port = await bridge.listen(0);
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { authorization: `Bearer ${TOKEN}` } });
  await new Promise((r) => ws.once('open', r));
  let nextId = 1;
  const request = (type, params) => ws.send(JSON.stringify({ id: nextId++, type, ...params }));
  // The "app": answers gemini.write pushes.
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'gemini.write') request('gemini.result', { requestId: msg.requestId, text: `Reply to: ${msg.prompt}`, words: 3, seconds: 1, label: 'Hydrogen High' });
  });

  request('session.open', { cwd: home });
  for (let i = 0; i < 50 && !captured; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(captured.allowedTools, ['mcp__gemini__write']);
  const tool = captured.mcpServers.gemini.tools[0];
  writeFileSync(path.join(home, 'brief.md'), 'hello');
  const result = await tool.handler({ prompt_file: 'brief.md', out_file: 'out.md' });
  assert.equal(result.content[0].text, 'Wrote 3 words to out.md (Gemini Hydrogen High, 1s).');
  assert.equal(readFileSync(path.join(home, 'out.md'), 'utf8'), 'Reply to: hello\n');
  ws.close();
  await bridge.close();
});

test('gemini-draft writes the brief for the gemini tool by default', () => {
  const project = mkdtempSync(path.join(os.tmpdir(), 'novel-'));
  cpSync(harness, project, { recursive: true });
  writeFileSync(path.join(project, 'novel/cards/001_open.md'), 'Goal: open the book.\n');
  const r = spawnSync(process.execPath, ['scripts/gemini-draft.mjs', 'novel/cards/001_open.md', 'novel/scenes/001_open.md', '--thinking', 'high'], { cwd: project, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const brief = readFileSync(path.join(project, 'novel/.briefs/001_open.md'), 'utf8');
  assert.match(brief, /^## Your job/);
  assert.match(brief, /Goal: open the book\./);
  assert.match(r.stdout, /prompt_file="novel[\\/].briefs[\\/]001_open\.md" out_file="novel\/scenes\/001_open\.md" thinking="high"/);
  assert.equal(existsSync(path.join(project, 'novel/scenes/001_open.md')), false);
});
