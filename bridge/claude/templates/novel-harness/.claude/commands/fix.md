---
description: Run the prose checker and apply surgical line-level edits to a chapter.
argument-hint: <chapter-file> [optional author notes]
---

Make targeted, minimal edits to `$ARGUMENTS`.

## Steps
1. Parse the chapter path (first token of `$ARGUMENTS`) and any author notes (the rest).
2. Run `node scripts/prose-check.mjs <chapter-file>`.
3. Read only the lines flagged by the checker and the passages referenced by the author's notes (plus ~5 lines of surrounding context).
4. Apply **surgical in-place edits only**:
   - Fix every `FIX` item from the checker (note: `prose-check.mjs` already suppresses matching `ALLOW:` rules from `novel/bible/taste.md`) and every issue in the author's notes.
   - `WATCH` items are advisory. Touch one only if the author's notes point at it or the line clearly reads synthetic, and say which ones you left.
   - Leave untouched paragraphs intact — never regenerate the whole chapter.
5. Re-run `node scripts/prose-check.mjs <chapter-file>` once to verify.
6. **Capture taste:** if the author's notes express a reusable preference (not a one-off), append one terse `NEVER/PREFER/ALLOW` line to `novel/bible/taste.md`. Merge with an existing line rather than duplicating. When the preference is about exact words, put them in double quotes (`- NEVER: "smirked" — ...`, `- ALLOW: "gaze flicked" — ...`): the checker then flags or allows them by itself. If the checker printed a note about a `taste.md` line, fix that line.
7. Reply concisely with the lines changed, any taste line added, and the updated checker summary.
