#!/usr/bin/env python3
"""Create and verify the immutable authorization produced by a merged internal Release CR."""
import argparse
from datetime import datetime
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
SHA = re.compile(r"(?!0{40}$)[0-9a-f]{40}")
BATCH = re.compile(r"\d{8}\.[1-9]\d*")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def git(*args, root=None):
    root = ROOT if root is None else root
    result = subprocess.run(["git", *args], cwd=root, text=True, capture_output=True, timeout=30)
    require(result.returncode == 0, "Git 来源核验失败")
    return result.stdout.strip()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def timestamp(value):
    require(isinstance(value, str), "授权时间缺失")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise ValueError("授权时间格式非法") from None
    require(parsed.tzinfo is not None and parsed.utcoffset() is not None, "授权时间必须包含时区")
    return value


def safe_relative(value, prefix=None):
    require(isinstance(value, str) and value == str(PurePosixPath(value)) and not value.startswith("/")
            and ".." not in PurePosixPath(value).parts and "\\" not in value, "授权文件路径非法")
    if prefix:
        require(value.startswith(prefix), "授权文件路径超出允许范围")
    path = ROOT / value
    require(path.is_file() and not path.is_symlink(), "授权文件不存在或为符号链接")
    return path


def validate(value, root=None):
    global ROOT
    previous = ROOT
    ROOT = Path(previous if root is None else root).resolve()
    try:
        require(isinstance(value, dict) and value.get("schemaVersion") == 1
                and value.get("status") == "authorized", "Release 授权 schema 非法")
        cr = value.get("internalCR")
        require(isinstance(cr, dict) and isinstance(cr.get("number"), int) and cr["number"] > 0
                and re.fullmatch(r"https://code\.alibaba-inc\.com/ytz/wuying-sdk/(?:codereview|merge_requests)/\d+", cr.get("url", ""))
                and isinstance(cr.get("reviewer"), str) and cr["reviewer"].strip(), "Release CR 身份非法")
        approved = value.get("approvedHeadCommit")
        internal = value.get("internalCommit")
        tree = value.get("internalTree")
        require(SHA.fullmatch(approved or "") and SHA.fullmatch(internal or "") and SHA.fullmatch(tree or ""), "授权提交非法")
        require(git("rev-parse", "HEAD", root=ROOT) == internal
                and git("rev-parse", "HEAD^{tree}", root=ROOT) == tree, "授权未绑定当前内网提交")
        parents = git("show", "-s", "--format=%P", internal, root=ROOT).split()
        require(approved in parents, "Release CR 审批 head 不是合并提交父节点")
        approved_at, merged_at = timestamp(value.get("approvedAt")), timestamp(value.get("mergedAt"))
        require(datetime.fromisoformat(approved_at.replace("Z", "+00:00"))
                <= datetime.fromisoformat(merged_at.replace("Z", "+00:00")), "批准时间晚于合并时间")
        plan = value.get("plan")
        require(isinstance(plan, dict) and BATCH.fullmatch(plan.get("batchId", ""))
                and plan.get("path") == f"releases/{plan.get('batchId')}.json"
                and re.fullmatch(r"[0-9a-f]{64}", plan.get("sha256", "")), "授权计划身份非法")
        plan_path = safe_relative(plan["path"], "releases/")
        plan_bytes = plan_path.read_bytes()
        require(digest(plan_bytes) == plan["sha256"], "授权计划摘要改变")
        parsed = json.loads(plan_bytes)
        require(parsed.get("schemaVersion") == 1 and parsed.get("status") == "planned"
                and parsed.get("batchId") == plan["batchId"] and parsed.get("packages"), "授权计划内容非法")
        fragments = value.get("fragments")
        require(isinstance(fragments, list) and fragments
                and [item.get("path") for item in fragments] == sorted(item.get("path") for item in fragments), "授权片段缺失或未排序")
        for item in fragments:
            path = safe_relative(item.get("path"), ".changes/")
            require(re.fullmatch(r"[0-9a-f]{64}", item.get("sha256", ""))
                    and digest(path.read_bytes()) == item["sha256"], "授权片段摘要改变")
        expected = [{"unit": item["unit"], "version": item["version"],
                     "channels": item.get("requiredChannels", [])}
                    for item in parsed["packages"] if item.get("publishRequired") is True]
        require(value.get("releases") == expected and expected, "授权发布单元与计划不一致")
        return value
    finally:
        ROOT = previous


