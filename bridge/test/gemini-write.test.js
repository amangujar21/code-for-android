import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const here = path.dirname(fileURLToPath(import.meta.url));
const tool = path.join(here, '..', 'tools', 'gemini-write.mjs');
const fakeAgent = path.join(here, '..', 'tools', 'fake-acp-agent.mjs');
const harness = path.join(here, '..', 'claude', 'templates', 'novel-harness');
const env = { ...process.env, AGY_BIN: fakeAgent, GEMINI_WRITER_CWD: mkdtempSync(path.join(os.tmpdir(), 'gw-cwd-')) };

const run = (args, input = '', extra = {}) =>
  spawnSync(process.execPath, [tool, ...args], { input, encoding: 'utf8', env: { ...env, ...extra } });

test('gemini-write returns the answer after refusing tool use', () => {
  const r = run([], 'Write a line.');
  assert.equal(r.status, 0, r.stderr);
  // The fake agent asks to run a command; refused, it ends with "Not allowed."
  assert.equal(r.stdout.trim(), 'Not allowed.');
  assert.match(r.stderr, /refused 1 tool request/);
});

test('gemini-write writes --out and picks a model', () => {
  const out = path.join(mkdtempSync(path.join(os.tmpdir(), 'gw-out-')), 'scenes', 'x.md');
  const r = run(['--out', out, '--model', 'flash'], 'Write a line.');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(out, 'utf8'), 'Not allowed.\n');
  assert.match(r.stderr, /^gemini-write: flash,/m);
});

test('gemini-write lists models and rejects unknown ones', () => {
  const list = run(['--list-models']);
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /^neon\tGemini Neon\t\(current\)$/m);
  assert.match(list.stdout, /^flash\tGemini Flash$/m);
  const bad = run(['--model', 'nope'], 'hi');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /no model "nope".*neon, flash/);
});

test('gemini-write reports a missing sign-in with exit code 3', () => {
  const r = run([], 'please fail');
  assert.equal(r.status, 3);
  assert.match(r.stderr, /not signed in/);
});

test('gemini-write refuses an empty prompt', () => {
  assert.equal(run([], '   ').status, 2);
});

test('gemini-draft builds the brief from the bible and hands it to gemini-write', () => {
  const project = mkdtempSync(path.join(os.tmpdir(), 'novel-'));
  cpSync(harness, project, { recursive: true });
  writeFileSync(path.join(project, 'novel/chapters/001_first.md'), 'Old line.\nLast line of chapter one.\n');
  writeFileSync(path.join(project, 'novel/cards/002_next.md'), 'Goal: the second chapter.\n');
  // One real entry each: sections the author has not filled in are left out of the brief.
  writeFileSync(path.join(project, 'novel/bible/taste.md'), '- NEVER: "smirked"\n');
  writeFileSync(path.join(project, 'novel/bible/ledger.md'), '## Current State\n- **Mara** `(C001)` Lisbon.\n');
  writeFileSync(path.join(project, 'novel/bible/timeline.md'), '- **C001** | Day 1 | Lisbon | Arrives.\n');
  const draft = (args) => spawnSync(process.execPath, ['scripts/gemini-draft.mjs', ...args], {
    cwd: project, encoding: 'utf8', env: { ...env, GEMINI_WRITE: tool },
  });

  const dry = draft(['novel/cards/002_next.md', 'novel/chapters/002_next.md', '--notes', 'Keep it short.', '--dry-run']);
  assert.equal(dry.status, 0, dry.stderr);
  for (const heading of ['Your job', 'Craft rules', 'Voice guide', 'Taste rules', 'Continuity ledger', 'Timeline', 'Scene card', 'Notes from the editor']) {
    assert.match(dry.stdout, new RegExp(`^## ${heading}`, 'm'));
  }
  assert.match(dry.stdout, /End of the previous chapter \(001_first\.md\)[\s\S]*Last line of chapter one\./);
  assert.match(dry.stdout, /Goal: the second chapter\./);
  assert.match(dry.stdout, /Close third-person past/);

  const real = draft(['novel/cards/002_next.md', 'novel/chapters/002_next.md', '--writer', 'antigravity']);
  assert.equal(real.status, 0, real.stderr);
  assert.equal(readFileSync(path.join(project, 'novel/chapters/002_next.md'), 'utf8'), 'Not allowed.\n');

  const again = draft(['novel/cards/002_next.md', 'novel/chapters/002_next.md', '--writer', 'antigravity']);
  assert.equal(again.status, 2, 'never overwrites a drafted chapter');
  assert.ok(existsSync(path.join(project, 'novel/chapters/002_next.md')));
});
