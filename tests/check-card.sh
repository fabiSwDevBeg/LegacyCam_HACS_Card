#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
asset="$(node -p 'require("./hacs.json").filename')"
node --check "dist/$asset"
node tests/night-vision.cjs
