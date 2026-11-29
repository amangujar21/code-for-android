#!/bin/bash
# Installs everything the app needs inside its Debian rootfs. The app runs it through proot (as fake root)
# with the bridge bundle beside it in /tmp/code-setup, and reads "@@progress <step> [percent]" lines from
# its output for the progress bar. Safe to re-run.
#
#   setup-debian.sh full     apt packages, the bridge and Claude Code
#   setup-debian.sh bridge   only the bridge, plus Claude Code when the new bridge needs another version
set -euo pipefail

MODE="${1:-full}"
PAYLOAD=/tmp/code-setup
BRIDGE_HOME=/opt/code-bridge
CLAUDE_DIR=/opt/claude

progress() { echo "@@progress $*"; }
die() { echo "Setup failed: $*" >&2; exit 1; }

[ "$(uname -m)" = aarch64 ] || die "only 64-bit ARM phones are supported (found $(uname -m))"
[ -f "$PAYLOAD/bridge.tgz" ] || die "the bridge bundle is missing from $PAYLOAD"

# python3 is for the novel harness's calibrate.py; installs from before 0.7.3 lack it.
if [ "$MODE" = full ] || ! command -v node >/dev/null 2>&1 || ! command -v python3 >/dev/null 2>&1; then
  progress packages
  echo "Installing Node.js and tools"
  apt-get update
  apt-get install -y --no-install-recommends ca-certificates curl git ripgrep nodejs procps less python3
fi

progress bridge
echo "Installing the bridge"
rm -rf "$BRIDGE_HOME/app.new"
mkdir -p "$BRIDGE_HOME/app.new"
tar -xzf "$PAYLOAD/bridge.tgz" -C "$BRIDGE_HOME/app.new"
node "$BRIDGE_HOME/app.new/install.mjs" deps "$BRIDGE_HOME/app.new"

# Each Agent SDK release is built against one Claude Code version; another may not speak its protocol.
CLAUDE_VERSION="$(node -p 'require("/opt/code-bridge/app.new/node_modules/@anthropic-ai/claude-agent-sdk/package.json").claudeCodeVersion')"
[ -n "$CLAUDE_VERSION" ] && [ "$CLAUDE_VERSION" != undefined ] || die "the Agent SDK does not say which Claude Code it needs"
if [ "$(cat "$CLAUDE_DIR/version" 2>/dev/null || true)" != "$CLAUDE_VERSION" ] || [ ! -x "$CLAUDE_DIR/claude" ]; then
  progress claude 0
  node "$BRIDGE_HOME/app.new/install.mjs" claude "$CLAUDE_VERSION" "$CLAUDE_DIR"
else
  echo "Claude Code $CLAUDE_VERSION is already installed"
fi
ln -sf "$CLAUDE_DIR/claude" /usr/local/bin/claude

rm -rf "$BRIDGE_HOME/app.old"
[ -d "$BRIDGE_HOME/app" ] && mv "$BRIDGE_HOME/app" "$BRIDGE_HOME/app.old"
mv "$BRIDGE_HOME/app.new" "$BRIDGE_HOME/app"
rm -rf "$BRIDGE_HOME/app.old"

# gemini-write: Antigravity's models through `agy acp`, for the novel harness's /scene --writer antigravity.
# (The Gemini app writer needs no command: Claude sessions get the bridge's `gemini` tool.)
printf '#!/bin/sh\nexec node /opt/code-bridge/app/tools/gemini-write.mjs "$@"\n' > /usr/local/bin/gemini-write
chmod 755 /usr/local/bin/gemini-write
rm -f /usr/local/bin/gemini-chat

# Bundled skills. Same-named files are replaced, so updates reach the phone; others are left alone.
# Project templates (claude/templates) stay in $BRIDGE_HOME/app, where the skills copy them from.
echo "Installing the bundled skills"
mkdir -p /root/.claude/skills
cp -R "$BRIDGE_HOME/app/claude/skills/." /root/.claude/skills/
# The chapter workflow that the novel harness replaced (bundled up to 0.7.2).
rm -rf /root/.claude/skills/{new-novel,write-chapter,revise-chapter,summarize-chapters}
rm -f /root/.claude/agents/{chapter-writer,chapter-summarizer}.md

# Files in phone storage belong to another Android user id, which git otherwise refuses to work in.
git config --global --get-all safe.directory | grep -qx '\*' || git config --global --add safe.directory '*'

# Written last: the app treats a matching version as "nothing to update".
node -p 'require("/opt/code-bridge/app/package.json").version' > "$BRIDGE_HOME/version"
rm -rf "$PAYLOAD"
progress done
echo "Setup finished: bridge $(cat "$BRIDGE_HOME/version"), Claude Code $CLAUDE_VERSION"
