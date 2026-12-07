# Novel Writing Harness

Lean, single-session workflow for chapter-by-chapter novel drafting calibrated to `novel/bible/voice.md` and the craft rules in `novel/bible/craft.md`. Each chapter lives in its own Markdown file under `novel/chapters/`.

## Session & Token Discipline
1. **One session, no subagents for drafting. Gemini writes, Claude checks and edits.** Do not spawn subagents to write, summarize, or edit chapters. `/scene` drafts through `scripts/gemini-draft.mjs` and the `gemini` write tool (the Gemini app on the phone, on the Gemini chat limits; model and thinking level selectable), or `--writer antigravity` for Antigravity's models. Claude reads each new draft once against the ledger, timeline and card, fixes continuity and checker flags in place, and keeps the ledger. Write prose yourself only when the author asks. The one exception to no subagents is `/cold-read`, which requires a fresh session (`/clear` first) or an isolated read-only subagent so it cannot see `premise.md`, cards, or prior drafting turns.
2. **Read the bible once.** Read `novel/bible/craft.md`, `voice.md`, `taste.md`, `premise.md` and `cast.md` once at session start and don't re-read them. Don't rewrite craft/voice/premise/cast mid-drafting: the copy already in context would go stale, and re-reading pays for it again. `taste.md` gets only small appends (see rule 6).
3. **Minimal per-chapter context.** For a chapter/scene, read only:
   - the scene card (`novel/cards/NNN_*.md`)
   - the 2–3 line entries in `novel/bible/cast.md` for characters present
   - `novel/bible/ledger.md` (active `Current State` and `Active Threads & Facts` only; never read `ledger-archive.md`)
   - the last ~10 lines of `novel/bible/timeline.md`
   - the last ~40 lines of the immediately preceding chapter in `novel/chapters/`
   - the new draft itself, once, for the continuity pass
   Never read older chapters or write plot summaries.
4. **Edit in place, never regenerate.** Fix flagged or weak lines with targeted edits. Do not rewrite an entire chapter unless explicitly asked.
5. **The author is the quality gate.** Pause after drafting or options; never auto-advance to the next chapter.
6. **Learn from the author's corrections.** When the author's notes or edits reveal a reusable preference (not a one-off plot fix), append one terse rule to `novel/bible/taste.md` and show it. `taste.md` overrides `voice.md` and the checker. Put the exact words in double quotes: `prose-check.mjs` enforces a quoted phrase on a `NEVER:` line (before any `→`) as a `FIX`, and stops flagging a quoted phrase on an `ALLOW:` line.
7. **Clear between chapters.** After `/ledger` approves a chapter, `/clear` (or start a new session). Reloading the bible costs ~2k tokens; carrying old drafts costs far more.
8. **Checker tiers.** `FIX` items are always repaired (unless allowed in `taste.md`). `WATCH` items are advisory: the source novel itself trips them, so report them but change a line only when it genuinely reads synthetic or the author asks. `prose-check.mjs --book` looks across all chapters for repeated phrases and habits that no single chapter shows.

## Craft Rules
In `novel/bible/craft.md`: the author's, like the rest of the bible. Read it with the bible at session start.

## Workflow Commands
- `/scene <card-or-brief> [--append <chapter-file>]` — Draft one chapter in `novel/chapters/NNN_slug.md` (~700–1,400 words) via Gemini, or the next scene of an existing chapter with `--append`. Then a continuity pass against the ledger, timeline and card, `scripts/prose-check.mjs`, in-place fixes, and a pause for author review.
- `/fix <chapter-file> [notes]` — Run the local checker and apply surgical line edits only.
- `/options <moment>` — Generate 3 genuinely distinct short variants for a key opening, turn, exchange, or ending.
- `/ledger <chapter-file>` — Update `novel/bible/ledger.md` (in-place `Current State`, archive resolved/superseded items to `ledger-archive.md`) and append 1 line to `novel/bible/timeline.md` after a chapter is approved.
- `/cold-read <chapter-files>` — Run every 3–5 chapters in a fresh session (or isolated read-only subagent): cold prose critique without outline or scene cards, plus the book-wide checker.
