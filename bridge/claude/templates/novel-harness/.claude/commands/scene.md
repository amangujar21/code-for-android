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
3. **Have Gemini draft the scene.** Do not write the prose yourself; the draft comes out of the author's Gemini chat limits, not Claude's.
   - Build the brief:
     ```bash
     node scripts/gemini-draft.mjs <card-path or "brief"> novel/scenes/NNN_slug.md
     ```
     It assembles craft rules, voice, taste, premise, cast, ledger, card and the end of the previous scene into `novel/.briefs/NNN_slug.md`. Do not paste any of that into the command. Add `--notes "..."` only for direction the card lacks (the author's comments in this chat, a continuity catch from the ledger), a line or two at most.
   - Then call the **gemini write tool** (`mcp__gemini__write`) with `prompt_file: novel/.briefs/NNN_slug.md` and `out_file: novel/scenes/NNN_slug.md`. Pass `model` (`auto`, `hydrogen`, `neon`, `carbon`) and `thinking` (`low`, `medium`, `high`) only if the author asked for them; otherwise Gemini keeps what it has. It runs in the background (a temporary chat in the Gemini web app); nothing opens on screen.
   - If the author asks for Antigravity's models instead, run `node scripts/gemini-draft.mjs <card> novel/scenes/NNN_slug.md --writer antigravity [--model <id>]` (it writes the scene itself; `gemini-write --list-models` lists the models) with a 10-minute Bash timeout.
   - If it fails (Gemini not connected, model not on the plan, limit reached, timeout), show the error and stop. Do not draft the scene yourself unless the author says to.
   - Do not read the whole draft back. The checker and the steps below say which lines need you.
4. **Run the local checker:**
   ```bash
   node scripts/prose-check.mjs novel/scenes/NNN_slug.md
   ```
5. **Clean hard flags once (surgical edits only):**
   - If the checker reports any `FIX` items (AI clichés, exclamation marks, stated emotions, italic thought spans), read only those lines (plus a few lines of context) and repair them with targeted edits and re-run `prose-check.mjs` once.
   - Do not rewrite clean paragraphs. Do not act on `WATCH` items; they are advisory (the source novel trips them too).
   - If a `FIX` hit conflicts with an `ALLOW:` rule in `taste.md`, leave it.
6. **Report and stop:**
   - Show the output file path, word count, and the checker summary line plus the `WATCH` count and at most 5 `WATCH` notes, listed for the author, not fixed.
   - Do NOT update `ledger.md` or draft the next scene until the author reviews and approves.
