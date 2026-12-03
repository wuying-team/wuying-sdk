#!/usr/bin/env bash
# 只收集已通过检查的包；构建由原语言任务负责。
set -euo pipefail
exec "${PYTHON_BIN:-python3}" "$(cd "$(dirname "$0")" && pwd)/package_artifacts.py" "$@"
