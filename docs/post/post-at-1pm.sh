#!/usr/bin/env bash
# docs/post/post-at-1pm.sh : posts the WINkey tools announcement to the CookieBytes Facebook page (run by a systemd timer).
export PATH="$HOME/.local/opt/node22/bin:$PATH"
D="$HOME/Desktop/Projects/winkey-tools/docs/post"
cd "$HOME/Desktop/Projects/Kesher" && node src/cli.js post facebook --page "CookieBytes" \
  --text "$(cat "$D/caption.txt")" --image "$D/winkey-tools-post.png"
