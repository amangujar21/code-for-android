// The Novel Harness template's own scripts: the brief builder, the prose checker, the calibrator and the
// manuscript builder, run the way Claude runs them (in a project copied from the template).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { GeminiRelay, runGeminiTool } from '../gemini.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const harness = path.join(here, '..', 'claude', 'templates', 'novel-harness');

function project() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'novel-'));
  cpSync(harness, dir, { recursive: true });
  return dir;
}

const write = (dir, file, text) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
};

const node = (dir, script, args, env = {}) =>
  spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } });

const draft = (dir, args, env) => node(dir, 'scripts/gemini-draft.mjs', args, env);
const check = (dir, args) => node(dir, 'scripts/prose-check.mjs', args);
const checkJson = (dir, file) => JSON.parse(check(dir, [file, '--json']).stdout)[0];

/** A gemini-write stand-in that writes [reply] to --out. */
function fakeWriter(dir, reply) {
  const tool = path.join(dir, 'fake-gemini-write.mjs');
  writeFileSync(tool, `import { readFileSync, writeFileSync } from 'node:fs';
readFileSync(0, 'utf8');
const out = process.argv[process.argv.indexOf('--out') + 1];
writeFileSync(out, ${JSON.stringify(reply)} + '\\n');
`);
  return tool;
}

// --- gemini-draft.mjs ---------------------------------------------------------------------------------------

