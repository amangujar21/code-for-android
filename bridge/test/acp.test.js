import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import { AcpClient, toolUseBlock } from '../acp.js';
import { createBridge } from '../server.js';

const TOKEN = 'test-token-0123456789abcdef';
const fakeAgent = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'fake-acp-agent.mjs');

/** The Agent SDK is not used by Antigravity sessions; listing Claude's sessions finds none. */
const sdk = {
  query: () => { throw new Error('not used'); },
  listSessions: async () => [],
  getSessionMessages: async () => [],
  getSessionInfo: async () => null,
};

function client(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { authorization: `Bearer ${TOKEN}` } });
  const pending = new Map();
  const events = [];
  const waiters = [];
  let nextId = 1;
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.replyTo !== undefined) {
      pending.get(msg.replyTo)?.(msg);
      pending.delete(msg.replyTo);
      return;
    }
    events.push(msg);
    for (const w of [...waiters]) {
      if (w.predicate(msg)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(msg);
      }
    }
  });
  return {
    events,
    opened: new Promise((resolve) => ws.once('open', resolve)),
    async request(type, params = {}) {
      const id = nextId++;
      ws.send(JSON.stringify({ id, type, ...params }));
      const reply = await new Promise((resolve) => pending.set(id, resolve));
      if (!reply.ok) throw new Error(reply.error);
      return reply.data;
    },
    waitFor(predicate) {
      const hit = events.find(predicate);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve) => waiters.push({ predicate, resolve }));
    },
    close: () => ws.close(),
  };
}

const sdkMessages = (c, type) => c.events.filter((m) => m.event?.type === 'sdk' && m.event.message.type === type).map((m) => m.event.message);
const isResult = (m) => m.event?.type === 'sdk' && m.event.message.type === 'result';

let bridge, port;

before(async () => {
  const acpClient = new AcpClient({ command: process.execPath, args: [fakeAgent], cwd: os.tmpdir() });
  bridge = createBridge({
    token: TOKEN, sdk, home: os.tmpdir(), bridgeHome: mkdtempSync(path.join(os.tmpdir(), 'acp-test-')),
    sharedStorage: null, wakeLock: null, acpClient,
  });
  port = await bridge.listen(0);
});

after(() => bridge.close());

test('hello says Antigravity is available', async () => {
  const c = client(port);
  await c.opened;
  const hello = await c.request('hello', { token: TOKEN });
  assert.deepEqual(hello.agents, { claude: true, antigravity: true });
  c.close();
});

