#!/bin/bash
# Installs or updates the Anger Translator desktop agent for Slack.app on macOS.
#   ./install.sh          interactive
#   ./install.sh --yes    skip the risk confirmation (for updates and scripts)
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
HOME_DIR="$HOME/Library/Application Support/AngerTranslator"
LABEL=com.angertranslator.agent
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

fail() { echo "error: $*" >&2; exit 1; }

[ "$(uname)" = Darwin ] || fail "the desktop agent is macOS-only. On other systems use the Chrome extension."
[ -d /Applications/Slack.app ] || [ -d "$HOME/Applications/Slack.app" ] || fail "Slack.app not found. Install Slack from slack.com/downloads first."
NODE="$(command -v node)" || fail "Node.js 22 or newer is required: https://nodejs.org"
"$NODE" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' || fail "Node.js 22 or newer is required; found $("$NODE" -v)."

if [ "${1:-}" != --yes ]; then
  cat <<'EOF'
Anger Translator hooks Slack.app in a way Slack does not officially support. Before you install:

  1. Slack will run from a second profile with a local debugging port open (127.0.0.1:47823).
     Any program running on this Mac can read or control your Slack through that port.
  2. Every message you send, plus the last few messages of that conversation, is sent to the
     AI provider you configure. Check that your employer allows this.
  3. Slack restarts now and you sign in to your workspaces once more.

EOF
  read -r -p 'Type "yes" to continue: ' answer
  [ "$answer" = yes ] || fail "cancelled."
fi

if ! security find-generic-password -s angertranslator >/dev/null 2>&1; then
  [ -t 0 ] || fail 'no API key stored. Run: security add-generic-password -U -a "$USER" -s angertranslator -w "<key>"'
  echo 'Paste your Google Gemini API key (free at https://aistudio.google.com/apikey).'
  echo 'Using another provider? Press Enter to skip, then see "Other AI providers" in the README.'
  read -r -s -p 'API key: ' key; echo
  [ -z "$key" ] || security add-generic-password -U -a "$USER" -s angertranslator -w "$key"
fi

# The agent runs from its own copy, so this download can be moved or deleted afterwards.
mkdir -p "$HOME_DIR/app/extension" "$HOME/Library/LaunchAgents"
rsync -a --delete "$REPO/desktop" "$HOME_DIR/app/"
rsync -a --delete "$REPO/extension/core" "$HOME_DIR/app/extension/"

cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$NODE</string><string>$HOME_DIR/app/desktop/agent.mjs</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>StandardOutPath</key><string>$HOME_DIR/agent.log</string>
  <key>StandardErrorPath</key><string>$HOME_DIR/agent.log</string>
</dict>
</plist>
EOF

launchctl bootout "gui/$UID/$LABEL" 2>/dev/null || true
# bootout returns before the old instance is gone; bootstrapping over it fails with EIO.
while launchctl print "gui/$UID/$LABEL" >/dev/null 2>&1; do sleep 0.2; done
launchctl bootstrap "gui/$UID" "$PLIST"

cat <<EOF
Anger Translator is running and will start at login.
  - If Slack is open it restarts within a few seconds. The first time, sign in to your workspaces again.
  - Settings: $HOME_DIR/config.json   Log: $HOME_DIR/agent.log
  - Remove it with: "$HOME_DIR/app/desktop/uninstall.sh"
EOF
