#!/usr/bin/env node
// Builds the writer brief for one scene (craft rules, voice, taste, premise, cast, ledger, card and the end
// of the previous scene), so none of it passes through Claude's output, and hands it to Gemini:
//
//   chat (default)  writes the brief to novel/.briefs/<scene file> for Claude's `gemini` write tool, which
//                   has the Gemini app on the phone draft the scene on the Gemini chat limits
//   antigravity     sends it to Antigravity's models through `gemini-write` and writes the scene itself
//
//   node scripts/gemini-draft.mjs <card-path | "brief text"> <out-path> [--notes "..."] [--writer chat|antigravity]
//                                 [--model ID] [--words 700-1400] [--dry-run]
//
// --dry-run prints the brief instead. GEMINI_WRITER sets the default writer; GEMINI_WRITE overrides the
// gemini-write command.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const args = process.argv.slice(2);
const flags = {};
const positional = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--dry-run') flags.dryRun = true;
  else if (args[i].startsWith('--')) flags[args[i].slice(2)] = args[++i];
  else positional.push(args[i]);
}
const [input, out] = positional;
if (!input || !out) {
  console.error('usage: node scripts/gemini-draft.mjs <card-path | "brief"> <out-path> [--notes "..."] [--writer chat|antigravity] [--model ID] [--thinking LEVEL] [--words 700-1400] [--dry-run]');
  process.exit(2);
}
if (existsSync(out)) {
  console.error(`gemini-draft: ${out} already exists; pick the next scene number or fix it with /fix instead`);
  process.exit(2);
}

const read = (p) => (existsSync(path.join(root, p)) ? readFileSync(path.join(root, p), 'utf8').trim() : '');
const section = (text, heading) => {
  const m = text.match(new RegExp(`^## ${heading}[^\\n]*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm'));
  return m ? m[1].trim() : '';
};

const card = existsSync(input) ? readFileSync(input, 'utf8').trim() : input.trim();
const chaptersDir = existsSync(path.join(root, 'novel/chapters'))
  ? path.join(root, 'novel/chapters')
  : path.join(root, 'novel/scenes');
const previous = existsSync(chaptersDir)
  ? readdirSync(chaptersDir).filter((f) => /^\d{3}.*\.md$/.test(f) && path.resolve(chaptersDir, f) !== path.resolve(out)).sort().at(-1)
  : null;
const handoff = previous ? readFileSync(path.join(chaptersDir, previous), 'utf8').trimEnd().split('\n').slice(-40).join('\n') : '';
const timelineRaw = read('novel/bible/timeline.md');
const timeline = timelineRaw ? timelineRaw.split('\n').slice(-10).join('\n') : '';

const parts = [
  ['Your job', `You are the prose writer for a novel. Draft ONE scene, about ${flags.words ?? '700-1,400'} words unless the scene card says otherwise.
Output only the scene prose: no title, no heading, no preface, no notes afterwards, no code fences.
Taste rules override the voice guide. Every craft rule below is strict; the draft is machine-checked afterwards for clichés, exclamation marks, stated emotions and italic thoughts.`],
  ['Craft rules', section(read('CLAUDE.md'), 'Craft Rules')],
  ['Voice guide (match its cadence, paragraph weight, restraint and punctuation; do not copy its sentences)', read('novel/bible/voice.md')],
  ['Taste rules (the author\'s corrections; these win)', read('novel/bible/taste.md')],
  ['Premise', read('novel/bible/premise.md')],
  ['Cast', read('novel/bible/cast.md')],
  ['Continuity ledger (current facts; do not contradict)', read('novel/bible/ledger.md')],
  ['Timeline (recent time & location anchors)', timeline],
  [previous ? `End of the previous chapter (${previous}); pick up from here, do not repeat it` : 'Previous chapter', handoff || 'None: this is the first chapter.'],
  ['Scene card', card],
  ...(flags.notes ? [['Notes from the editor', flags.notes]] : []),
];
const brief = parts.filter(([, body]) => body).map(([title, body]) => `## ${title}\n\n${body}`).join('\n\n');

if (flags.dryRun) {
  process.stdout.write(`${brief}\n`);
  process.exit(0);
}

const writer = flags.writer ?? process.env.GEMINI_WRITER ?? 'chat';
if (!['chat', 'antigravity'].includes(writer)) {
  console.error(`gemini-draft: unknown writer "${writer}" (chat or antigravity)`);
  process.exit(2);
}

if (writer === 'chat') {
  const briefFile = path.join('novel', '.briefs', path.basename(out));
  mkdirSync(path.join(root, 'novel', '.briefs'), { recursive: true });
  writeFileSync(path.join(root, briefFile), `${brief}\n`);
  console.log(`Brief ready: ${briefFile} (${brief.split(/\s+/).length} words).`);
  console.log(`Next: call the gemini write tool with prompt_file="${briefFile}" out_file="${out}"` +
    `${flags.model ? ` model="${flags.model}"` : ''}${flags.thinking ? ` thinking="${flags.thinking}"` : ''}.`);
  process.exit(0);
}

const command = process.env.GEMINI_WRITE || 'gemini-write';
const writerArgs = ['--out', out, ...(flags.model ? ['--model', flags.model] : [])];
const run = /\.m?js$/.test(command)
  ? spawnSync(process.execPath, [command, ...writerArgs], { input: brief, stdio: ['pipe', 'inherit', 'inherit'] })
  : spawnSync(command, writerArgs, { input: brief, stdio: ['pipe', 'inherit', 'inherit'] });
if (run.error) {
  console.error(`gemini-draft: could not run ${command}: ${run.error.message}. It ships with the Android app's bridge.`);
  process.exit(1);
}
process.exit(run.status ?? 1);