def create(args):
    plan_path = safe_relative(args.plan, "releases/")
    plan_bytes = plan_path.read_bytes()
    plan = json.loads(plan_bytes)
    require(BATCH.fullmatch(plan.get("batchId", "")) and args.plan == f"releases/{plan['batchId']}.json", "Release Plan 路径或批次非法")
    fragments = []
    for item in plan.get("fragments", []):
        path = safe_relative(item.get("path"), ".changes/")
        fragments.append({"path": item["path"], "sha256": digest(path.read_bytes())})
    value = {
        "schemaVersion": 1,
        "status": "authorized",
        "internalCR": {"number": args.cr_number, "url": args.cr_url, "reviewer": args.reviewer},
        "approvedHeadCommit": args.approved_head,
        "internalCommit": git("rev-parse", "HEAD"),
        "internalTree": git("rev-parse", "HEAD^{tree}"),
        "plan": {"batchId": plan["batchId"], "path": args.plan, "sha256": digest(plan_bytes)},
        "fragments": sorted(fragments, key=lambda item: item["path"]),
        "releases": [{"unit": item["unit"], "version": item["version"], "channels": item.get("requiredChannels", [])}
                     for item in plan.get("packages", []) if item.get("publishRequired") is True],
        "approvedAt": args.approved_at,
        "mergedAt": args.merged_at,
    }
    return validate(value)


def create_from_merge(args):
    internal = git("rev-parse", "HEAD")
    parents = git("show", "-s", "--format=%P", internal).split()
    require(len(parents) == 2, "Release CR 必须以双亲合并提交进入 master")
    message = git("show", "-s", "--format=%B", internal)
    urls = re.findall(r"https://code\.alibaba-inc\.com/ytz/wuying-sdk/codereview/(\d+)", message)
    require(len(urls) == 1, "Release CR 合并提交缺少唯一 Code 链接")
    changed = git("diff", "--name-only", "--diff-filter=AM", parents[0], internal, "--", "releases/*.json").splitlines()
    require(len(changed) == 1 and re.fullmatch(r"releases/\d{8}\.[1-9]\d*\.json", changed[0]),
            "Release CR 必须恰好新增或更新一份 Release Plan")
    merged_at = git("show", "-s", "--format=%cI", internal)
    reviewer = git("show", "-s", "--format=%cn <%ce>", internal)
    generated = argparse.Namespace(
        plan=changed[0], cr_number=int(urls[0]),
        cr_url=f"https://code.alibaba-inc.com/ytz/wuying-sdk/codereview/{urls[0]}",
        reviewer=reviewer, approved_head=parents[1], approved_at=merged_at, merged_at=merged_at,
    )
    return create(generated)


def write(value, output):
    data = (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()
    if output == "-":
        sys.stdout.buffer.write(data)
        return
    destination = (ROOT / output).resolve()
    require(destination.is_relative_to(ROOT / ".ci-results") or destination.is_relative_to(ROOT / "_output"),
            "授权只允许写入 CI 输出目录")
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    new = commands.add_parser("create")
    new.add_argument("--plan", required=True); new.add_argument("--cr-number", required=True, type=int)
    new.add_argument("--cr-url", required=True); new.add_argument("--reviewer", required=True)
    new.add_argument("--approved-head", required=True); new.add_argument("--approved-at", required=True)
    new.add_argument("--merged-at", required=True); new.add_argument("--output", default="-")
    merged = commands.add_parser("create-from-merge")
    merged.add_argument("--output", default="-")
    verify = commands.add_parser("verify")
    verify.add_argument("--file", required=True); verify.add_argument("--output", default="-")
    args = parser.parse_args()
    if args.command == "create":
        write(create(args), args.output)
    elif args.command == "create-from-merge":
        write(create_from_merge(args), args.output)
    else:
        raw = safe_relative(args.file).read_bytes()
        value = validate(json.loads(raw))
        write({"schemaVersion": 1, "valid": True, "sha256": digest(raw), "authorization": value}, args.output)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, json.JSONDecodeError) as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(2)
