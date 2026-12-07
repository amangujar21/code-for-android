import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import WebSocket from 'ws';
import { normalizeUsage, readAntigravityUsage } from '../agy-usage.js';
import { createBridge } from '../server.js';

const TOKEN = 'test-token-0123456789abcdef';

/** `command.data` of a real `agy -p /usage --output-format json` (CLI 1.5.19), with a used-up limit added. */
const USAGE = {
  description: 'Within each group, models share a weekly limit and a 5-hour limit.',
  groups: [
    {
      name: 'Gemini Models',
      description: 'Models within this group: Gemini 4 Neon, Gemini 4 Carbon',
      buckets: [
        { id: 'gemini-weekly', name: 'Weekly Limit Remaining', description: 'You have used some of your weekly limit.', window: 'weekly', remaining_fraction: 0.9818870425224304, reset_time: '2026-12-14T16:57:03Z' },
        // Protobuf JSON leaves the zero out.
        { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', reset_time: '2026-12-07T21:57:03Z' },
      ],
    },
    {
      name: 'Claude and GPT models',
      description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5.5',
      buckets: [
        { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
      ],
    },
  ],
};

/** A stand-in for agy: answers `-p /usage` and `-p /credits` the way FAKE_AGY says. */
function fakeAgy() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fake-agy-'));
  const file = path.join(dir, 'agy.mjs');
  writeFileSync(file, `
const slash = process.argv[process.argv.indexOf('-p') + 1];
const mode = process.env.FAKE_AGY;
const answer = (command, response = '') => console.log(JSON.stringify({ conversation_id: '', status: 'SUCCESS', response, command }));
if (mode === 'hang') setInterval(() => {}, 1000);
else if (mode === 'api-key') {
  answer(undefined, '/usage is not available with a GEMINI_API_KEY. See the key\\'s usage in AI Studio.');
  process.exit(2);
} else if (slash === '/usage') {
  console.log('[agy] a log line before the answer');
  answer({ name: 'usage', data: ${JSON.stringify(USAGE)} });
} else if (slash === '/credits' && mode !== 'no-credits') answer({ name: 'credits', data: { remaining_credits: 120, upgrade_uri: 'https://example.com' } });
else { console.error('credits failed'); process.exit(1); }
`);
  return { command: process.execPath, args: [file] };
}

const read = (mode, extra = {}) => readAntigravityUsage({ ...fakeAgy(), env: { ...process.env, FAKE_AGY: mode }, ...extra });

test('usage limits come from agy\'s /usage, with the credit balance from /credits', async () => {
  const usage = await read('ok');
  assert.equal(usage.description, USAGE.description);
  assert.equal(usage.credits, 120);
  assert.deepEqual(usage.groups.map((g) => g.name), ['Gemini Models', 'Claude and GPT models']);
  assert.deepEqual(usage.groups[0].buckets[0], {
    id: 'gemini-weekly',
    name: 'Weekly Limit Remaining',
    description: 'You have used some of your weekly limit.',
    window: 'weekly',
    remainingFraction: 0.9818870425224304,
    resetsAt: Date.parse('2026-12-14T16:57:03Z'),
  });
  assert.equal(usage.groups[0].buckets[1].remainingFraction, 0, 'a missing fraction is a used-up limit');
  assert.equal(usage.groups[1].buckets[0].resetsAt, null, 'an untouched limit has nothing to refresh');
});

test('a failing /credits still returns the limits', async () => {
  const usage = await read('no-credits');
  assert.equal(usage.credits, null);
  assert.equal(usage.groups.length, 2);
});

test('agy\'s own explanation is the error when it has no quota to show', async () => {
  await assert.rejects(read('api-key'), /not available with a GEMINI_API_KEY/);
});

test('an agy that does not answer is stopped', async () => {
  await assert.rejects(read('hang', { timeoutMs: 1500 }), /did not answer \/usage/);
});

test('normalizeUsage keeps fractions between 0 and 1 and tolerates missing fields', () => {
  const usage = normalizeUsage({ groups: [{ buckets: [{ remaining_fraction: 1.5 }, { remaining_fraction: 'x' }] }] });
  assert.deepEqual(usage.groups[0].buckets.map((b) => b.remainingFraction), [1, 0]);
  assert.equal(usage.groups[0].name, '');
  assert.equal(usage.credits, null);
  assert.deepEqual(normalizeUsage(undefined).groups, []);
});

async function bridgeWith(config) {
  const sdk = { query: () => { throw new Error('not used'); }, listSessions: async () => [] };
  const bridge = createBridge({
    token: TOKEN, sdk, home: os.tmpdir(), bridgeHome: mkdtempSync(path.join(os.tmpdir(), 'usage-test-')),
    sharedStorage: null, wakeLock: null, ...config,
  });
  const port = await bridge.listen(0);
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { authorization: `Bearer ${TOKEN}` } });
  await new Promise((resolve) => ws.once('open', resolve));
  let nextId = 1;
  const request = (type) => new Promise((resolve, reject) => {
    const id = nextId++;
    const onMessage = (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.replyTo !== id) return;
      ws.off('message', onMessage);
      if (msg.ok) resolve(msg.data); else reject(new Error(msg.error));
    };
    ws.on('message', onMessage);
    ws.send(JSON.stringify({ id, type }));
  });
  return { request, close: async () => { ws.close(); await bridge.close(); } };
}

test('antigravity.usage answers with the reader\'s result, one read for requests made meanwhile', async () => {
  let reads = 0;
  const b = await bridgeWith({
    acpClient: { stop() {} },
    antigravityUsage: async () => {
      reads += 1;
      await new Promise((resolve) => setTimeout(resolve, 50));
      return normalizeUsage(USAGE, { remaining_credits: 3 });
    },
  });
  try {
    const [first, second] = await Promise.all([b.request('antigravity.usage'), b.request('antigravity.usage')]);
    assert.equal(reads, 1);
    assert.deepEqual(first, second);
    assert.equal(first.credits, 3);
    await b.request('antigravity.usage');
    assert.equal(reads, 2, 'a later request reads again');
  } finally {
    await b.close();
  }
});

test('antigravity.usage needs the Antigravity CLI', async () => {
  const b = await bridgeWith({ agyPath: null });
  try {
    await assert.rejects(b.request('antigravity.usage'), /not installed/);
  } finally {
    await b.close();
  }
});
