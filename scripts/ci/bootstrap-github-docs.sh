#!/usr/bin/env bash
# 一次性人工迁移入口；不复用或放宽正常 promote 的防覆盖逻辑。
set -euo pipefail
repo_root="$(cd "$(dirname "$0")/../.." && pwd)"
exec python3 "$repo_root/scripts/ci/bootstrap_github.py"
