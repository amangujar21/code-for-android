---
description: Append terse continuity, state, knowledge, and open-thread deltas from an approved scene to bible/ledger.md.
argument-hint: <approved-scene-file>
---

Update `novel/bible/ledger.md` from `$ARGUMENTS`.

## Rules
1. Read `$ARGUMENTS` and `novel/bible/ledger.md`.
2. Extract ONLY hard state changes (1–4 bullet lines max):
   - `[STATE]` — physical location, time elapsed, injuries, weapons/ammo, cash, burned covers, damaged gear.
   - `[KNOWS]` — who learned what, who still doesn't know what, lies currently believed.
   - `[FACT]` — newly established world/character facts that cannot be contradicted later.
   - `[OPEN]` — unresolved threats, timers, promises, or leads introduced in this scene.
3. **Keep the active ledger small.** If an existing `[OPEN]` item was resolved in this scene, or a `[STATE]` line is superseded by a new one, move it out of `ledger.md` and append it to `novel/bible/ledger-archive.md` (tag resolved items `[RESOLVED] -> S004`). Never read the archive during drafting.
4. **Never write plot summaries or prose recaps.** Every line must be <= 22 words and prefixed with the scene ID (e.g. `- **S004** \`[STATE]\` ...`).
5. Show the exact lines appended/updated/archived.
6. End by reminding the author: `/clear` now to drop drafted scenes from context; the next `/scene` reloads only the bible.
