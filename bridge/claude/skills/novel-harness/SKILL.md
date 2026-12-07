---
name: novel-harness
description: Create a novel project from the bundled Novel Harness (chapter-by-chapter drafting with /scene, /fix, /options, /ledger and /cold-read, one .md file per chapter, a voice bible, a continuity ledger, a timeline and a local prose checker), or update the harness files in an existing one. Use when the user asks for the novel harness, a chapter-based novel project, or "/novel-harness My Title".
argument-hint: [title or folder] [update]
---

Set up a Novel Harness project. Arguments: $ARGUMENTS

The template is at `/opt/code-bridge/app/claude/templates/novel-harness` (in the app's Debian). If it's missing, say the harness only ships with the Android app and stop.

## Pick the folder

- If the arguments contain an absolute path, that's the project folder.
- Otherwise the arguments (if any) are the title. Suggest `/storage/emulated/0/Documents/Novels/<Title>` (underscores for spaces) so Obsidian can open it, and ask once whether that's right. With no title, ask for one.
- If `/storage/emulated/0` can't be written, tell the user to allow the app storage access in Android's settings and try again.

## New project

Only into a folder that doesn't exist or is empty. If it has files and isn't a harness project, stop and ask for another folder.

```bash
mkdir -p "$DEST"
cp -R /opt/code-bridge/app/claude/templates/novel-harness/. "$DEST/"
mv "$DEST/gitignore" "$DEST/.gitignore"
```

Then, if the user already said something about the book (idea, setting, characters), offer to fill in `novel/bible/premise.md` and `novel/bible/cast.md` from it. Keep both as short as their templates ask; don't invent a plot they didn't give. Otherwise leave the placeholders.

## Update an existing project

A harness project has `novel/bible/` and `scripts/prose-check.mjs`. If the folder is one, or the user said "update", replace only the harness's own files and never touch `novel/` (the bible, cards and chapters are the author's):

```bash
T=/opt/code-bridge/app/claude/templates/novel-harness
cp "$T/CLAUDE.md" "$T/README.md" "$DEST/"
mkdir -p "$DEST/.claude/commands" "$DEST/scripts"
cp -R "$T/.claude/commands/." "$DEST/.claude/commands/"
cp -R "$T/scripts/." "$DEST/scripts/"
[ -f "$DEST/novel/bible/craft.md" ] || cp "$T/novel/bible/craft.md" "$DEST/novel/bible/"
```

Say which files changed. If the user edited `CLAUDE.md` or a command themselves, ask before replacing it (compare with `diff` first). Since 0.7.7 the craft rules live in `novel/bible/craft.md` instead of `CLAUDE.md`: if the project's old `CLAUDE.md` has a `## Craft Rules` section that differs from the template's `craft.md`, carry the user's rules into their new `craft.md` before replacing `CLAUDE.md`.

## Finish

Tell the user, briefly:

- The harness commands (`/scene`, `/fix`, `/options`, `/ledger`, `/cold-read`) and its `CLAUDE.md` load only in a session opened **in the project folder**: start a new session there (New session, pick the folder). This session won't have them.
- The daily loop: fill in `premise.md` and `cast.md`, write a card in `novel/cards/` from `_template.md`, run `/scene novel/cards/001_slug.md` (writes `novel/chapters/001_slug.md`), then `/ledger` once the chapter is approved, and `/clear` between chapters. Run `node scripts/build-manuscript.mjs` anytime to stitch `novel/chapters/*.md` into `novel/manuscript.md`.
- The voice is set up for an unsentimental close-third thriller: `craft.md` holds the craft rules, `voice.md` original sample passages, and `voice-profile.json` limits measured from a published thriller. To match their own book, they can rewrite `craft.md`, replace the samples in `voice.md`, and re-measure the profile: `python3 scripts/calibrate.py <book.epub or folder> --write novel/bible/voice-profile.json`.
