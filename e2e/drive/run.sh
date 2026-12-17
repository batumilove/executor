#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# The published package lacks Drive ranges and checksums. Build the reviewed fork
# in a disposable directory until a release includes these operations.
revision=011f49f97a5e92ba93e09996c9b65e460886ee27
checkout=$(mktemp -d)
trap 'rm -rf "$checkout"' EXIT
(
  cd "$checkout"
  git init -q
  git fetch -q --depth=1 https://github.com/batumilove/emulate.git "$revision"
  git checkout -q --detach "$revision"
  pnpm --filter '@executor-js/emulate...' install --frozen-lockfile
  pnpm exec turbo build --filter=@executor-js/emulate --concurrency=4
)
DRIVE_EMULATOR="$checkout/packages/emulate/dist/api.js" vitest run --project drive