test('an Antigravity turn arrives as Agent SDK messages, with its permission request', async () => {
  const c = client(port);
  await c.opened;
  const opened = await c.request('session.open', { agent: 'antigravity', cwd: os.tmpdir() });
  assert.equal(opened.sessionId, 'acp-new-1', 'the session takes the id Antigravity chose');
  assert.equal(opened.agent, 'antigravity');
  assert.equal(opened.mode, 'default');
  assert.deepEqual(opened.models.map((m) => [m.value, m.displayName, m.supportedEffortLevels]),
    [['neon', 'Gemini Neon', ['low', 'high']], ['flash', 'Gemini Flash', ['low', 'high']]]);
  assert.equal(opened.model, 'neon');
  assert.equal(opened.effort, 'high');

  await c.request('user.message', { sessionId: opened.sessionId, text: 'what machine is this?' });
  const ask = await c.waitFor((m) => m.event?.type === 'permission.request');
  assert.equal(ask.event.toolName, 'Bash');
  assert.equal(ask.event.input.command, 'uname -m', 'the request is filled in from the earlier tool_call');
  assert.equal(ask.event.suggestions.length, 1, 'allow_always is on offer');
  await c.waitFor((m) => m.event?.type === 'state' && m.event.state === 'waiting_permission');
  await c.request('permission.response', { sessionId: opened.sessionId, requestId: ask.event.requestId, decision: 'allow' });
  await c.waitFor(isResult);

  const streamed = sdkMessages(c, 'stream_event').map((m) => m.event.type);
  assert.ok(streamed.includes('content_block_delta'), 'text is streamed');
  const assistant = sdkMessages(c, 'assistant');
  assert.deepEqual(assistant[0].message.content, [{ type: 'thinking', thinking: 'Thinking.' }, { type: 'text', text: 'Let me check.' }]);
  assert.deepEqual(assistant[1].message.content[0], {
    type: 'tool_use', id: 'call-1', name: 'Bash', input: { command: 'uname -m', description: 'Show the architecture' },
  });
  assert.equal(assistant[2].message.content[0].text, 'It is aarch64.');
  const toolResult = sdkMessages(c, 'user')[0].message.content[0];
  assert.deepEqual(toolResult, { type: 'tool_result', tool_use_id: 'call-1', content: 'aarch64', is_error: false });
  assert.equal(sdkMessages(c, 'result')[0].subtype, 'success');
  await c.waitFor((m) => m.event?.type === 'state' && m.event.state === 'idle');

  // Models and thinking levels go through Antigravity's config options.
  await c.request('set.model', { sessionId: opened.sessionId, model: 'flash' });
  await c.request('set.effort', { sessionId: opened.sessionId, effort: 'low' });
  const settled = await c.waitFor((m) => m.event?.type === 'state' && m.event.model === 'flash' && m.event.effort === 'low');
  assert.ok(settled);
  await assert.rejects(c.request('set.effort', { sessionId: opened.sessionId, effort: 'max' }), /no "max" thinking level/);

  // Modes map to Antigravity's own ids; ones it lacks are refused.
  await c.request('set.mode', { sessionId: opened.sessionId, mode: 'plan' });
  await assert.rejects(c.request('set.mode', { sessionId: opened.sessionId, mode: 'acceptEdits' }), /no "acceptEdits" mode/);
  c.close();
});

test('an authentication error shows the sign-in card', async () => {
  const c = client(port);
  await c.opened;
  const { sessionId } = await c.request('session.open', { sessionId: 'acp-new-1' });
  await c.request('user.message', { sessionId, text: 'please fail' });
  await c.waitFor(isResult);
  assert.ok(sdkMessages(c, 'assistant').some((m) => m.error === 'authentication_failed'));
  assert.equal(sdkMessages(c, 'result').at(-1).is_error, true);
  c.close();
});

test('sessions.list includes Antigravity sessions, which resume with their history', async () => {
  const c = client(port);
  await c.opened;
  const { sessions } = await c.request('sessions.list', {});
  const old = sessions.find((s) => s.sessionId === 'acp-old-1');
  assert.equal(old.agent, 'antigravity');
  assert.equal(old.summary, 'Earlier chat');
  assert.ok(!sessions.some((s) => s.sessionId === 'acp-signin'), 'the conversation sign-in leaves behind is hidden');

  const opened = await c.request('session.open', { sessionId: 'acp-old-1' });
  assert.equal(opened.agent, 'antigravity');
  assert.deepEqual(opened.history.map((m) => [m.type, m.message.content[0].text]), [['user', 'What is 2+2?'], ['assistant', 'It is 4.']]);
  await assert.rejects(c.request('session.rename', { sessionId: 'acp-old-1', title: 'x' }), /not supported/);
  c.close();
});

test('tool calls map onto the tool names the app renders', () => {
  assert.deepEqual(toolUseBlock({ toolCallId: 'a', kind: 'edit', content: [{ type: 'diff', path: '/x.txt', oldText: 'a', newText: 'b' }] }).input,
    { file_path: '/x.txt', old_string: 'a', new_string: 'b' });
  assert.equal(toolUseBlock({ toolCallId: 'b', kind: 'edit', content: [{ type: 'diff', path: '/y.txt', newText: 'new' }] }).name, 'Write');
  assert.deepEqual(toolUseBlock({ toolCallId: 'c', kind: 'read', locations: [{ path: '/z' }] }), { type: 'tool_use', id: 'c', name: 'Read', input: { file_path: '/z' } });
  assert.equal(toolUseBlock({ toolCallId: 'd', kind: 'other', title: 'Think hard' }).name, 'Think hard');
});
