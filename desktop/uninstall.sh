#!/bin/bash
# Removes the Anger Translator desktop agent.
#   ./uninstall.sh           stop and remove the agent; keep settings and the hooked Slack profile
#   ./uninstall.sh --purge   also delete settings, the log, and the hooked Slack profile
set -euo pipefail

HOME_DIR="$HOME/Library/Application Support/AngerTranslator"
LABEL=com.angertranslator.agent

launchctl bootout "gui/$UID/$LABEL" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
security delete-generic-password -s angertranslator >/dev/null 2>&1 || true

if [ "${1:-}" = --purge ]; then
  rm -rf "$HOME_DIR"
else
  rm -rf "$HOME_DIR/app"
  echo "Kept your settings and the hooked Slack profile in: $HOME_DIR"
  echo "Run with --purge to delete them (this signs that copy of Slack out)."
fi
echo "Anger Translator is removed. Quit and reopen Slack to return to your normal profile, with no debugging port."
