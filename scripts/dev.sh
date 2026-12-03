#!/bin/bash

cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1

python3 -m http.server 8000 &
SERVER_PID=$!

trap 'kill "$SERVER_PID" 2>/dev/null' EXIT

# Tailscale serve is optional and this app bundle path is macOS-specific.
TAILSCALE='/Applications/Tailscale.app/Contents/MacOS/Tailscale'
if [ -x "$TAILSCALE" ]; then
  TAILSCALE_BE_CLI=1 "$TAILSCALE" serve localhost:8000
else
  echo "Tailscale.app not found; the app is available only at http://localhost:8000."
fi
