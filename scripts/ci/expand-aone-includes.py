#!/usr/bin/env python3
"""展开本地 include 后交给 a1 lint，避免误用未推送的远端旧片段。"""
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[2]
INCLUDE = ROOT / ".aoneci/include"
ACTIVE_ENTRIES = ROOT / ".aoneci"
LEGACY_ENTRIES = ROOT / "docs/archive/cicd/legacy-aoneci"
LEGACY_ENTRY_NAMES = {
    "pipeline-ci.yml",
    "toolchain-acceptance.yml",
    "promote-github-v2.yml",
    "bootstrap-github.yml",
    "release-plan-v2.yml",
    "result-archive-v2.yml",
    "security-scan.yml",
}


def expand(path, stack=()):
    path = path.resolve()
    if path in stack:
        raise ValueError("include 循环")
    result = []
    for line in path.read_text().splitlines():
        match = re.fullmatch(r"(\s*)(- )?<<: !include ([A-Za-z0-9_./-]+)", line)
        if not match:
            result.append(line)
            continue
        indent, sequence, relative = match.groups()
        child = (INCLUDE / relative).resolve()
        if INCLUDE not in child.parents:
            raise ValueError("include 越界")
        lines = expand(child, stack + (path,)).splitlines()
        if sequence:
            # 注释放在列表项之前，第一条属性前加 '- '。
            started = False
            for item in lines:
                if not started and item and not item.startswith("#"):
                    result.append(indent + "- " + item)
                    started = True
                elif started:
                    result.append(indent + "  " + item)
                else:
                    result.append(indent + item)
        else:
            result.extend(indent + item if item else "" for item in lines)
    return "\n".join(result) + "\n"


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3):
        raise SystemExit("用法：python3 scripts/ci/expand-aone-includes.py .ci-results/pipeline-expanded.yml [入口文件名]")
    entry = sys.argv[2] if len(sys.argv) == 3 else "pipeline-ci.yml"
    if entry not in ("pipeline-ci.yml", "ci-change.yml", "ci-certify.yml", "toolchain-sync.yml", "toolchain-acceptance.yml", "promote-github.yml", "promote-github-v2.yml", "bootstrap-github.yml", "publish-node-anpm.yml", "release-prepare.yml", "release-plan-v2.yml", "result-archive-v2.yml", "release-evidence-check.yml", "import-github-pr.yml", "security-scan.yml"):
        raise SystemExit("仅允许展开已知 CI、扫描、晋级、导入或发布入口")
    destination = Path(sys.argv[1]).resolve()
    if ROOT / ".ci-results" not in destination.parents:
        raise SystemExit("展开文件只允许写入 .ci-results")
    destination.parent.mkdir(parents=True, exist_ok=True)
    entry_root = LEGACY_ENTRIES if entry in LEGACY_ENTRY_NAMES else ACTIVE_ENTRIES
    destination.write_text(expand(entry_root / entry))
