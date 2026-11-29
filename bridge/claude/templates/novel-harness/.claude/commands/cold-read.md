---
description: Run an occasional cold prose-only critique (ignores outline and scene cards) on 1–5 recent scenes.
argument-hint: <scene-file(s)>
---

Perform a cold read of: `$ARGUMENTS`.

## Rules
1. **Read prose only.** Do NOT read `novel/bible/premise.md`, `novel/cards/*`, or any outline. Read only `novel/bible/voice.md` (if not already in context) and the scene file(s) listed in `$ARGUMENTS`.
2. Run `node scripts/prose-check.mjs` across the listed files first so you don't waste critique on things the script already catches.
3. Critique only what a script cannot catch, citing exact `file:line` references:
   - **Explained subtext:** lines where the narration spells out a motive, threat, or emotion that the dialogue or action already showed.
   - **AI cadence & habits:** repeated emotional beats, neat symmetrical phrasing, overly cooperative dialogue, or paragraphs that summarize a moment instead of dramatizing it.
   - **Pacing & entry/exit:** scenes that warm up too slowly, linger after the turn, or rush past physical cause-and-effect.
   - **Staging & clarity:** muddled spatial geometry, impossible timing, or characters standing in a white room.
4. Keep the report sharp and actionable (max 10–12 bullets across all scenes, ordered by impact).
5. **Do not edit any files.** Ask which notes the user wants applied via `/fix`.
