# Novel Writing Harness

Lean, single-session workflow for scene-by-scene novel drafting calibrated to `novel/bible/voice.md`.

## Session & Token Discipline
1. **One session, no subagents. Gemini writes, Claude edits.** Do not spawn subagents to write, summarize, or critique scenes. `/scene` drafts through `scripts/gemini-draft.mjs` and the `gemini` write tool (the Gemini app on the phone, on the Gemini chat limits; model and thinking level selectable), or `--writer antigravity` for Antigravity's models; Claude checks, fixes, and keeps continuity. Write scene prose yourself only when the author asks.
2. **Keep the prefix stable for prompt caching.** Read `novel/bible/voice.md`, `novel/bible/taste.md`, `novel/bible/premise.md`, and `novel/bible/cast.md` once at session start; do not rewrite voice/premise/cast mid-drafting. `taste.md` gets only small appends (see rule 6).
3. **Minimal per-scene context.** For a scene, read only:
   - the scene card (`novel/cards/NNN_*.md`)
   - the 2–3 line entries in `novel/bible/cast.md` for characters present
   - relevant active lines in `novel/bible/ledger.md`
   - the last ~40 lines of the immediately preceding scene
   Never read older scenes or write chapter summaries.
4. **Edit in place, never regenerate.** Fix flagged or weak lines with targeted edits. Do not rewrite an entire scene unless explicitly asked.
5. **The author is the quality gate.** Pause after drafting or options; never auto-advance to the next scene.
6. **Learn from the author's corrections.** When the author's notes or edits reveal a reusable preference (not a one-off plot fix), append one terse rule to `novel/bible/taste.md` and show it. `taste.md` overrides `voice.md` and the checker.
7. **Clear between scenes.** After `/ledger` approves a scene, `/clear` (or start a new session). Reloading the bible costs ~2k tokens; carrying old drafts costs far more.
8. **Checker tiers.** `FIX` items are always repaired. `WATCH` items are advisory: the source novel itself trips them, so report them but change a line only when it genuinely reads synthetic or the author asks.

## Craft Rules (Match `novel/bible/voice.md`)
- **Close third-person past.** Thoughts live in free indirect discourse — never italicised internal monologue.
- **Show physical mechanics, not narrated feelings.** Ground tension in angles, timing, leverage, posture, and concrete action. Cut stated emotions (`felt a surge of...`), stock gestures (`jaw clenched`, `breath he didn't know`), and explained subtext.
- **Rhythm:** Short, crisp paragraphs (many single-sentence beats for pivots). Mix brisk 4–6 word sentences with longer procedural ones.
- **Punctuation & tags:** Zero exclamation marks. Rare dashes/semicolons. Clipped dialogue, mostly untagged or plain `said` / `asked` / `answered`.
- **Scene focus:** Enter late, leave on the turn. Write lived-in scenes, not plot-beat checklists.

## Workflow Commands
- `/scene <card-or-brief>` — Draft one scene (~700–1,400 words), run `scripts/prose-check.mjs`, clean any hard mechanical flags in place, then pause for author review.
- `/fix <scene-file> [notes]` — Run the local checker and apply surgical line edits only.
- `/options <moment>` — Generate 3 genuinely distinct short variants for a key opening, turn, exchange, or ending.
- `/ledger <scene-file>` — Append 1–4 terse factual lines to `novel/bible/ledger.md` after a scene is approved.
- `/cold-read <scene-files>` — Run every 3–5 scenes: cold prose critique without outline or scene cards.
