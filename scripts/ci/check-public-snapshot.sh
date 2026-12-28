#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/../.." && pwd)"
work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT
snapshot="$work_dir/public"

python3 "$repo_root/scripts/ci/public_projection.py" \
  --repo "$repo_root" --source HEAD --policy HEAD --output "$snapshot" \
  > "$work_dir/projection.json"

for excluded in \
  config/github-public-excludes.txt \
  .aoneci \
  docs \
  llms-full.txt \
  demos/agentshell-web-demo \
  integrations/deepseek-harness; do
  [[ ! -e "$snapshot/$excluded" ]] || {
    printf 'public snapshot unexpectedly contains %s\n' "$excluded" >&2
    exit 1
  }
done

git -C "$snapshot" init --quiet --initial-branch=main
git -C "$snapshot" -c user.name=ProjectionFixture -c user.email=projection@example.invalid \
  -c core.hooksPath=/dev/null add --all
git -C "$snapshot" -c user.name=ProjectionFixture -c user.email=projection@example.invalid \
  -c core.hooksPath=/dev/null commit --quiet -m "Public projection fixture"

node "$(cd "$snapshot" && pwd -P)/scripts/check-docs.mjs"
make -C "$snapshot" check-ci-public
