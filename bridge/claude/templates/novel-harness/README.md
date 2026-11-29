# Novel Harness

A lean, economical Claude Code harness for drafting fiction scene-by-scene without subagent bloat or AI-slop drift. Calibrated against *No Good Deed* (114,669 words analysed).

## Layout
- [CLAUDE.md](CLAUDE.md) — Core workflow, context budget, and craft discipline.
- `.claude/commands/` — Slash commands: `/scene`, `/fix`, `/options`, `/ledger`, `/cold-read`.
- `scripts/gemini-draft.mjs` — Sends the scene brief (bible, card, ledger, end of the previous scene) to Gemini, so drafting uses Google's quota and Claude only checks and fixes. Default: writes the brief to `novel/.briefs/` for Claude's `gemini` write tool, which has the Gemini app on the phone draft it on your Gemini chat limits (model `auto`/`hydrogen`/`neon`/`carbon`, thinking `low`/`medium`/`high`). `--writer antigravity` uses Antigravity's models (`gemini-write`).
- `scripts/prose-check.mjs` — Zero-dependency deterministic prose & voice-drift checker (reads thresholds from `novel/bible/voice-profile.json`).
- `scripts/calibrate.py` — Re-measure stylometric baselines from any `.epub`, `.md`, or `.txt` corpus.
- `novel/bible/` — Stable, cache-friendly story core:
  - `voice.md` — ~600-word voice anchor (character/interiority, dialogue, action).
  - `voice-profile.json` — Measured baselines & per-1k-word ceilings.
  - `taste.md` — Your corrections as terse NEVER/PREFER/ALLOW rules; grows from `/fix` notes and overrides `voice.md` and the checker.
  - `premise.md` — 1-page premise & rules (fill in for your book).
  - `cast.md` — 2–3 lines per character (fill in for your book).
  - `ledger.md` — Append-only continuity & knowledge tracker (replaces plot summaries).
- `novel/cards/` — Short scene cards (`_template.md`).
- `novel/scenes/` — Drafted scenes (`001_slug.md`, `002_slug.md`, ...).

## Daily Loop
1. Fill in `novel/bible/premise.md` and `novel/bible/cast.md` once (keep both short).
2. Create a scene card in `novel/cards/001_slug.md` from `_template.md` (or pass a 4-line brief directly).
3. Run `/scene novel/cards/001_slug.md` — Gemini drafts the scene in the background (the first time, pick your Google account in the prompt the app shows), runs `prose-check.mjs`, fixes hard mechanical flags, and pauses for your read.
4. Use `/options` for pivotal openings, lines, or endings, and `/fix` for targeted line edits.
5. Once happy with the scene, run `/ledger novel/scenes/001_slug.md` to log changed facts/state/open threads.
6. Every 3–5 scenes, run `/cold-read novel/scenes/001_*.md ...` for a prose-only critique.

## Running the Scripts Directly
```bash
# Check a single scene
node scripts/prose-check.mjs novel/scenes/001_slug.md

# Check with JSON output
node scripts/prose-check.mjs novel/scenes/001_slug.md --json

# Recalibrate voice-profile.json from another epub or folder of drafts
python scripts/calibrate.py "C:\path\to\book.epub" --write novel/bible/voice-profile.json
```
