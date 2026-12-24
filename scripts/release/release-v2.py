#!/usr/bin/env python3
"""Release v2 Plan/Result 验证与旧计划迁移预演；不执行任何渠道写入。"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
BATCH = re.compile(r"^[0-9]{8}\.[1-9][0-9]*$")
SEMVER = re.compile(r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$")
HEX40 = re.compile(r"^[0-9a-f]{40}$")
HEX64 = re.compile(r"^[0-9a-f]{64}$")
UNITS = {"js-sdk", "cli", "java-sdk", "go-mobile"}
CHANNELS = {"anpm", "npm", "githubRelease"}
PACKAGE_TAGS = {"js-sdk": "js/v", "cli": "cli/v", "java-sdk": "java/v", "go-mobile": "packages/go-sdk/v"}


class ReleaseError(ValueError):
    pass


def require(condition, message):
    if not condition:
        raise ReleaseError(message)


def canonical(value):
    return (json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode()


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def load(path):
    path = Path(path)
    require(path.is_file() and not path.is_symlink(), f"缺少普通文件：{path}")
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        raise ReleaseError(f"JSON 非法：{path}") from error


def expected_channels(unit, publish_required=True):
    if not publish_required:
        return []
    return load(ROOT / "scripts/release/release-units.json")["units"][unit]["channels"]


def validate_plan(plan, batch=None):
    require(isinstance(plan, dict) and plan.get("schemaVersion") == 2 and plan.get("status") == "planned",
            "Release Plan v2 身份非法")
    batch_id = plan.get("batchId")
    require(isinstance(batch_id, str) and BATCH.fullmatch(batch_id) and (batch is None or batch == batch_id), "Release batch 非法")
    require(plan.get("repository") == "wuying-team/wuying-sdk" and plan.get("releaseTag") == f"release/{batch_id}",
            "Release Plan 仓库或批次 tag 非法")
    source = plan.get("source")
    require(isinstance(source, dict) and HEX40.fullmatch(str(source.get("preparationBaseCommit", ""))), "Release Plan 准备基线非法")
    packages = plan.get("packages")
    require(isinstance(packages, list) and packages, "Release Plan 缺少 packages")
    seen = set()
    for package in packages:
        unit, version = package.get("unit"), package.get("version")
        require(unit in UNITS and unit not in seen and SEMVER.fullmatch(str(version)), "Release package 单元或版本非法")
        require(package.get("tag") == PACKAGE_TAGS[unit] + version, f"包级 tag 非法：{unit}")
        channels = package.get("requiredChannels")
        require(channels == expected_channels(unit, package.get("publishRequired", True))
                and len(channels) == len(set(channels)), f"Release package 渠道非法：{unit}")
        require(package.get("bump") in {"major", "minor", "patch", "none"}, f"Release package bump 非法：{unit}")
        require(isinstance(package.get("releaseNotes"), str) and package["releaseNotes"].strip(), f"Release Notes 为空：{unit}")
        seen.add(unit)
    fragments = plan.get("fragments")
    require(isinstance(fragments, list) and fragments, "Release Plan 缺少 fragments")
    fragment_ids = set()
    for fragment in fragments:
        identity = fragment.get("id")
        require(isinstance(identity, str) and identity not in fragment_ids
                and fragment.get("path") == f".changes/{identity}.md"
                and HEX64.fullmatch(str(fragment.get("sha256", "")))
                and isinstance(fragment.get("includedUnits"), list)
                and fragment["includedUnits"] and set(fragment["includedUnits"]) <= seen, "Release fragment 非法")
        fragment_ids.add(identity)
    return plan


def validate_result(result, plan, plan_bytes):
    validate_plan(plan)
    require(isinstance(result, dict) and result.get("schemaVersion") == 2
            and result.get("batchId") == plan["batchId"]
            and result.get("planSha256") == sha256(plan_bytes), "Release Result 身份或 Plan 摘要非法")
    source = result.get("source")
    require(isinstance(source, dict) and all(HEX40.fullmatch(str(source.get(key, "")))
            for key in ("internalCommit", "promotionCommit", "publicCommit", "tree")), "Release Result S/P/Q 非法")
    packages = result.get("packages")
    require(isinstance(packages, list) and len(packages) == len(plan["packages"]), "Release Result package 集合非法")
    verified = failed = 0
    by_unit = {item.get("unit"): item for item in packages}
    require(len(by_unit) == len(packages), "Release Result package 重复")
    for planned in plan["packages"]:
        actual = by_unit.get(planned["unit"])
        require(actual and actual.get("version") == planned["version"] and actual.get("tag") == planned["tag"],
                f"Release Result package 身份非法：{planned['unit']}")
        channel_rows = actual.get("channels")
        require(isinstance(channel_rows, dict) and set(channel_rows) == set(planned["requiredChannels"]),
                f"Release Result 渠道集合非法：{planned['unit']}")
        for channel, row in channel_rows.items():
            require(channel in CHANNELS and isinstance(row, dict) and row.get("status") in {"verified", "failed"},
                    f"Release Result 渠道状态非法：{planned['unit']}/{channel}")
            require(isinstance(row.get("url"), str) and row["url"], f"Release Result 渠道 URL 为空：{planned['unit']}/{channel}")
            if row["status"] == "verified":
                verified += 1
                require(HEX64.fullmatch(str(row.get("sha256", ""))), f"已验证渠道缺少摘要：{planned['unit']}/{channel}")
            else:
                failed += 1
    expected = "completed" if failed == 0 else "partial" if verified else "failed"
    require(result.get("status") == expected, "Release Result 汇总状态与渠道结果不一致")
    require(isinstance(result.get("completedAt"), str) and result["completedAt"].endswith("Z"), "Release Result 完成时间非法")
    return result


def validate_result_change_paths(changes, batch):
    expected = f"releases/{batch}/result.json"
    require(changes == [("A", expected)], "Result 归档只允许新增当前批次 result.json")
    return expected


def git_bytes(root, ref, path):
    process = subprocess.run(["git", "show", f"{ref}:{path}"], cwd=root, capture_output=True, check=False)
    require(process.returncode == 0, f"固定 Git 对象缺少文件：{path}")
    return process.stdout


def validate_result_change(root, base, head, batch):
    require(HEX40.fullmatch(base) and HEX40.fullmatch(head) and BATCH.fullmatch(batch), "Result 归档 Git 参数非法")
    process = subprocess.run(["git", "diff", "--name-status", "--find-renames", base, head, "--"],
                             cwd=root, text=True, capture_output=True, check=False)
    require(process.returncode == 0, "无法读取 Result 归档变更")
    changes = []
    for line in process.stdout.splitlines():
        parts = line.split("\t")
        require(len(parts) == 2 and parts[0] in {"A", "M", "D"}, "Result 归档包含重命名或未知状态")
        changes.append((parts[0], parts[1]))
    result_path = validate_result_change_paths(changes, batch)
    plan_path = f"releases/{batch}/plan.json"
    plan_bytes = git_bytes(root, head, plan_path)
    plan = validate_plan(json.loads(plan_bytes), batch)
    base_plan = git_bytes(root, base, plan_path)
    require(base_plan == plan_bytes, "Result 归档不允许改变已审核 Plan")
    absent = subprocess.run(["git", "cat-file", "-e", f"{base}:{result_path}"], cwd=root,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
    require(absent.returncode != 0, "Result 在归档基线中已经存在")
    result_bytes = git_bytes(root, head, result_path)
    result = validate_result(json.loads(result_bytes), plan, plan_bytes)
    return {"schemaVersion": 2, "status": "passed", "batchId": batch, "baseCommit": base,
            "headCommit": head, "planSha256": sha256(plan_bytes), "resultSha256": sha256(result_bytes),
            "releaseStatus": result["status"]}


def notes(plan):
    rows = [f"# 发布批次 {plan['batchId']}", ""]
    for package in plan["packages"]:
        rows.extend([f"## {package['name']} {package['version']}", "", package["releaseNotes"].strip(), "",
                     "目标渠道：" + ("、".join(package["requiredChannels"]) or "无正式写入"), ""])
    rows.extend(["## 变更片段", ""])
    rows.extend(f"- `{item['path']}` → {', '.join(item['includedUnits'])}" for item in plan["fragments"])
    return "\n".join(rows).rstrip() + "\n"


def migrate_legacy(legacy, base_commit):
    require(isinstance(legacy, dict) and legacy.get("schemaVersion") == 1 and BATCH.fullmatch(str(legacy.get("batchId", ""))),
            "旧 Release Plan 非法")
    require(HEX40.fullmatch(base_commit), "迁移必须固定 preparation base commit")
    packages = []
    for old in legacy.get("packages", []):
        unit, version = old.get("unit"), old.get("version")
        require(unit in UNITS and SEMVER.fullmatch(str(version)), "旧 Release package 非法")
        release_notes = old.get("releaseNotes") or f"沿用已审核的 {old.get('name', unit)} {version} 首发说明；迁移不改变发布内容。"
        packages.append({"unit": unit, "name": old.get("name"), "previousVersion": old.get("previousVersion"),
                         "version": version, "bump": old.get("bump", "none"),
                         "publishRequired": old.get("publishRequired", True), "tag": PACKAGE_TAGS[unit] + version,
                         "changelog": old.get("changelog"), "requiredChannels": old.get("requiredChannels", expected_channels(unit)),
                         "releaseNotes": release_notes, "distribution": old.get("distribution", {})})
    plan = {"schemaVersion": 2, "batchId": legacy["batchId"], "status": "planned",
            "repository": "wuying-team/wuying-sdk", "source": {"preparationBaseCommit": base_commit},
            "releaseTag": f"release/{legacy['batchId']}", "packages": packages,
            "fragments": legacy.get("fragments", []), "deferredUnits": legacy.get("deferredUnits", []),
            "migration": {"fromSchemaVersion": 1, "legacyStatus": legacy.get("status"),
                          "initialRelease": legacy.get("initialRelease", False)}}
    return validate_plan(plan)


def write(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data if isinstance(data, bytes) else data.encode())


def parser():
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(dest="command", required=True)
    verify = commands.add_parser("verify")
    verify.add_argument("--batch", required=True); verify.add_argument("--root", default=str(ROOT)); verify.add_argument("--json", action="store_true")
    verify.add_argument("--require-unpublished", action="store_true")
    migrate = commands.add_parser("migrate-legacy")
    migrate.add_argument("--legacy", required=True); migrate.add_argument("--base-commit", required=True)
    migrate.add_argument("--output", required=True)
    archive = commands.add_parser("validate-result-change")
    archive.add_argument("--base", required=True); archive.add_argument("--head", required=True)
    archive.add_argument("--batch", required=True); archive.add_argument("--root", default=str(ROOT))
    commands.add_parser("verify-history-stdin")
    return cli


def main():
    args = parser().parse_args()
    try:
        if args.command == "verify-history-stdin":
            value = json.load(sys.stdin)
            plan_bytes = base64.b64decode(value["planBase64"], validate=True)
            plan = validate_plan(json.loads(plan_bytes), value["batchId"])
            if value.get("result") is not None:
                validate_result(value["result"], plan, plan_bytes)
        elif args.command == "migrate-legacy":
            plan = migrate_legacy(load(args.legacy), args.base_commit)
            output = Path(args.output)
            write(output / "plan.json", canonical(plan)); write(output / "notes.md", notes(plan))
            print(json.dumps({"schemaVersion": 2, "status": "planned", "batchId": plan["batchId"],
                              "plan": str(output / "plan.json"), "notes": str(output / "notes.md"),
                              "planSha256": sha256(canonical(plan))}, ensure_ascii=False))
        elif args.command == "verify":
            require(BATCH.fullmatch(args.batch), "Release batch 非法")
            directory = Path(args.root) / "releases" / args.batch
            plan_path = directory / "plan.json"; plan_bytes = plan_path.read_bytes(); plan = validate_plan(json.loads(plan_bytes), args.batch)
            result_path = directory / "result.json"
            result = validate_result(load(result_path), plan, plan_bytes) if result_path.exists() else None
            require(not args.require_unpublished or result is None, "版本计划审批要求批次尚未发布且不存在 Result")
            report = {"schemaVersion": 2, "batchId": args.batch, "planSha256": sha256(plan_bytes),
                      "plan": "valid", "result": "valid" if result else "not_published"}
            print(json.dumps(report, ensure_ascii=False, indent=2 if args.json else None))
        else:
            print(json.dumps(validate_result_change(Path(args.root), args.base, args.head, args.batch), ensure_ascii=False, indent=2))
        return 0
    except (ReleaseError, OSError, json.JSONDecodeError) as error:
        print(json.dumps({"schemaVersion": 2, "status": "failed", "code": "release_contract_invalid", "message": str(error)}, ensure_ascii=False), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
