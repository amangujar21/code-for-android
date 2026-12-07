#!/usr/bin/env node
// Builds the writer brief for one chapter (craft rules, voice, taste, premise, cast, ledger, timeline, card and
// the end of the previous chapter), so none of it passes through Claude's output, and hands it to Gemini:
//
//   chat (default)  writes the brief to novel/.briefs/<chapter file> for Claude's `gemini` write tool, which
//                   has the Gemini app on the phone draft the chapter on the Gemini chat limits
//   antigravity     sends it to Antigravity's models through `gemini-write` and writes the chapter itself
//
//   node scripts/gemini-draft.mjs <card-path | "brief text"> <out-path> [--append] [--notes "..."]
//                                 [--writer chat|antigravity] [--model ID] [--thinking LEVEL] [--words 700-1400]
//                                 [--dry-run]
//
// --append drafts the next scene of an existing chapter (<out-path> must exist): the handoff is the end of that
// chapter, and the scene is added after a --- break. --dry-run prints the brief instead. GEMINI_WRITER sets the
// default writer; GEMINI_WRITE overrides the gemini-write command.
//
// Only what the author wrote reaches Gemini: HTML comments (the templates' examples) and unfilled [placeholder]
// lines are dropped, and the ledger, timeline and taste files are cut down to their entries.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const args = process.argv.slice(2);
const flags = {};
const positional = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--dry-run') flags.dryRun = true;
  else if (args[i] === '--append') flags.append = true;
  else if (args[i].startsWith('--')) flags[args[i].slice(2)] = args[++i];
  else positional.push(args[i]);
}
const [input, out] = positional;
if (!input || !out) {
  console.error('usage: node scripts/gemini-draft.mjs <card-path | "brief"> <out-path> [--append] [--notes "..."] [--writer chat|antigravity] [--model ID] [--thinking LEVEL] [--words 700-1400] [--dry-run]');
  process.exit(2);
}
if (flags.append && !existsSync(out)) {
  console.error(`gemini-draft: ${out} does not exist; --append adds the next scene to a chapter that is already drafted`);
  process.exit(2);
}
if (!flags.append && existsSync(out)) {
  console.error(`gemini-draft: ${out} already exists; pick the next chapter number, add a scene with --append, or fix it with /fix`);
  process.exit(2);
}