test('the brief for a fresh project carries no template examples or unfilled placeholders', () => {
  const dir = project();
  write(dir, 'novel/cards/001_arrival.md', '# Chapter 001: Arrival\n- **POV:** Mara\n- **Notes (optional):** [Specific detail, prop, or line to hit — keep brief]\n');
  const r = draft(dir, ['novel/cards/001_arrival.md', 'novel/chapters/001_arrival.md', '--dry-run']);
  assert.equal(r.status, 0, r.stderr);
  for (const leak of ['Zurich', 'SIG', 'Munich', 'Glock', 'gaze flicked', 'espionage', '<!--', '[Protagonist]', '[Specific detail']) {
    assert.ok(!r.stdout.includes(leak), `brief leaks "${leak}"`);
  }
  for (const empty of ['Premise', 'Cast', 'Continuity ledger', 'Timeline', 'Taste rules']) {
    assert.doesNotMatch(r.stdout, new RegExp(`^## ${empty}`, 'm'), `empty ${empty} section sent`);
  }
  assert.match(r.stdout, /^## Craft rules\n\n- \*\*Close third-person past\.\*\*/m);
  assert.match(r.stdout, /Kessler kept no photographs\./);
  assert.match(r.stdout, /- \*\*POV:\*\* Mara/);
  assert.match(r.stdout, /None: this is the first chapter\./);
});

test('the brief carries what the author wrote in the ledger, timeline, taste and premise', () => {
  const dir = project();
  const ledger = readFileSync(path.join(dir, 'novel/bible/ledger.md'), 'utf8')
    .replace('## Active Threads', '- **Mara** `(C001)` Lisbon; cut left palm, no cash.\n\n## Active Threads')
    .concat('- **C001** `[OPEN]` The letter is unsigned.\n');
  write(dir, 'novel/bible/ledger.md', ledger);
  write(dir, 'novel/bible/timeline.md', `${readFileSync(path.join(dir, 'novel/bible/timeline.md'), 'utf8')}- **C001** | Day 1, 06:10 | Lisbon docks | Finds the letter.\n`);
  write(dir, 'novel/bible/taste.md', `${readFileSync(path.join(dir, 'novel/bible/taste.md'), 'utf8')}- NEVER: "smirked" — plain mouths.\n`);
  write(dir, 'novel/bible/premise.md', readFileSync(path.join(dir, 'novel/bible/premise.md'), 'utf8').replace('[Title]', 'Salt Road'));
  write(dir, 'novel/chapters/001_arrival.md', 'She read it twice.\n');
  write(dir, 'novel/cards/002_road.md', 'Mara leaves Lisbon.\n');
  const r = draft(dir, ['novel/cards/002_road.md', 'novel/chapters/002_road.md', '--dry-run']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /## Continuity ledger[^\n]*\n\nCurrent State:\n- \*\*Mara\*\* `\(C001\)` Lisbon; cut left palm, no cash\.\n\nActive Threads:\n- \*\*C001\*\* `\[OPEN\]` The letter is unsigned\./);
  assert.match(r.stdout, /## Timeline[^\n]*\n\n- \*\*C001\*\* \| Day 1, 06:10 \| Lisbon docks \| Finds the letter\.\n/);
  assert.match(r.stdout, /## Taste rules[^\n]*\n\n- NEVER: "smirked" — plain mouths\.\n/);
  assert.match(r.stdout, /## Premise\n\n# Premise & World[^\n]*\n\n\*\*Working Title:\*\* Salt Road/);
  assert.doesNotMatch(r.stdout, /Keep this file small/);
});

test('a project from before craft.md still sends the craft rules from its CLAUDE.md', () => {
  const dir = project();
  rmSync(path.join(dir, 'novel/bible/craft.md'));
  write(dir, 'CLAUDE.md', '# Novel Writing Harness\n\n## Craft Rules (Match voice)\n- **First person, present tense.**\n\n## Workflow Commands\n- /scene\n');
  const r = draft(dir, ['A brief.', 'novel/chapters/001_a.md', '--dry-run']);
  assert.match(r.stdout, /^## Craft rules\n\n- \*\*First person, present tense\.\*\*\n\n## /m);
});

test('the handoff is the chapter just before the new one, even when a later one exists', () => {
  const dir = project();
  write(dir, 'novel/chapters/001_a.md', 'End of one.\n');
  write(dir, 'novel/chapters/002_b.md', 'End of two.\n');
  write(dir, 'novel/chapters/004_d.md', 'End of four.\n');
  const r = draft(dir, ['A brief.', 'novel/chapters/003_c.md', '--dry-run']);
  assert.match(r.stdout, /## End of the previous chapter \(002_b\.md\)[^\n]*\n\nEnd of two\./);
  assert.ok(!r.stdout.includes('End of four.'));
});

test('--append drafts the next scene of a chapter and adds it after a scene break', () => {
  const dir = project();
  assert.equal(draft(dir, ['A brief.', 'novel/chapters/001_a.md', '--append']).status, 2, 'nothing to append to');

  write(dir, 'novel/chapters/001_a.md', 'First scene.\n\n---\n\nSecond scene ends here.\n');
  const dry = draft(dir, ['Third scene brief.', 'novel/chapters/001_a.md', '--append', '--dry-run']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Draft the NEXT SCENE of a chapter already in progress/);
  assert.match(dry.stdout, /## This chapter so far \(the end of scene 2\); write scene 3[^\n]*\n\nFirst scene\.\n\n---\n\nSecond scene ends here\./);

  const chat = draft(dir, ['Third scene brief.', 'novel/chapters/001_a.md', '--append']);
  assert.equal(chat.status, 0, chat.stderr);
  assert.ok(existsSync(path.join(dir, 'novel/.briefs/001_a.scene3.md')));
  assert.match(chat.stdout, /prompt_file="novel[\\/].briefs[\\/]001_a\.scene3\.md" out_file="novel\/chapters\/001_a\.md" append=true/);

  const tool = fakeWriter(dir, 'Third scene.');
  const agy = draft(dir, ['Third scene brief.', 'novel/chapters/001_a.md', '--append', '--writer', 'antigravity'], { GEMINI_WRITE: tool });
  assert.equal(agy.status, 0, agy.stderr);
  assert.equal(readFileSync(path.join(dir, 'novel/chapters/001_a.md'), 'utf8'), 'First scene.\n\n---\n\nSecond scene ends here.\n\n---\n\nThird scene.\n');
});

// --- the gemini tool's append ---------------------------------------------------------------------------------

test('the gemini tool appends a scene to an existing chapter, and only to an existing one', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gemini-'));
  writeFileSync(path.join(dir, 'brief.md'), 'Next scene.\n');
  const relay = new GeminiRelay();
  relay.addClient((push) => setImmediate(() => relay.result({ requestId: push.requestId, text: 'Scene two.', words: 2, seconds: 3 })));

  const missing = await runGeminiTool(relay, dir, { prompt_file: 'brief.md', out_file: 'ch.md', append: true });
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /does not exist/);

  writeFileSync(path.join(dir, 'ch.md'), 'Scene one.\n');
  const taken = await runGeminiTool(relay, dir, { prompt_file: 'brief.md', out_file: 'ch.md' });
  assert.match(taken.content[0].text, /already exists/);

  const ok = await runGeminiTool(relay, dir, { prompt_file: 'brief.md', out_file: 'ch.md', append: true });
  assert.equal(ok.isError, undefined);
  assert.match(ok.content[0].text, /^Appended 2 words to ch\.md/);
  assert.equal(readFileSync(path.join(dir, 'ch.md'), 'utf8'), 'Scene one.\n\n---\n\nScene two.\n');
});

// --- prose-check.mjs ------------------------------------------------------------------------------------------

test('a physical weight is not abstract filler; an abstract one is', () => {
  const dir = project();
  write(dir, 'c.md', 'He felt the weight of the pistol in his coat.\n\nShe carried the weight of the world.\n');
  const kinds = checkJson(dir, 'c.md').fix.map((f) => [f.line, f.kind]);
  assert.deepEqual(kinds.filter(([, k]) => k === 'abstract filler'), [[3, 'abstract filler']]);
});

test('taste NEVER phrases are FIX items; ALLOW phrases with apostrophes are honoured exactly', () => {
  const dir = project();
  write(dir, 'novel/bible/taste.md', [
    '# Author Taste',
    '- NEVER: "smirked" — plain mouths.',
    '- NEVER: stock looks — e.g. "gaze locked" → "he looked"',
    '- PREFER: concrete makes — e.g. "his gun" → "the Glock"',
    '- ALLOW: "breath he didn\'t know" — Victor\'s tell, don\'t flag it',
    '',
  ].join('\n'));
  write(dir, 'c.md', [
    'Brandt smirked at the folder.',
    '',
    'His gaze locked on the door. He looked anyway. He took his gun.',
    '',
    'He let out the breath he didn’t know he was holding.',
    '',
    'His jaw tightened.',
    '',
  ].join('\n'));
  const res = checkJson(dir, 'c.md');
  const taste = res.fix.filter((f) => f.kind === 'taste NEVER').map((f) => f.detail.match(/^"([^"]+)"/)[1]);
  assert.deepEqual(taste, ['smirked', 'gaze locked']);
  assert.ok(!res.fix.some((f) => /breath/.test(f.detail)), 'the ALLOW line (with apostrophes) suppresses the cliché');
  assert.ok(res.fix.some((f) => /jaw tightened/.test(f.detail)), 'and nothing else');
});

test('an unquoted ALLOW line gets a note instead of silently doing nothing', () => {
  const dir = project();
  write(dir, 'novel/bible/taste.md', '- ALLOW: exclamations in dialogue — the author likes them\n');
  write(dir, 'c.md', 'He waited.\n');
  const r = check(dir, ['c.md']);
  assert.match(r.stderr, /has no quoted phrase/);
});

test('the fragment antithesis ("Not anger. Something colder.") counts as a "not X, it was Y" turn', () => {
  const dir = project();
  write(dir, 'c.md', 'He stood. Not anger. Something colder.\n\nThe room held. Not fear. Just arithmetic.\n');
  const res = checkJson(dir, 'c.md');
  assert.ok(res.watch.some((w) => w.kind === 'antithesis-crutch' && /Not anger/.test(w.detail)), JSON.stringify(res.watch));
});

test('a chapter that opens on a --- scene break is prose; real frontmatter is still skipped', () => {
  const dir = project();
  write(dir, 'break.md', '---\n\nShe ran for the stairs.\n\n---\n\nHe waited by the car.\n');
  assert.equal(checkJson(dir, 'break.md').words, 10);
  write(dir, 'front.md', '---\ntitle: One\npov: Mara\n---\n\nShe ran for the stairs.\n');
  assert.equal(checkJson(dir, 'front.md').words, 5);
});

test('--book finds phrases that recur across chapters, same-shaped endings and habits in most chapters', () => {
  const dir = project();
  const chapter = (n, middle, turn = '') =>
    write(dir, `novel/chapters/00${n}_c.md`, `Chapter ${n} opens on the quay.\n\n${middle}\n\n${turn}The van pulled away from the kerb at last.\n\nShe stayed.\n`);
  chapter(1, 'He checked the exits twice before sitting down.', 'It wasn’t fear. It was arithmetic.\n\n');
  chapter(2, 'Rain on the roof. He checked the exits twice before sitting.', 'Not anger. Something colder.\n\n');
  chapter(3, 'She checked the exits twice before sitting at the bar.');
  chapter(4, 'Nothing moved on the water.');
  const r = check(dir, ['--book', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const res = JSON.parse(r.stdout);
  assert.equal(res.chapters, 4);
  const phrases = res.watch.filter((w) => w.kind === 'recurring-phrase').map((w) => w.detail);
  assert.ok(phrases.some((d) => d.startsWith('"checked the exits twice before') && /in 3 chapters \(001, 002, 003\)/.test(d)), phrases.join('\n'));
  assert.ok(phrases.some((d) => /van pulled away from the/.test(d) && /in 4 chapters/.test(d)), phrases.join('\n'));
  assert.equal(phrases.filter((d) => /exits twice/.test(d)).length, 1, 'overlapping windows of one phrase are reported once');
  assert.ok(res.watch.some((w) => w.kind === 'same-ending' && /4 of 4 chapters/.test(w.detail)));
  assert.ok(res.watch.some((w) => w.kind === 'antithesis-habit' && /2 of 4 chapters \(001×1, 002×1\)/.test(w.detail)));
});

// --- calibrate.py and build-manuscript.mjs -------------------------------------------------------------------

const python = ['python3', 'python'].find((p) => spawnSync(p, ['--version'], { encoding: 'utf8' }).status === 0);

test('calibrate.py measures sentences and paragraphs the way the checker does', { skip: !python && 'no python' }, () => {
  const dir = project();
  const paragraphs = [];
  for (let i = 0; i < 12; i++) {
    paragraphs.push(`Mr. Hale crossed the yard at 6 a.m. and stopped – briefly – by the gate number ${i}.`);
    paragraphs.push('He waited.');
    paragraphs.push('‘Where?’ she asked. ‘The yard.’ He pointed at the gate, then at the wall behind it, then at nothing at all.');
  }
  write(dir, 'corpus/001.md', `${paragraphs.join('\n\n')}\n`);
  const cal = spawnSync(python, ['scripts/calibrate.py', 'corpus'], { cwd: dir, encoding: 'utf8' });
  assert.equal(cal.status, 0, cal.stderr);
  const profile = JSON.parse(cal.stdout);
  const stats = checkJson(dir, 'corpus/001.md').stats;
  assert.equal(profile.sentenceWords.baselineMedian, stats.sentMedian);
  assert.equal(profile.paragraphWords.baselineMedian, stats.paraMedian);
  assert.equal(profile.paragraphWords.singleSentencePctBaseline, stats.singleSentPct);
});

test('build-manuscript stitches chapters in numeric order and reports a gap', () => {
  const dir = project();
  write(dir, 'novel/chapters/010_late.md', 'Ten.\n');
  write(dir, 'novel/chapters/002_two.md', '# The Road\n\nTwo.\n');
  write(dir, 'novel/chapters/001_one.md', 'One.\n');
  const r = node(dir, 'scripts/build-manuscript.mjs', ['--title', 'Salt Road']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /gap between 002 and 010/);
  assert.equal(readFileSync(path.join(dir, 'novel/manuscript.md'), 'utf8'),
    '# Salt Road\n\n# Chapter 1\n\nOne.\n\n# The Road\n\nTwo.\n\n# Chapter 3\n\nTen.\n');
});
