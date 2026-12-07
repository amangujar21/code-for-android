#!/usr/bin/env node
/**
 * build-manuscript.mjs — Zero-dependency script to stitch novel/chapters/*.md
 * into a single manuscript markdown file and print chapter word-count stats.
 *
 * Usage:
 *   node scripts/build-manuscript.mjs
 *   node scripts/build-manuscript.mjs --dir novel/chapters --out novel/manuscript.md --title "My Novel"
 */

import fs from 'node:fs';
import path from 'node:path';

function stripFrontmatter(raw) {
  return raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim();
}

function countWords(text) {
  const prose = text
    .replace(/^#{1,6}\s.*$/gm, '')
    .replace(/^[-*_]{3,}$/gm, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const m = prose.match(/[A-Za-z0-9]+(?:['’][A-Za-z0-9]+)?/g);
  return m ? m.length : 0;
}

function readWorkingTitle(premisePath) {
  if (!fs.existsSync(premisePath)) return null;
  const raw = fs.readFileSync(premisePath, 'utf8');
  const m = raw.match(/\*\*Working Title:\*\*\s*(.+)/i);
  if (!m) return null;
  const t = m[1].trim();
  return t && !/^\[.*\]$/.test(t) ? t : null;
}

const args = process.argv.slice(2);
let chaptersDir = path.resolve(process.cwd(), 'novel/chapters');
let outPath = path.resolve(process.cwd(), 'novel/manuscript.md');
let title = null;

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--dir' && args[i + 1]) chaptersDir = path.resolve(args[++i]);
  else if (args[i] === '--out' && args[i + 1]) outPath = path.resolve(args[++i]);
  else if (args[i] === '--title' && args[i + 1]) title = args[++i];
}

if (!fs.existsSync(chaptersDir)) {
  console.error(`Chapters directory not found: ${chaptersDir}`);
  process.exit(1);
}

const files = fs
  .readdirSync(chaptersDir)
  .filter((f) => f.endsWith('.md') && !f.startsWith('_') && !f.startsWith('.'))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

if (!files.length) {
  console.error(`No chapter .md files found in ${chaptersDir}`);
  process.exit(1);
}

const bookTitle = title || readWorkingTitle(path.resolve(chaptersDir, '../bible/premise.md')) || 'Manuscript';
const sections = [`# ${bookTitle}`];
let totalWords = 0;
let prevNum = null;
const gaps = [];

console.log(`\nBuilding "${bookTitle}" from ${files.length} chapter file(s):\n`);

files.forEach((file, idx) => {
  const fullPath = path.join(chaptersDir, file);
  const body = stripFrontmatter(fs.readFileSync(fullPath, 'utf8'));
  const words = countWords(body);
  totalWords += words;

  const numMatch = file.match(/^(\d+)/);
  if (numMatch) {
    const num = Number(numMatch[1]);
    if (prevNum !== null && num > prevNum + 1) {
      gaps.push(`gap between ${String(prevNum).padStart(3, '0')} and ${String(num).padStart(3, '0')}`);
    }
    prevNum = num;
  }

  const hasHeading = /^#\s+/.test(body);
  const chapterBlock = hasHeading ? body : `# Chapter ${idx + 1}\n\n${body}`;
  sections.push(chapterBlock);

  console.log(`  ${file.padEnd(28)} ${String(words).padStart(6)}w`);
});

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, sections.join('\n\n') + '\n', 'utf8');

console.log(`  ${'-'.repeat(35)}`);
console.log(`  ${'TOTAL'.padEnd(28)} ${String(totalWords).padStart(6)}w`);
if (gaps.length) {
  console.log(`\nWarning: numbering ${gaps.join('; ')}`);
}
console.log(`\nWrote ${outPath}`);