/** A placeholder line from the templates: only a heading/list marker or **Label:**, then [...] or "...". */
const isPlaceholder = (line) => {
  const rest = line
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+)?/, '')
    .replace(/^\*\*[^*]*\*\*:?/, '')
    .trim();
  return /^(?:\[[^\]]*\]|\.{3}|…)(?:\s*(?:\[[^\]]*\]|\.{3}|…))*[.:,;]?$/.test(rest);
};
const headingLevel = (line) => (line.match(/^\s*(#{1,6})\s/) || [, ''])[1].length;
/**
 * What the author wrote: no HTML comments, no unfilled placeholders, no heading left with nothing under it
 * (before the next heading of the same or a higher level); '' when only headings would be left.
 */
const clean = (text) => {
  const lines = text.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/).filter((l) => !isPlaceholder(l));
  const kept = lines.filter((line, i) => {
    const level = headingLevel(line);
    if (!level) return true;
    const next = lines.slice(i + 1).find((l) => l.trim());
    return next !== undefined && (!headingLevel(next) || headingLevel(next) > level);
  });
  const body = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return kept.some((l) => l.trim() && !headingLevel(l)) ? body : '';
};
const read = (p) => (existsSync(path.join(root, p)) ? clean(readFileSync(path.join(root, p), 'utf8')) : '');
const section = (text, heading) => {
  const m = text.match(new RegExp(`^## ${heading}[^\\n]*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm'));
  return m ? m[1].trim() : '';
};
const entries = (text) => text.split('\n').filter((l) => /^\s*[-*]\s+\S/.test(l));

const card = existsSync(input) ? clean(readFileSync(input, 'utf8')) : input.trim();
const chaptersDir = existsSync(path.join(root, 'novel/chapters'))
  ? path.join(root, 'novel/chapters')
  : path.join(root, 'novel/scenes');
const tail = (file) => readFileSync(file, 'utf8').trimEnd().split('\n').slice(-40).join('\n');
const SCENE_BREAK = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;

let handoffTitle;
let handoff;
let sceneNumber = null;
if (flags.append) {
  sceneNumber = readFileSync(out, 'utf8').split(/\r?\n/).filter((l) => SCENE_BREAK.test(l)).length + 2;
  handoffTitle = `This chapter so far (the end of scene ${sceneNumber - 1}); write scene ${sceneNumber}, which follows it. Do not repeat it`;
  handoff = tail(out);
} else {
  // The chapter just before this one, even when a later chapter is already drafted.
  const previous = existsSync(chaptersDir)
    ? readdirSync(chaptersDir).filter((f) => /^\d{3}.*\.md$/.test(f) && f < path.basename(out)).sort().at(-1)
    : null;
  handoffTitle = previous ? `End of the previous chapter (${previous}); pick up from here, do not repeat it` : 'Previous chapter';
  handoff = previous ? tail(path.join(chaptersDir, previous)) : 'None: this is the first chapter.';
}

const ledgerText = read('novel/bible/ledger.md');
const ledger = ['Current State', 'Active Threads']
  .map((h) => [h, section(ledgerText, h)])
  .filter(([, body]) => entries(body).length)
  .map(([h, body]) => `${h}:\n${entries(body).join('\n')}`)
  .join('\n\n');
const timeline = entries(read('novel/bible/timeline.md')).slice(-10).join('\n');
const taste = entries(read('novel/bible/taste.md')).filter((l) => /^\s*[-*]\s+(?:NEVER|PREFER|ALLOW)\s*:/i.test(l)).join('\n');
// Craft rules belong to the author (novel/bible/craft.md); projects from before 0.7.7 keep them in CLAUDE.md.
const craft = read('novel/bible/craft.md').replace(/^#\s.*\n*/, '') || section(read('CLAUDE.md'), 'Craft Rules');

const words = flags.words ?? (flags.append ? '400-900' : '700-1,400');
const job = flags.append
  ? `You are the prose writer for a novel. Draft the NEXT SCENE of a chapter already in progress, about ${words} words unless the card says otherwise. It follows straight on from the text under "This chapter so far".`
  : `You are the prose writer for a novel. Draft ONE chapter, about ${words} words unless the card says otherwise. If the card lists more than one scene, separate them with a line holding only ---.`;
const parts = [
  ['Your job', `${job}
Output only the prose: no title, no heading, no preface, no notes afterwards, no code fences.
Taste rules override the voice guide. Every craft rule below is strict; the draft is machine-checked afterwards for clichés, exclamation marks, stated emotions, italic thoughts and the phrases the taste rules ban.
The continuity ledger and timeline are facts already established in the book: do not contradict them.`],
  ['Craft rules', craft],
  ['Voice guide (match its cadence, paragraph weight, restraint and punctuation; do not copy its sentences)', read('novel/bible/voice.md')],
  ['Taste rules (the author\'s corrections; these win)', taste],
  ['Premise', read('novel/bible/premise.md')],
  ['Cast', read('novel/bible/cast.md')],
  ['Continuity ledger (current facts; do not contradict)', ledger],
  ['Timeline (recent time & location anchors)', timeline],
  [handoffTitle, handoff],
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

const stem = path.basename(out, '.md');
const briefName = flags.append ? `${stem}.scene${sceneNumber}.md` : path.basename(out);
const briefFile = path.join('novel', '.briefs', briefName);
mkdirSync(path.join(root, 'novel', '.briefs'), { recursive: true });

if (writer === 'chat') {
  writeFileSync(path.join(root, briefFile), `${brief}\n`);
  console.log(`Brief ready: ${briefFile} (${brief.split(/\s+/).length} words).`);
  console.log(`Next: call the gemini write tool with prompt_file="${briefFile}" out_file="${out}"` +
    `${flags.append ? ' append=true' : ''}${flags.model ? ` model="${flags.model}"` : ''}${flags.thinking ? ` thinking="${flags.thinking}"` : ''}.`);
  process.exit(0);
}

// Antigravity writes a new file; an appended scene goes to a scratch file first, then onto the chapter.
const target = flags.append ? path.join(root, 'novel', '.briefs', `${stem}.scene${sceneNumber}.out.md`) : out;
if (flags.append) rmSync(target, { force: true });
const command = process.env.GEMINI_WRITE || 'gemini-write';
const writerArgs = ['--out', target, ...(flags.model ? ['--model', flags.model] : [])];
const run = /\.m?js$/.test(command)
  ? spawnSync(process.execPath, [command, ...writerArgs], { input: brief, stdio: ['pipe', 'inherit', 'inherit'] })
  : spawnSync(command, writerArgs, { input: brief, stdio: ['pipe', 'inherit', 'inherit'] });
if (run.error) {
  console.error(`gemini-draft: could not run ${command}: ${run.error.message}. It ships with the Android app's bridge.`);
  process.exit(1);
}
if (run.status === 0 && flags.append) {
  const scene = readFileSync(target, 'utf8').trim();
  // A blank line before the rule, or Markdown reads the paragraph above it as a heading.
  writeFileSync(out, `${readFileSync(out, 'utf8').trimEnd()}\n\n---\n\n${scene}\n`);
  rmSync(target, { force: true });
  console.log(`gemini-draft: appended scene ${sceneNumber} to ${out}`);
}
process.exit(run.status ?? 1);
