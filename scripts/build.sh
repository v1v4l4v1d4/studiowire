#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
case "$*" in
  ""|--install) ;;
  *) echo "Usage: $0 [--install]" >&2; exit 2 ;;
esac
(cd web && npm ci --prefer-offline --no-audit --no-fund && npm run build)
go build -trimpath -o bin/studiowire .
go build -trimpath -o bin/studiowire-hub ./cmd/studiowire-hub
# Keep distribution artifacts unchanged. Only the installed copy is signed.
if [ "${1:-}" = --install ]; then
  ./bin/studiowire install
fi
