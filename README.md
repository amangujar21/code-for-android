# Code for Android

An unofficial Android app that runs [Claude Code](https://claude.com/claude-code), and optionally
Google's Antigravity CLI, on the phone itself, with a chat UI. No Termux or other app is needed. Not
affiliated with or endorsed by Anthropic or Google.

```
Android app (Compose)  <->  ws://127.0.0.1:8767 + token  <->  bridge (Node)  <->  Agent SDK  <->  claude
                                                                             \->  ACP        <->  agy
                                                  (everything right of the app runs in Debian, via proot)
```

- `app/` Kotlin + Jetpack Compose app. `app/.../runtime/` is the embedded Linux environment.
- `bridge/` Node server wrapping the Claude Agent SDK and Antigravity's ACP server. See `bridge/protocol.md`.
- `scripts/setup-debian.sh` installs everything inside the Linux environment; the app runs it.

## How it works

The APK carries Termux's Android build of [proot](https://github.com/termux/proot) (about 330 KB,
in `app/src/main/assets/runtime/`). On first run the app downloads Debian's official arm64 container
image (`debian:trixie-slim`, about 30 MB, checked against its digest), unpacks it into its own
storage, and runs `setup-debian.sh` inside it through proot. That installs Node.js, git and ripgrep
with apt, the bridge (its npm packages straight from `package-lock.json`, checked against their
published hashes), and the official linux-arm64 Claude Code, the version the bridge's Agent SDK was
built for. Nothing is patched: inside proot it is an ordinary Debian.

The app targets SDK 28, the last target allowed to run programs from its own storage. That is fine
for sideloading; the Play Store would not accept it.

A foreground service ("Claude Code is ready" in the notification shade) keeps the bridge and Claude
running and online while the app is in the background. Without it Android cuts a background app's
network (Battery Saver does this immediately).

## Install on a phone

1. Install the APK (64-bit ARM phones only).
2. Tap **Set up**. It downloads about 200 MB and needs about 1 GB of space; use Wi-Fi.
3. Tap **Sign in**. Claude's sign-in page opens in the browser. If it ends on a page with a code,
   paste the code into the app.
4. Optional: **Install Antigravity** and **Sign in with Google** in the third step. New sessions
   can then use Antigravity instead of Claude.

Sessions can run in the app's own home folder or, after Android's storage permission, in folders of
the phone's storage (the folder picker asks for it).

## Keeping it running

Android 12 and later stop apps' child processes ("phantom process killer"), which can kill the
bridge or Claude mid-turn. If sessions die with no error, turn on **Developer options → Disable child
process restrictions** (Android 14 and later). The app restarts the bridge when it exits, and holds a
wake lock only while a session is live.

## Antigravity

Antigravity sessions use the same chat screen. The bridge runs `agy acp` and translates its updates
into the shapes the app renders for Claude: streamed text, tool cards, permission prompts. Model and
effort pickers, context usage, renaming and deleting are Claude-only for now.

Antigravity's usage limits (the weekly and 5-hour limits of each model group, how much is left and
when each refreshes, plus any AI credits) open from the gauge icon on the session list, **Usage
limits** in an Antigravity session's menu, or `/usage` there. The bridge reads them from Antigravity's
own `/usage` and `/credits` (`agy -p /usage --output-format json`), which uses no quota.

## Bundled novel harness

Setup also installs a skill into Claude's `~/.claude` (sources in `bridge/claude/`):

- `/novel-harness [title]` creates a project from the Novel Harness (`bridge/claude/templates/novel-harness`):
  chapter-by-chapter drafting (one `.md` file per chapter in `novel/chapters/`), with a voice bible,
  your own craft rules (`novel/bible/craft.md`), a split current-state/threads continuity ledger, a timeline,
  a local prose checker that enforces the quoted phrases in `taste.md` `NEVER:` rules (and `--book` for tics
  that recur across chapters), and a manuscript builder (`scripts/build-manuscript.mjs`). Put it in phone
  storage so Obsidian can open it.
  Its own commands (`/scene`, `/fix`, `/options`, `/ledger`, `/cold-read`) load in sessions opened in that folder.
  `/novel-harness <folder> update` refreshes the harness files and leaves `novel/` alone.

`/scene` has **Gemini write the draft**; Claude reads it once against the continuity ledger, runs the
checker and fixes what either finds with line edits, so the prose comes out of Google's quota rather than
Claude's. `/scene <card> --append <chapter>` adds the next scene to a chapter. Two writers:

- **Gemini** (default): every Claude session has a `gemini` write tool (an in-process MCP server in the
  bridge). It asks the app, over its bridge connection, to have Gemini write the reply on your **Gemini chat
  limits**, and saves it to a file; Claude only sees a one-line summary. The app drives the Gemini web app
  in a hidden 1x1 px WebView, signed in with the phone's own Google account: nothing opens on screen, and
  each draft is a temporary chat (kept out of your history; if the app can't turn temporary chat on, it
  sends nothing and the tool reports why). Pick the model (`auto`, `hydrogen`, `neon`,
  `carbon`) and thinking level (`low`, `medium`, `high`), or keep Gemini's. The first time, the app asks
  you to pick the Google account and allow it once, and to let it **display over other apps** (a 1x1 px
  window that keeps the writer running while you use another app); after that, sessions renew themselves.
- `gemini-write` (`--writer antigravity`): Antigravity's models through `agy acp`, on the Antigravity
  quota. `gemini-write --list-models` shows the models; `GEMINI_WRITER_MODEL` or `--model` picks one.

Setup and app updates replace these files, so make lasting changes in `bridge/claude/`, not on the
phone.

## What the app does

Session list by project (Claude and Antigravity), new session in any folder, streaming chat with
markdown, tool cards, permission prompts and modes, model and effort picker, slash-command popup,
image/file attachments, dictation, read-aloud, and a notification when a turn finishes or needs
permission.

`/model`, `/clear`, `/resume`, `/permissions`, `/context`, `/mcp`, `/rename` and `/login` are
implemented natively. Other commands are passed to the agent; ones Claude Code marks terminal-only
are hidden.

## Build

Needs JDK 17 and the Android SDK (`local.properties` with `sdk.dir`).

```
gradlew assembleDebug            # app/build/outputs/apk/debug/app-debug.apk
gradlew testDebugUnitTest
cd bridge && npm install && npm test
node bridge/tools/smoke.js       # end-to-end against the Claude Code on this machine
scripts/fetch-proot.sh           # refresh the bundled proot (pinned versions and hashes)
```

`assembleRelease` signs with `keystore.properties` (`storeFile`, `storePassword`, `keyAlias`,
`keyPassword`) when present, otherwise with the debug key. Keep whichever key you install with:
updates must be signed with the same key, and uninstalling deletes the Linux environment.

To develop against an emulator, run the bridge on the PC
(`CLAUDE_BRIDGE_TOKEN=<16+ chars> CLAUDE_BRIDGE_PORT=8767 node bridge/server.js`), run
`adb reverse tcp:8767 tcp:8767`, and enter the token under Advanced on the setup screen.

## Licences

proot is GPL-2.0 ([source](https://github.com/termux/proot)); libtalloc is LGPL-3.0. Debian,
Claude Code and Antigravity are downloaded at setup from their publishers, under their own terms.
