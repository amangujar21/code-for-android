# Novel Harness

A lean, economical Claude Code harness for drafting fiction chapter-by-chapter without subagent bloat or AI-slop drift. Each chapter lives in its own `.md` file under `novel/chapters/`. The checker's limits were measured from a published thriller (114,669 words analysed); re-measure them from your own book with `scripts/calibrate.py`.

## Layout
- [CLAUDE.md](CLAUDE.md) — Core workflow and context budget.
- `.claude/commands/` — Slash commands: `/scene`, `/fix`, `/options`, `/ledger`, `/cold-read`.
- `scripts/gemini-draft.mjs` — Sends the chapter brief (craft rules, bible, card, ledger, timeline, end of the previous chapter) to Gemini, so drafting uses Google's quota; Claude then reads the draft once for continuity and fixes. Only what you wrote is sent: template comments and unfilled `[placeholders]` are dropped. Default: writes the brief to `novel/.briefs/` for Claude's `gemini` write tool, which has the Gemini app on the phone draft it on your Gemini chat limits (model `auto`/`hydrogen`/`neon`/`carbon`, thinking `low`/`medium`/`high`). `--writer antigravity` uses Antigravity's models (`gemini-write`). `--append` drafts the next scene of an existing chapter.
- `scripts/prose-check.mjs` — Zero-dependency deterministic prose & voice-drift checker (reads thresholds from `novel/bible/voice-profile.json`; flags the quoted phrases of `NEVER:` rules in `novel/bible/taste.md` and skips those of `ALLOW:` rules). `--book` checks across all chapters for recurring phrases, same-shaped endings and habits.
- `scripts/calibrate.py` — Re-measure stylometric baselines from any `.epub`, `.md`, or `.txt` corpus (counted the same way the checker counts).
- `scripts/build-manuscript.mjs` — Stitch `novel/chapters/*.md` into a single `novel/manuscript.md` with chapter headings and word-count stats.
- `novel/bible/` — Stable, cache-friendly story core (all of it yours; updating the harness never touches it):
  - `craft.md` — The craft rules every chapter follows (POV, rhythm, punctuation, scene focus). Set up for a close-third thriller: rewrite for your genre.
  - `voice.md` — ~600-word voice anchor (character/interiority, dialogue, action).
  - `voice-profile.json` — Measured baselines & per-1k-word ceilings.
  - `taste.md` — Your corrections as terse NEVER/PREFER/ALLOW rules; grows from `/fix` notes and overrides `voice.md` and the checker.
  - `premise.md` — 1-page premise & rules (fill in for your book).
  - `cast.md` — 2–3 lines per character (fill in for your book).
  - `ledger.md` — Active `Current State` (updated in place) + `Active Threads & Facts` (replaces plot summaries).
  - `ledger-archive.md` — Resolved and superseded ledger lines (never read during drafting).
  - `timeline.md` — 1-line-per-chapter chronological time & location anchor.
- `novel/cards/` — Short chapter/scene cards (`_template.md`).
- `novel/chapters/` — Drafted chapters, one `.md` file per chapter (`001_slug.md`, `002_slug.md`, ...). Multi-scene chapters separate scenes with `---` (`/scene <card> --append <chapter>` adds one).

## Daily Loop
1. Fill in `novel/bible/premise.md` and `novel/bible/cast.md` once (keep both short), and adjust `novel/bible/craft.md` to your book.
2. Create a card in `novel/cards/001_slug.md` from `_template.md` (or pass a 4-line brief directly).
3. Run `/scene novel/cards/001_slug.md` — Gemini drafts `novel/chapters/001_slug.md` in the background (the first time, pick your Google account in the prompt the app shows); Claude checks it against the ledger, timeline and card, runs `prose-check.mjs`, fixes what they find with line edits, and pauses for your read.
4. Use `/options` for pivotal openings, lines, or endings, and `/fix` for targeted line edits.
5. Once happy with the chapter, run `/ledger novel/chapters/001_slug.md` to update `ledger.md` and `timeline.md`, then `/clear` before the next chapter.
6. Every 3–5 chapters, `/clear` (or use a fresh session) and run `/cold-read novel/chapters/001_*.md ...` for a prose-only critique, with the book-wide check.

## Running the Scripts Directly
```bash
# Check a single chapter
node scripts/prose-check.mjs novel/chapters/001_slug.md

# Check with JSON output
node scripts/prose-check.mjs novel/chapters/001_slug.md --json

# Look across every chapter for recurring phrases and habits
node scripts/prose-check.mjs --book

# See exactly what Gemini will be sent for a chapter
node scripts/gemini-draft.mjs novel/cards/002_slug.md novel/chapters/002_slug.md --dry-run

# Assemble all chapters into novel/manuscript.md
node scripts/build-manuscript.mjs

# Recalibrate voice-profile.json from another epub or folder of chapters
python scripts/calibrate.py "C:\path\to\book.epub" --write novel/bible/voice-profile.json
```
