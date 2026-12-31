#!/usr/bin/env bash
# uninstall.sh
# Turns WINkey tools off (which gives Super+V back to GNOME) and removes it.
# Your saved history in ~/.local/share/winkey-tools is left alone; delete that folder to remove it too.
set -euo pipefail

UUID="winkey-tools@cbytestech.com"
DEST="$HOME/.local/share/gnome-shell/extensions/$UUID"

gnome-extensions disable "$UUID" 2>/dev/null || true
# If the shell wasn't running the extension, put GNOME's Super+V back by hand.
saved=$(gsettings --schemadir "$DEST/schemas" get org.gnome.shell.extensions.winkey-tools saved-message-tray-keys 2>/dev/null || echo "@as []")
if [ "$saved" != "@as []" ]; then
  gsettings set org.gnome.shell.keybindings toggle-message-tray "$saved"
fi
rm -rf "$DEST"
echo "Removed. Log out and back in to finish. Your history is still in ~/.local/share/winkey-tools."
