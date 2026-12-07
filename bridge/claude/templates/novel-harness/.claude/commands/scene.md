---
description: Draft one chapter (or the next scene of one) from a card or brief via Gemini, check it against the ledger and the prose checker, and pause for review.
argument-hint: <card-path or short scene brief> [--append <chapter-file>]
---

Draft one chapter from `$ARGUMENTS`.

## Steps
1. **Load only what is missing from this session's context:**
   - Core (skip if already read this session): `novel/bible/craft.md`, `novel/bible/voice.md`, `novel/bible/taste.md`, `novel/bible/premise.md`, `novel/bible/cast.md`.
   - Card / brief: if `$ARGUMENTS` is a file path, read it; otherwise treat `$ARGUMENTS` as the scene brief.
   - Continuity: read `novel/bible/ledger.md` (active lines only; never read `ledger-archive.md`) and the last ~10 lines of `novel/bible/timeline.md`.
   - Handoff: run `tail -n 40` on the most recent chapter in `novel/chapters/` (if any), or on the `--append` chapter. Never open the full file.
2. **Determine the output filename:** `novel/chapters/NNN_slug.md` (next sequential 3-digit number — one `.md` file per chapter). With `--append <chapter-file>`, the output is that chapter: the new scene is added to its end after a `---` break.
3. **Have Gemini draft the chapter.** Do not write the prose yourself; the draft comes out of the author's Gemini chat limits, not Claude's.
   - Build the brief:
     ```bash
     node scripts/gemini-draft.mjs <card-path or "brief"> novel/chapters/NNN_slug.md [--append]
     ```
     It assembles craft rules, voice, taste, premise, cast, ledger, timeline, card and the end of the previous chapter (or, with `--append`, the end of this chapter so far) into `novel/.briefs/`, and prints the exact tool call to make next. Do not paste any of that into the command. Add `--notes "..."` only for direction the card lacks (the author's comments in this chat, a continuity catch from the ledger), a line or two at most.
   - Then call the **gemini write tool** (`mcp__gemini__write`) with the `prompt_file` and `out_file` it printed, and `append: true` when appending. Pass `model` (`auto`, `hydrogen`, `neon`, `carbon`) and `thinking` (`low`, `medium`, `high`) only if the author asked for them; otherwise Gemini keeps what it has. It runs in the background (a temporary chat in the Gemini web app); nothing opens on screen.
   - If the author asks for Antigravity's models instead, run the same `gemini-draft.mjs` command with `--writer antigravity [--model <id>]` (it writes or appends the chapter itself; `gemini-write --list-models` lists the models) with a 10-minute Bash timeout.
   - If it fails (Gemini not connected, temporary chat unavailable, model not on the plan, limit reached, timeout), show the error and stop. Do not draft the chapter yourself unless the author says to.
4. **Continuity pass (read the new draft once):** read the chapter, or with `--append` only the new scene after the last `---`. Check it against what you loaded in step 1:
   - `Current State`: injuries, weapons and ammunition, cash, gear, who is where.
   - `[KNOWS]` / `[FACT]`: nobody acts on what they don't know yet; no established fact is contradicted.
   - Timeline: time of day, travel times, weather and light follow on from the last anchor.
   - Card: the POV, place, time and people present match; the **Turn** actually happens by the last line.
   - Cast: names, roles and each character's tell.
   Fix each contradiction with the smallest line edit that resolves it. Do not restyle prose or rewrite clean paragraphs. If a problem can't be fixed by a line edit (the turn doesn't land, the wrong POV throughout), don't regenerate: report it to the author.
5. **Run the local checker:**
   ```bash
   node scripts/prose-check.mjs novel/chapters/NNN_slug.md
   ```
6. **Clean hard flags once (surgical edits only):**
   - If the checker reports any `FIX` items (AI clichés, exclamation marks, stated emotions, italic thought spans, phrases banned by `NEVER:` lines in `taste.md`), repair those lines with targeted edits and re-run `prose-check.mjs` once.
   - Do not rewrite clean paragraphs. Do not act on `WATCH` items; they are advisory (the source novel trips them too).
   - `prose-check.mjs` automatically respects `ALLOW:` rules in `novel/bible/taste.md`.
7. **Report and stop:**
   - Show the output file path, word count, the continuity fixes you made (one line each, with anything you couldn't fix), and the checker summary line plus the `WATCH` count and at most 5 `WATCH` notes, listed for the author, not fixed.
   - Do NOT update `ledger.md`, `timeline.md`, or draft the next chapter until the author reviews and approves.
