#!/bin/sh
set -eu
cd "$(dirname "$0")"
umask 077
exec env -i PATH=/usr/bin:/bin:/opt/homebrew/bin HOME="$PWD/runtime" TMPDIR="${TMPDIR:-/tmp}" EXECUTOR_KEY_STORAGE=file EXECUTOR_DATA_DIR="$PWD/runtime/data" EXECUTOR_PORT=49317 "$PWD/runtime/.executor/v2/launcher/2.0.0-beta.90/executor" "$@"
