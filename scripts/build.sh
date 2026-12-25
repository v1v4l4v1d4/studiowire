#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
(cd web && npm ci --prefer-offline --no-audit --no-fund && npm run build)
go build -trimpath -o bin/studiowire .
go build -trimpath -o bin/studiowire-hub ./cmd/studiowire-hub
