#!/usr/bin/env bash
# install.sh
# Installs WINkey tools for the current user. Run it from the folder you downloaded: ./install.sh
set -euo pipefail

UUID="winkey-tools@cbytestech.com"
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/extension"
DEST="$HOME/.local/share/gnome-shell/extensions/$UUID"

command -v gnome-shell >/dev/null || { echo "This needs GNOME Shell (Ubuntu's normal desktop)."; exit 1; }
command -v glib-compile-schemas >/dev/null || { echo "Missing glib-compile-schemas: sudo apt install libglib2.0-bin"; exit 1; }

ver=$(gnome-shell --version | grep -oE '[0-9]+' | head -1)
if [ "$ver" -lt 45 ]; then
  echo "GNOME $ver is too old; this needs GNOME 45 or newer (Ubuntu 24.04 or newer)."
  exit 1
fi

mkdir -p "$(dirname "$DEST")"
if [ -L "$DEST" ]; then rm "$DEST"; fi
rm -rf "$DEST"
cp -r "$SRC" "$DEST"
glib-compile-schemas "$DEST/schemas"

# Upgrading from an older name (Clipstack, then WINux extras): carry over settings and history, remove the old copy.
for OLD in clipstack winux-extras; do
  OLD_UUID="$OLD@cbytestech.com"
  OLD_DEST="$HOME/.local/share/gnome-shell/extensions/$OLD_UUID"
  [ -d "$OLD_DEST/schemas" ] || continue
  for key in toggle-popup toggle-picker saved-message-tray-keys take-over-super-v history-size save-history keep-images \
             paste-on-select show-indicator private-mode excluded-apps recent-emoji recent-gifs gif-paste-mode gif-api-key; do
    val=$(gsettings --schemadir "$OLD_DEST/schemas" get "org.gnome.shell.extensions.$OLD" "$key" 2>/dev/null) || continue
    gsettings --schemadir "$DEST/schemas" set org.gnome.shell.extensions.winkey-tools "$key" "${val#@as }" || true
  done
  gsettings --schemadir "$OLD_DEST/schemas" reset-recursively "org.gnome.shell.extensions.$OLD" 2>/dev/null || true
  gnome-extensions disable "$OLD_UUID" 2>/dev/null || true
  if [ -d "$HOME/.local/share/$OLD" ] && [ ! -e "$HOME/.local/share/winkey-tools" ]; then
    mv "$HOME/.local/share/$OLD" "$HOME/.local/share/winkey-tools"
  fi
  rm -rf "$OLD_DEST" "$HOME/.cache/$OLD" "$HOME/Downloads/.$OLD-gifs"
  cur=$(gsettings get org.gnome.shell enabled-extensions)
  gsettings set org.gnome.shell enabled-extensions "$(python3 -c "
import ast,sys
cur=ast.literal_eval(sys.argv[1].replace('@as ',''))
print(str([c for c in cur if c!='$OLD_UUID']))" "$cur")"
  echo "Moved your settings and history over from $OLD."
done
gnome-extensions enable "$UUID" 2>/dev/null || \
  gsettings set org.gnome.shell enabled-extensions "$(python3 -c "
import ast,subprocess
cur=ast.literal_eval(subprocess.check_output(['gsettings','get','org.gnome.shell','enabled-extensions']).decode().replace('@as ',''))
print(str(sorted(set(cur)|{'$UUID'})))")"

# Ubuntu's own emoji box also claims Win+; so free that one key for the picker (Win+. stays Ubuntu's).
if gsettings list-keys org.freedesktop.ibus.panel.emoji 2>/dev/null | grep -qx hotkey; then
  gsettings set org.freedesktop.ibus.panel.emoji hotkey "['<Super>period']" || true
fi

echo "Installed to $DEST"
if [ "${XDG_SESSION_TYPE:-}" = "wayland" ]; then
  echo "Log out and back in once, then press Super+V."
else
  echo "Press Alt+F2, type r, press Enter (or log out and back in), then press Super+V."
fi
