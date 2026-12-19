#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
out=docs/avica-kv-editor/edit-icon-browser
profile=$(mktemp -d /tmp/alfrd-brave-profile-XXXXXX)
PYTHONPATH=src /home/avi/.local/share/uv/tools/alfrd/bin/python docs/avica-kv-editor/browser/server.py 19871 > "$out/server.log" 2>&1 &
server_pid=$!
/usr/bin/brave-browser --headless=new --remote-debugging-port=19872 --user-data-dir="$profile" --no-first-run --no-sandbox about:blank > "$out/brave.log" 2>&1 &
browser_pid=$!
trap 'kill "$server_pid" "$browser_pid" 2>/dev/null || true' EXIT
sleep 3
node "$out/driver.mjs" > "$out/driver.log" 2>&1
