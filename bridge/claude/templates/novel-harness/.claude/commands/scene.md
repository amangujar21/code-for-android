---
description: Draft one scene from a scene card or brief, run the local prose checker, and pause for review.
argument-hint: <card-path or short scene brief>
---

Draft one scene from `$ARGUMENTS`.

## Steps
1. **Load only what is missing from this session's context:**
   - Core (skip if already read this session): `novel/bible/voice.md`, `novel/bible/taste.md`, `novel/bible/premise.md`, `novel/bible/cast.md`.
   - Scene input: if `$ARGUMENTS` is a file path, read it; otherwise treat `$ARGUMENTS` as the scene brief.
   - Continuity: read `novel/bible/ledger.md` (active lines only; never read `ledger-archive.md`).
   - Handoff: run `tail -n 40` on the most recent scene in `novel/scenes/` (if any). Never open the full file.
2. **Determine the output filename:** `novel/scenes/NNN_slug.md` (next sequential 3-digit number).
3. **Draft the scene** (~700–1,400 words unless the card specifies otherwise):
   - Match the cadence, paragraph weight, restraint, and punctuation of `novel/bible/voice.md`.
   - Enter close to the friction; leave on the turn.
   - Do not explain subtext or narrate emotions.
   - Write the scene directly to `novel/scenes/NNN_slug.md`.
4. **Run the local checker:**
   ```bash
   node scripts/prose-check.mjs novel/scenes/NNN_slug.md
   ```
5. **Clean hard flags once (surgical edits only):**
   - If the checker reports any `FIX` items (AI clichés, exclamation marks, stated emotions, italic thought spans), repair ONLY those specific lines with targeted edits and re-run `prose-check.mjs` once.
   - Do not rewrite clean paragraphs. Do not act on `WATCH` items; they are advisory (the source novel trips them too).
   - If a `FIX` hit conflicts with an `ALLOW:` rule in `taste.md`, leave it.
6. **Report and stop:**
   - Show the output file path, word count, and the checker summary line plus the `WATCH` count and at most 5 `WATCH` notes, listed for the author, not fixed.
   - Do NOT update `ledger.md` or draft the next scene until the author reviews and approves.
