#!/bin/bash
set -euo pipefail
SDK_RELEASE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
node "$SDK_RELEASE_ROOT/scripts/generate-release.js"
