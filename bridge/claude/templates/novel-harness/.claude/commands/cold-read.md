---
description: Run an isolated cold prose-only critique (ignores outline and scene cards) on 1–5 recent chapters.
argument-hint: <chapter-file(s)>
---

Perform a cold read of: `$ARGUMENTS`.

## Isolation Rule
- A true cold read **must not** have `premise.md`, scene cards, or prior drafting turns in context.
- If this session already drafted any of these chapters or loaded `premise.md` / `novel/cards/*`, **either** ask the author to run `/clear` first, **or** delegate this critique to a single isolated read-only subagent that receives ONLY `novel/bible/voice.md`, `novel/bible/taste.md`, and the chapter file(s) in `$ARGUMENTS`.

## Rules
1. **Read prose only.** Do NOT read `novel/bible/premise.md`, `novel/cards/*`, `ledger.md`, or any outline. Read only `novel/bible/voice.md`, `novel/bible/taste.md`, and the chapter file(s) listed in `$ARGUMENTS`.
2. Run `node scripts/prose-check.mjs` across the listed files first so you don't waste critique on things the script already catches. Then run `node scripts/prose-check.mjs --book` (all chapters so far; it prints only phrases and habits, no plot) and include the recurring phrases and same-shaped endings it finds: tics that build up across chapters are what a reader of the whole book notices first.
3. Critique only what a script cannot catch, citing exact `file:line` references:
   - **Explained subtext:** lines where the narration spells out a motive, threat, or emotion that the dialogue or action already showed.
   - **AI cadence & habits:** repeated emotional beats, neat symmetrical phrasing, overly cooperative dialogue, or paragraphs that summarize a moment instead of dramatizing it.
   - **Pacing & entry/exit:** chapters/scenes that warm up too slowly, linger after the turn, or rush past physical cause-and-effect.
   - **Staging & clarity:** muddled spatial geometry, impossible timing, or characters standing in a white room.
4. Keep the report sharp and actionable (max 10–12 bullets across all chapters, ordered by impact).
5. **Do not edit any files.** Ask which notes the user wants applied via `/fix`.
