---
description: Update bible/ledger.md (in-place Current State + active threads/facts), archive resolved/superseded lines, and append 1 line to bible/timeline.md.
argument-hint: <approved-chapter-file>
---

Update `novel/bible/ledger.md`, `novel/bible/ledger-archive.md`, and `novel/bible/timeline.md` from `$ARGUMENTS`.

## Rules
1. Read `$ARGUMENTS`, `novel/bible/ledger.md`, and the last ~10 lines of `novel/bible/timeline.md`.
2. **Update `## Current State` in place:**
   - Keep one terse line per active character, asset, or location (injuries, weapons/ammo, cash, burned covers, damaged gear, current location), stamped with the chapter ID (e.g. `- **Protagonist** \`(C004)\` ...`).
   - When a state line is superseded, move the old version to `novel/bible/ledger-archive.md` (tagged `[SUPERSEDED -> C004]`) and replace it in place in `ledger.md`.
3. **Update `## Active Threads & Facts` (1–3 new lines max, <= 22 words each):**
   - `[KNOWS]` — who learned what, who still doesn't know what, lies currently believed.
   - `[FACT]` — newly established world/character facts that cannot be contradicted later.
   - `[OPEN]` — unresolved threats, timers, promises, or leads introduced in this chapter.
   - Prefix each line with the chapter ID (e.g. `- **C004** \`[KNOWS]\` ...`).
   - If an existing `[OPEN]` item was resolved in this chapter, move it out of `ledger.md` and append it to `novel/bible/ledger-archive.md` tagged `[RESOLVED -> C004]`. Never read the archive during drafting.
4. **Update `novel/bible/timeline.md`:**
   - Append 1 terse line if time or location moved: `- **C004** | Day N, HH:MM | Location | One-line anchor`.
5. **Never write plot summaries or prose recaps.**
6. Show the exact lines updated/appended/archived.
7. End by reminding the author: `/clear` now to drop drafted chapters from context; the next `/scene` reloads only the bible.
