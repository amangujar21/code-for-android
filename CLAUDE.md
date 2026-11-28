# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

An unofficial Android app that runs Claude Code (and optionally Google's Antigravity CLI) on the phone,
inside a Debian rootfs the app carries itself, entered through proot. No Termux. Two halves that ship together:

```
Android app (Kotlin/Compose)  <->  ws://127.0.0.1:8767 + token  <->  bridge (Node, in Debian)  <->  Agent SDK  <->  claude
                                                                                              \->  ACP (agy acp) <->  agy
```

- `app/` the Android app. `app/src/main/java/dev/amang/codeandroid/runtime/` is the Linux environment.
- `bridge/` Node WebSocket server wrapping `@anthropic-ai/claude-agent-sdk` (`session.js`) and Antigravity's
  ACP server (`acp.js`). Wire format is in `bridge/protocol.md`.
- `scripts/setup-debian.sh` installs everything inside the rootfs; the app runs it through proot.

Forked from code-for-termux (remote `upstream`), which ran the same bridge inside Termux.

## Commands

Development is on Windows; use `gradlew.bat` (or `./gradlew` from Git Bash). Needs JDK 17 and `local.properties` with `sdk.dir`.

```
gradlew assembleDebug                 # app/build/outputs/apk/debug/app-debug.apk
gradlew assembleRelease               # minified; signed via keystore.properties, else the debug key
gradlew testDebugUnitTest
gradlew testDebugUnitTest --tests "dev.amang.codeandroid.ChatReducerTest"

cd bridge && npm install && npm test  # node --test; fake Agent SDK and a fake ACP agent (tools/fake-acp-agent.mjs)
node --test --test-name-pattern "<name>" bridge/test/acp.test.js
node bridge/tools/smoke.js            # end-to-end against the real Claude Code on this machine (CLAUDE_BIN to override)
scripts/fetch-proot.sh                # re-download the bundled proot binaries (pinned versions and SHA-256s)
```

There is no linter configured. CI (`.github/workflows/ci.yml`) runs the bridge tests, the app unit tests and a debug build; a
bridge test fails if the three version strings below disagree.

## How the pieces fit

**Target SDK 28 is load-bearing.** It is the last target that may exec() files from the app's own storage, which is how proot and
everything in the rootfs run. Do not raise it. The app is sideloaded only.

**The Linux environment** (`runtime/`):
- `Runtime` knows the paths (`filesDir/bin` proot, `filesDir/debian` rootfs, `filesDir/logs`) and builds proot command lines
  (`start(script, env, cwd)` -> `GuestProcess`). The guest gets a clean environment via `env -i`; Debian's `/etc/profile` resets PATH,
  so it is set again after it. Phone storage is bound at its own path (`/storage/emulated/0`) and at `/sdcard`. Android hides
  `/proc/stat` and friends from apps; stand-ins are bound over them.
- `RootfsInstaller` downloads `debian:trixie-slim` arm64 from Docker Hub and checks it against the layer digest; `TarExtractor`
  unpacks it (hard links become copies; nothing may land outside the rootfs).
- `RuntimeController` (one per process, `App.runtime`) runs installs (`startInstall`), keeps the bridge running and restarts it when it
  exits (`startBridge` / `stopBridge`), holds the wake lock the bridge asks for with `@@wakelock on|off` lines on stdout, runs sign-in
  (`startSignIn(agent)`), and installs Antigravity (`installAntigravity`).
- `RuntimeService` is the foreground service that keeps the process (and the network) alive in the background. Without it Battery Saver
  cuts the app's network as soon as it leaves the screen.

**Setup**: `RuntimeController.runInstall` copies proot out of the APK, installs the rootfs if needed, copies `setup-debian.sh` and
`bridge.tgz` (both generated assets, see `app/build.gradle.kts`) into the rootfs's `/tmp/code-setup`, and runs the script. It reports
`@@progress <step> [percent]` lines; the step names are keys of `setupSteps` in `OnboardingScreen.kt`, so adding a step touches both.
There is no npm in the rootfs: `bridge/install.mjs` installs the lockfile's packages straight from the registry (checking integrity) and
the Claude Code linux-arm64 package the Agent SDK's `claudeCodeVersion` names. A new bridge file must be added to the `packBridge`
include list in `app/build.gradle.kts` or it will not reach the phone.

**App updates replace the bridge.** Keep the three version strings in step: `versionName` in `app/build.gradle.kts`, `version` in
`bridge/package.json` (and its lockfile), `BRIDGE_VERSION` in `bridge/server.js`. `startBridge` runs an update install when
`/opt/code-bridge/version` differs from the app's `versionName`, so a bridge change only reaches an existing install if they are bumped.

**Antigravity** runs through `acp.js`: one `agy acp` process for all its sessions; `AcpTranslator` turns ACP session updates into Agent
SDK message shapes so `ChatReducer` needs no Antigravity code. Tool calls are mapped to Claude's tool names (`toolUseBlock`). agy only
asks for its sign-in code on a terminal, so its sign-in runs a one-line prompt under `script(1)` and the code is sent with `\r`.
`bridge/acp-trace.log` (in `/root/.code-bridge`) has the raw ACP traffic.

**Runtime of the app**: `App` owns the singletons: `Settings` (DataStore; pairing token, endpoint, onboarding flag), `BridgeClient`,
`TurnTracker` and `RuntimeController`. `BridgeClient` keeps one auto-reconnecting WebSocket, correlates requests by `id`/`replyTo`, and
exposes `state` plus a shared `events` flow. `Protocol.kt` holds the serializable message types and must match `bridge/protocol.md`.

**Sessions outlive connections.** In the bridge, `LiveSession` and `AcpSession` keep a conversation alive regardless of whether the app
is connected, and append everything the app renders to a per-session sequenced event buffer. `session.open` with `afterSeq` replays what a
reconnecting client missed (or full `history` if events were lost). Numbers restart at 1 for every live session, so each has a random
`epoch`. The reaper closes sessions that are not running and have no subscriber for 30 minutes. On the app side `ChatReducer` is a pure
fold of history plus live events into `ChatState`; SDK messages cross the bridge verbatim inside `sdk` events, so new message shapes are
handled in the reducer, not the bridge.

## Things that are easy to get wrong

- **Never use `File.deleteRecursively()` on anything in the rootfs.** It follows symlinks to directories, so a link into phone storage
  would take real files with it. Use `deleteTree()` (`runtime/Files.kt`).
- **The bridge's port is 8767**, not the Termux version's 8765, so both apps can run on one phone.
- **Starting the bridge must not match its own shell.** `pkill -f server.js` killed the starting shell (its command line names
  server.js); the start script uses a pid file instead.
- **A signed-out Claude Code still reports an account**: `{tokenSource: "none", apiProvider: "firstParty"}`. `AccountInfo.signedIn` has
  to treat `"none"` as absent, or onboarding skips the sign-in step.
- **Claude Code refuses bypassPermissions as root.** proot's fake root counts, so everything that runs Claude sets `IS_SANDBOX=1`.
- **Notifications**: with target SDK 28, Android asks for notification permission itself; check `areNotificationsEnabled()`, not the
  POST_NOTIFICATIONS permission.
- Shell scripts must keep LF endings (`.gitattributes` handles this). The proot binaries are marked binary there too.
- Only aarch64 is supported. The x86_64 emulator cannot run the rootfs; test on a phone.

## Testing

For chat and session work, skip the phone's runtime: run the bridge on the PC (`CLAUDE_BRIDGE_TOKEN=<16+ chars> CLAUDE_BRIDGE_PORT=8767
node bridge/server.js`), `adb reverse tcp:8767 tcp:8767`, and enter the token under Advanced on the setup screen. Set `AGY_BIN` to a local
`agy` to try Antigravity sessions.

On a phone, the debug build is debuggable: `adb shell run-as dev.amang.codeandroid cat files/logs/bridge.log` (also `setup.log`,
`antigravity.log`). `adb` is at `%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe`. From Git Bash, set `MSYS_NO_PATHCONV=1` before
`adb shell` commands that contain device paths.
