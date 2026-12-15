#!/bin/bash
set -eu
umask 077
cd "$(dirname "$0")"
mkdir -p runtime
if [ ! -x runtime/.executor/v2/launcher/2.0.0-beta.90/executor ]; then
  (cd runtime; export HOME="$PWD"
   npm install --no-audit --no-fund --ignore-scripts --save-exact --prefix . executor@2.0.0-beta.90
   ./node_modules/.bin/executor --version)
fi
if curl -s -o /dev/null http://127.0.0.1:49317/ || curl -s -o /dev/null http://127.0.0.1:49318/; then
  echo 'Lab port in use. No process changed.' >&2
  exit 1
fi
./local.sh serve >runtime/log 2>&1 &
backend=$!
trap 'kill "$backend" 2>/dev/null || true' EXIT
for i in {1..50}; do
  kill -0 "$backend"
  if curl -fs http://127.0.0.1:49317/ >/dev/null; then break; fi
  sleep 0.3
done
curl -fs http://127.0.0.1:49317/ >/dev/null
echo 'Browser test at http://127.0.0.1:49318/test'
python3 lab.py
