#!/usr/bin/env python3
"""CI/CD v2 的稳定机器入口；只处理本地证据，不读取或写入生产身份。"""

from __future__ import annotations

import argparse
import csv
import fnmatch
import hashlib
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path, PurePosixPath


ROOT = Path(__file__).resolve().parents[2]
TASKS_FILE = ROOT / "ci/tasks.json"
TOOLCHAIN_SCRIPT = ROOT / "scripts/ci/toolchain.py"
TOOLCHAIN_LOCK = ROOT / ".ci/toolchains/toolchain-lock.json"
RELEASE_AUTHORIZATION_SCRIPT = ROOT / "scripts/release/release-authorization.py"
COMMIT_LENGTH = 40
SHA256_LENGTH = 64
OPERATIONS = {"merge-internal", "approve-release-plan", "promote-public", "publish-release", "import-external"}
TERMINAL = {"rejected", "succeeded", "failed", "needs_attention", "canceled"}
TRANSITIONS = {
    "planned": {"running", "canceled"},
    "running": {"awaiting_approval", "succeeded", "failed", "needs_attention", "canceled"},
    "awaiting_approval": {"approved", "rejected", "canceled"},
    "approved": {"running", "canceled"},
}


class ContractError(ValueError):
    """机器契约验证失败。"""


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ContractError(message)


def canonical(value: object) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode()


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def parse_time(value: str) -> datetime:
    require(value.endswith("Z"), "时间必须使用 UTC Z 格式")
    try:
        parsed = datetime.fromisoformat(value[:-1] + "+00:00")
    except ValueError as error:
        raise ContractError("时间格式非法") from error
    require(parsed.tzinfo == timezone.utc, "时间必须是 UTC")
    return parsed


def utc_now() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


def timestamp(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def is_hex(value: object, length: int) -> bool:
    return isinstance(value, str) and len(value) == length and all(char in "0123456789abcdef" for char in value)


def load_json(path: Path) -> object:
    require(path.is_file() and not path.is_symlink(), f"缺少普通 JSON 文件：{path}")
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        raise ContractError(f"JSON 非法：{path}") from error


def write_json(value: object, output: str | None) -> None:
    data = canonical(value)
    if output in (None, "-"):
        sys.stdout.buffer.write(data)
        return
    destination = Path(output)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(data)


def load_tasks(path: Path = TASKS_FILE) -> dict:
    config = load_json(path)
    require(isinstance(config, dict) and config.get("schemaVersion") == 1, "任务清单 schema 非法")
    require(isinstance(config.get("commonPaths"), list) and isinstance(config.get("tasks"), dict), "任务清单结构非法")
    for task_id, task in config["tasks"].items():
        require(task_id and isinstance(task, dict), "任务标识非法")
        require(task.get("responsibility") in {"package", "infrastructure"}, f"任务责任域非法：{task_id}")
        for field in ("paths", "commands", "dependencies", "artifactSlots"):
            require(isinstance(task.get(field), list), f"任务字段非法：{task_id}/{field}")
        require(all(item in config["tasks"] for item in task["dependencies"]), f"任务依赖不存在：{task_id}")
        require(task.get("aoneParam") is None or (isinstance(task.get("aoneParam"), str)
                and task["aoneParam"].startswith("run_")), f"任务 Aone 参数非法：{task_id}")
        require(isinstance(task.get("change"), bool) and isinstance(task.get("certification"), bool), f"任务阶段非法：{task_id}")
    return config


def clean_path(value: str) -> str:
    normalized = value.strip().replace("\\", "/")
    require(normalized and not normalized.startswith("/") and "\0" not in normalized, "变更路径非法")
    path = PurePosixPath(normalized)
    require(".." not in path.parts and "." not in path.parts, "变更路径越界")
    return path.as_posix()


def matches(path: str, pattern: str) -> bool:
    return fnmatch.fnmatchcase(path, pattern) or (pattern.startswith("**/") and fnmatch.fnmatchcase(path, pattern[3:]))


def documentation_path(path: str, config: dict | None = None) -> bool:
    config = config or load_tasks()
    return (not any(matches(path, pattern) for pattern in config.get("functionalPaths", []))
            and any(matches(path, pattern) for pattern in config.get("documentationPaths", [])))


def impact(paths: list[str], config: dict | None = None) -> dict:
    config = config or load_tasks()
    changed = sorted(set(clean_path(path) for path in paths))
    common = sorted(path for path in changed if not documentation_path(path, config)
                    and (any(matches(path, pattern) for pattern in config["commonPaths"])
                         or not any(matches(path, pattern) for task in config["tasks"].values()
                                    for pattern in task["paths"])))
    selected = set()
    reasons: dict[str, list[str]] = {}
    for task_id, task in config["tasks"].items():
        if not task["change"]:
            continue
        matched = changed if common else [path for path in changed
                   if any(matches(path, pattern) for pattern in task["paths"])
                   and (task["responsibility"] != "package" or not documentation_path(path, config))]
        if matched:
            selected.add(task_id)
            reasons[task_id] = sorted(set(common if common else matched))
    changed_selection = True
    while changed_selection:
        changed_selection = False
        for task_id in list(selected):
            for dependency in config["tasks"][task_id]["dependencies"]:
                if dependency not in selected:
                    selected.add(dependency)
                    reasons[dependency] = [f"dependency:{task_id}"]
                    changed_selection = True
        selected_parameters = {config["tasks"][task_id]["aoneParam"] for task_id in selected}
        for task_id, task in config["tasks"].items():
            if task["change"] and task["aoneParam"] in selected_parameters and task_id not in selected:
                selected.add(task_id)
                reasons[task_id] = [f"aone-param:{task['aoneParam']}"]
                changed_selection = True
    ordered = [task_id for task_id in config["tasks"] if task_id in selected]
    aone_parameters = sorted({task["aoneParam"] for task in config["tasks"].values() if task["aoneParam"]})
    selected_parameters = {config["tasks"][task_id]["aoneParam"] for task_id in selected}
    result = {
        "schemaVersion": 1,
        "mode": "all" if common else "affected",
        "changedPaths": changed,
        "commonPaths": common,
        "selected": [{"task": task_id, "owner": config["tasks"][task_id]["owner"],
                      "responsibility": config["tasks"][task_id]["responsibility"],
                      "reasons": reasons[task_id], "commands": config["tasks"][task_id]["commands"]}
                     for task_id in ordered],
        "skipped": [task_id for task_id, task in config["tasks"].items() if task["change"] and task_id not in selected],
        "aoneParams": {name: name in selected_parameters for name in aone_parameters},
    }
    result["documentationOnly"] = bool(changed) and all(documentation_path(path, config) for path in changed)
    result["github"] = {area: result["aoneParams"][parameter] for area, parameter in {
        "node": "run_node", "go": "run_go", "java": "run_java", "cli": "run_cli",
        "android": "run_android", "contracts": "run_contracts", "docs": "run_docs",
        "docs_site": "run_docs_site", "release": "run_changelog"}.items()}
    result["github"]["ios"] = result["github"]["go"] or any(
        path.startswith("packages/ios-sdk/") and not documentation_path(path, config) for path in changed)
    result["security"] = {language: bool(common) or any(
        path.endswith(suffixes) for path in changed)
        for language, suffixes in {"javascript-typescript": (".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", "package.json", "package-lock.json"),
                                   "go": (".go", "go.mod", "go.sum"),
                                   "java-kotlin": (".java", ".kt", ".kts", "pom.xml", ".gradle")}.items()}
    return result


def git_paths(base: str, head: str) -> list[str]:
    require(is_hex(base, COMMIT_LENGTH) and is_hex(head, COMMIT_LENGTH), "Git diff 必须固定完整 SHA")
    process = subprocess.run(["git", "diff", "--no-renames", "--name-only", "-z", "--diff-filter=ACDMRTUXB", base, head, "--"],
                             cwd=ROOT, capture_output=True, check=False)
    require(process.returncode == 0, "无法读取固定 Git 变更范围")
    return [path.decode("utf-8") for path in process.stdout.split(b"\0") if path]


def doctor(results_dir: Path, selection: dict) -> dict:
    config = load_tasks()
    selected = [item["task"] if isinstance(item, dict) else item for item in selection.get("selected", [])]
    require(selected and all(task in config["tasks"] for task in selected), "诊断缺少合法任务选择")
    checks, failures = [], []
    for task_id in selected:
        path = results_dir / f"{task_id}.json"
        if not path.is_file():
            result = {"task": task_id, "status": "missing", "summary": "缺少结构化任务结果"}
        else:
            result = load_json(path)
            require(isinstance(result, dict) and result.get("task") == task_id
                    and result.get("status") in {"passed", "failed", "canceled", "skipped"}, f"任务结果非法：{task_id}")
        task = config["tasks"][task_id]
        item = {"task": task_id, "status": result["status"], "owner": task["owner"],
                "responsibility": task["responsibility"], "summary": result.get("summary", "")}
        if result.get("reproduce"):
            item["reproduce"] = result["reproduce"]
        checks.append(item)
        if result["status"] != "passed":
            failures.append(item)
    return {"schemaVersion": 1, "status": "passed" if not failures else "needs_attention",
            "checks": checks, "failures": failures,
            "nextOwner": failures[0]["owner"] if failures else None}


def change_gate(statuses: dict, parameters: dict) -> dict:
    config = load_tasks()
    expected_tasks = {task_id: task["aoneParam"] for task_id, task in config["tasks"].items() if task["change"]}
    expected_parameters = {value for value in expected_tasks.values() if value}
    require(set(statuses) == set(expected_tasks) and set(parameters) == expected_parameters
            and all(isinstance(value, bool) for value in parameters.values()), "Change CI 状态或选择参数集合非法")
    failures = []
    for task_id, parameter in expected_tasks.items():
        status, selected = statuses[task_id], parameters[parameter]
        if selected and status != "SUCCESS":
            failures.append({"task": task_id, "selected": True, "status": status})
        if not selected and status not in {"NOT_RUN", "SKIPPED"}:
            failures.append({"task": task_id, "selected": False, "status": status})
    require(not failures, "Change CI 任务状态与影响选择不一致：" + json.dumps(failures, ensure_ascii=False))
    return {"schemaVersion": 1, "status": "passed", "tasks": statuses, "aoneParams": parameters}


def normalize_aone_status(value: object, expected_successes: int = 1) -> str:
    require(isinstance(value, str) and value.strip(), "Aone 任务状态为空")
    raw = value.strip()
    allowed = {"PENDING", "RUNNING", "COMPLETE", "SUCCESS", "FAILED", "CANCELED", "SKIPPED", "NOT_RUN"}
    if raw in allowed:
        return raw
    matrix = None
    try:
        decoded = json.loads(raw)
        if isinstance(decoded, list):
            matrix = decoded
    except json.JSONDecodeError:
        if raw.startswith("[") and raw.endswith("]"):
            matrix = [item.strip().strip("\"'") for item in raw[1:-1].split(",")]
    require(isinstance(matrix, list) and matrix, f"Aone 矩阵状态格式非法：{raw}")
    require(all(isinstance(item, str) and item in allowed for item in matrix), f"Aone 矩阵状态值非法：{raw}")
    successful_history = {"PENDING", "RUNNING", "COMPLETE", "SUCCESS"}
    if (all(item in successful_history for item in matrix)
            and matrix[-1] == "SUCCESS" and matrix.count("SUCCESS") == expected_successes):
        return "SUCCESS"
    if all(item in {"SKIPPED", "NOT_RUN"} for item in matrix):
        return "SKIPPED"
    return "MATRIX[" + ",".join(matrix) + "]"


def normalize_aone_bool(value: object) -> bool:
    if isinstance(value, bool):
        return value
    require(isinstance(value, str) and value.strip().lower() in {"true", "false"}, "Aone 选择参数必须是布尔值")
    return value.strip().lower() == "true"


def change_gate_from_environment(environment: dict[str, str]) -> dict:
    require(environment.get("CHANGE_SELECTION_STATUS") == "SUCCESS", "影响分析任务未成功或缺失")
    require(environment.get("CHANGE_SECURITY_STATUS") == "SUCCESS", "安全扫描未成功或缺失")
    config = load_tasks()
    tasks = {task_id: task for task_id, task in config["tasks"].items() if task["change"]}
    statuses = {
        task_id: normalize_aone_status(
            environment.get("CHANGE_STATUS_" + task_id.replace("-", "_").upper(), ""),
        )
        for task_id in tasks
    }
    java_8 = statuses["java-sdk-check"]
    java_11 = normalize_aone_status(environment.get("CHANGE_STATUS_JAVA_SDK_CHECK_11", ""))
    if java_8 == java_11 and java_8 in {"SUCCESS", "SKIPPED", "NOT_RUN"}:
        statuses["java-sdk-check"] = java_8
    else:
        statuses["java-sdk-check"] = f"JAVA[8={java_8},11={java_11}]"
    parameter_names = {task["aoneParam"] for task in tasks.values() if task["aoneParam"]}
    parameters = {
        parameter: normalize_aone_bool(environment.get("CHANGE_PARAM_" + parameter.upper(), ""))
        for parameter in parameter_names
    }
    return change_gate(statuses, parameters)


def artifact_slot(row: dict) -> str:
    unit, runtime = row.get("unit"), row.get("runtime")
    require(unit in {"node", "cli", "java", "go", "android", "ios"}, "制品单元非法")
    if unit == "java":
        require(runtime in {"8", "11"}, "Java 制品运行时非法")
        return f"java-runtime-{runtime}"
    require(runtime == "-", "非 Java 制品运行时非法")
    return unit


def collect_artifacts(root: Path, source_commit: str, run_id: str) -> list[dict]:
    require(root.is_dir() and not root.is_symlink(), "制品根目录不存在或为链接")
    artifacts = []
    for manifest in sorted(root.rglob("manifest.tsv")):
        require(manifest.is_file() and not manifest.is_symlink(), "制品清单必须是普通文件")
        with manifest.open(encoding="utf-8", newline="") as stream:
            rows = list(csv.DictReader(stream, delimiter="\t"))
        require(len(rows) == 1, f"制品清单必须只有一条主记录：{manifest}")
        row = rows[0]
        slot = artifact_slot(row)
        require(row.get("schema") == "1" and row.get("commit") == source_commit
                and row.get("run_id") == run_id and row.get("consumer") == "passed", f"制品来源不匹配：{slot}")
        filename = row.get("file", "")
        require(filename == Path(filename).name and filename, "制品文件名非法")
        package = manifest.parent / filename
        require(package.is_file() and not package.is_symlink(), f"缺少制品文件：{slot}")
        data = package.read_bytes()
        require(str(len(data)) == row.get("size") and digest(data) == row.get("sha256"), f"制品摘要不匹配：{slot}")
        artifacts.append({"slot": slot, "unit": row["unit"], "runtime": row["runtime"],
                          "package": row["package"], "version": row["version"], "file": filename,
                          "size": len(data), "sha256": row["sha256"],
                          "manifestSha256": digest(manifest.read_bytes())})
    slots = [item["slot"] for item in artifacts]
    require(len(slots) == len(set(slots)), "制品格重复")
    return sorted(artifacts, key=lambda item: item["slot"])


def collect_toolchain(lock_path: Path) -> dict:
    require(lock_path.is_file() and not lock_path.is_symlink(), "Toolchain lock 不存在或为链接")
    completed = subprocess.run(
        [sys.executable, str(TOOLCHAIN_SCRIPT), "--lock", str(lock_path), "evidence"],
        cwd=ROOT, text=True, capture_output=True, timeout=30, check=False,
    )
    require(completed.returncode == 0, "Toolchain lock 无效：" + (completed.stderr.strip() or "未知错误"))
    try:
        value = json.loads(completed.stdout)
    except json.JSONDecodeError as error:
        raise ContractError("Toolchain evidence 非法") from error
    require(isinstance(value, dict) and value.get("schemaVersion") == 1, "Toolchain evidence schema 非法")
    return value


def collect_release_authorization(path: Path) -> dict:
    require(path.is_file() and not path.is_symlink(), "Release 授权文件不存在或为链接")
    raw = path.read_bytes()
    try:
        relative = path.resolve().relative_to(ROOT).as_posix()
    except ValueError as error:
        raise ContractError("Release 授权文件超出仓库") from error
    completed = subprocess.run(
        [sys.executable, str(RELEASE_AUTHORIZATION_SCRIPT), "verify", "--file", relative],
        cwd=ROOT, text=True, capture_output=True, timeout=30, check=False,
    )
    require(completed.returncode == 0, "Release 授权核验失败：" + (completed.stderr.strip() or "未知错误"))
    try:
        verified = json.loads(completed.stdout)
    except json.JSONDecodeError as error:
        raise ContractError("Release 授权验证输出非法") from error
    require(verified.get("valid") is True and verified.get("sha256") == digest(raw), "Release 授权摘要非法")
    return {"sha256": verified["sha256"], "record": verified["authorization"]}


def build_inputs_digest(commit: str) -> str:
    require(is_hex(commit, COMMIT_LENGTH), "输入指纹提交非法")
    result = subprocess.run(["git", "ls-tree", "-r", "-z", "--full-tree", commit],
                            cwd=ROOT, capture_output=True)
    require(result.returncode == 0, "无法读取认证输入 tree")
    config = load_tasks()
    entries = []
    for entry in result.stdout.split(b"\0"):
        if entry:
            _, path = entry.split(b"\t", 1)
            if not documentation_path(path.decode("utf-8"), config):
                entries.append(entry)
    return digest(b"\0".join(entries))


def validate_certification(cert: object, *, source_commit: str | None = None, source_tree: str | None = None,
                           now: datetime | None = None, toolchain_lock: Path = TOOLCHAIN_LOCK) -> dict:
    require(isinstance(cert, dict) and cert.get("schemaVersion") in {2, 3}, "Certification schema 非法")
    require(isinstance(cert.get("repository"), str) and bool(cert["repository"]), "Certification 仓库来源非法")
    scope = cert.get("scope", "full")
    require(scope in {"full", "documentation"} and (cert["schemaVersion"] == 3 or scope == "full"), "Certification 范围非法")
    if cert["schemaVersion"] == 3:
        require(is_hex(cert.get("buildInputsSha256"), SHA256_LENGTH), "Certification 输入指纹非法")
    source = cert.get("source")
    pipeline = cert.get("pipeline")
    require(isinstance(source, dict) and is_hex(source.get("commit"), COMMIT_LENGTH)
            and is_hex(source.get("tree"), COMMIT_LENGTH) and source.get("branch") == "master", "Certification 来源非法")
    require(isinstance(pipeline, dict) and (pipeline.get('name') == 'ci-certify' or
            (pipeline.get('name') == 'request-github-promotion' and scope == 'full' and cert['schemaVersion'] == 3))
            and str(pipeline.get("runId", "")) and isinstance(pipeline.get("attempt"), int)
            and pipeline["attempt"] >= 1, "Certification 运行身份非法")
    if source_commit:
        require(source["commit"] == source_commit, "Certification commit 与晋级来源不一致")
    if source_tree:
        require(source["tree"] == source_tree, "Certification tree 与晋级来源不一致")
    config = load_tasks()
    required = [task_id for task_id, task in config["tasks"].items() if task["certification"]]
    tasks = cert.get("tasks")
    expected_passed = set(required)
    if scope == "documentation":
        baseline = cert.get("baseline")
        require(isinstance(baseline, dict) and isinstance(baseline.get("certificate"), dict), "文档认证缺少成功全量基线")
        anchor = baseline["certificate"]
        require(anchor.get("scope", "full") == "full", "文档认证不能作为全量基线")
        require(digest(canonical(anchor)) == baseline.get("sha256"), "基线证书摘要不一致")
        validate_certification(anchor, now=now, toolchain_lock=toolchain_lock)
        require(anchor["repository"] == cert.get("repository") and anchor["pipeline"]["runId"] == baseline.get("runId"), "基线运行来源不一致")
        require(anchor["source"]["commit"] != source["commit"], "文档认证必须引用祖先基线")
        ancestor = subprocess.run(["git", "merge-base", "--is-ancestor", anchor["source"]["commit"], source["commit"]], cwd=ROOT)
        require(ancestor.returncode == 0, "全量基线不是当前提交祖先")
        actual_tree = subprocess.run(["git", "rev-parse", source["commit"] + "^{tree}"], cwd=ROOT, text=True, capture_output=True)
        require(actual_tree.returncode == 0 and actual_tree.stdout.strip() == source["tree"], "文档认证来源 tree 不匹配")
        paths = git_paths(anchor["source"]["commit"], source["commit"])
        require(paths and all(documentation_path(path, config) for path in paths), "全量基线之后存在未认证的代码、配置或发布计划变更")
        fingerprint = build_inputs_digest(source["commit"])
        require(fingerprint == build_inputs_digest(anchor["source"]["commit"]) == cert.get("buildInputsSha256"), "SDK 认证输入发生变化")
        if anchor["schemaVersion"] == 3:
            require(anchor.get("buildInputsSha256") == fingerprint, "全量基线输入指纹不一致")
        require(cert.get("releaseAuthorization") is None and cert.get("artifacts") == [], "文档认证不能携带 SDK 制品或发布授权")
        require(parse_time(cert["expiresAt"]) <= parse_time(anchor["expiresAt"]), "文档认证不能延长全量基线有效期")
        expected_passed = {"docs-check", "docs-site-check", "changelog-check", "yy-sensitive-scan"}
    require(isinstance(tasks, list) and [item.get("task") for item in tasks] == required
            and all(item.get("status") == ("passed" if item["task"] in expected_passed else "skipped") for item in tasks), "Certification 必需任务不完整")
    expected_slots = sorted({slot for task in config["tasks"].values() if task["certification"] for slot in task["artifactSlots"]}) if scope == "full" else []
    artifacts = cert.get("artifacts")
    require(isinstance(artifacts, list) and [item.get("slot") for item in artifacts] == expected_slots, "Certification 制品格不完整")
    require(all(is_hex(item.get("sha256"), SHA256_LENGTH) and is_hex(item.get("manifestSha256"), SHA256_LENGTH)
                for item in artifacts), "Certification 制品摘要非法")
    require(cert.get("toolchain") == collect_toolchain(toolchain_lock), "Certification Toolchain 与来源 lock 不一致")
    authorization = cert.get("releaseAuthorization")
    require(authorization is None or (isinstance(authorization, dict)
            and is_hex(authorization.get("sha256"), SHA256_LENGTH)
            and isinstance(authorization.get("record"), dict)
            and authorization["record"].get("internalCommit") == source["commit"]
            and authorization["record"].get("internalTree") == source["tree"]), "Certification Release 授权非法")
    created, expires = parse_time(cert.get("createdAt", "")), parse_time(cert.get("expiresAt", ""))
    require(created < expires and cert.get("eligibleForPromotion") is True, "Certification 状态或有效期非法")
    if now is not None:
        require(now <= expires, "Certification 已过期")
    return cert


def require_manual_promotion(cert, parent_run_id):
    from promotion_project import INTERNAL_REPOSITORY

    require(cert.get('schemaVersion') == 3 and cert.get('scope') == 'full'
            and cert['repository'] == INTERNAL_REPOSITORY and cert['pipeline']['name'] == 'ci-certify'
            and re.fullmatch(r'[1-9][0-9]*', str(parent_run_id))
            and str(cert['pipeline']['runId']) == str(parent_run_id)
            and cert.get('manualPromotion') == cert['source']['commit'],
            '必须使用同一父运行签发、绑定该提交的手动晋级全量证书')


def create_certification(args: argparse.Namespace) -> dict:
    require(is_hex(args.source_commit, COMMIT_LENGTH) and is_hex(args.source_tree, COMMIT_LENGTH), "Certification 来源 SHA 非法")
    statuses = load_json(Path(args.statuses))
    require(isinstance(statuses, dict), "任务状态必须是对象")
    config = load_tasks()
    required = [task_id for task_id, task in config["tasks"].items() if task["certification"]]
    scope = getattr(args, "scope", "full")
    require(set(statuses) == set(required) and all(statuses[task] in {"passed", "skipped"} for task in required), "存在未通过或缺失的 Certification 任务")
    artifacts = collect_artifacts(Path(args.artifacts), args.source_commit, args.run_id) if scope == "full" else []
    created = parse_time(args.created_at) if args.created_at else utc_now()
    expires = parse_time(args.expires_at) if args.expires_at else created + timedelta(days=args.valid_days)
    toolchain_lock = Path(getattr(args, "toolchain_lock", TOOLCHAIN_LOCK))
    cert = {
        "schemaVersion": 3,
        "scope": scope,
        "buildInputsSha256": build_inputs_digest(args.source_commit),
        "repository": args.repository,
        "source": {"commit": args.source_commit, "tree": args.source_tree, "branch": "master"},
        "pipeline": {"name": getattr(args, 'issuer', 'ci-certify'), "runId": args.run_id, "attempt": args.attempt},
        "tasks": [{"task": task_id, "status": statuses[task_id], "owner": config["tasks"][task_id]["owner"]} for task_id in required],
        "toolchain": collect_toolchain(toolchain_lock),
        "artifacts": artifacts,
        "releaseAuthorization": (collect_release_authorization(Path(args.release_authorization))
                                 if getattr(args, "release_authorization", None) else None),
        "createdAt": timestamp(created),
        "expiresAt": timestamp(expires),
        "eligibleForPromotion": True,
    }
    if getattr(args, 'manual_promotion', False):
        cert['manualPromotion'] = args.source_commit
        require_manual_promotion(cert, args.run_id)
    if scope == "documentation":
        baseline = load_json(Path(args.baseline))
        require(digest(canonical(baseline)) == args.baseline_sha256, "全量基线未匹配受信摘要")
        cert["baseline"] = {"certificate": baseline, "sha256": args.baseline_sha256, "runId": args.baseline_run_id}
        cert["expiresAt"] = timestamp(min(expires, parse_time(baseline["expiresAt"])))
    return validate_certification(cert, toolchain_lock=toolchain_lock)


def validate_operation(value: object) -> dict:
    require(isinstance(value, dict) and value.get("schemaVersion") == 1, "Operation schema 非法")
    require(value.get("operation") in OPERATIONS and isinstance(value.get("operationId"), str)
            and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{7,127}", value["operationId"])
            and isinstance(value.get("taskId"), str) and 1 <= len(value["taskId"]) <= 128, "Operation 身份非法")
    source = value.get("source")
    require(isinstance(source, dict) and is_hex(source.get("commit"), COMMIT_LENGTH)
            and is_hex(source.get("tree"), COMMIT_LENGTH), "Operation 来源非法")
    target = value.get("target")
    require(isinstance(target, dict) and isinstance(target.get("repository"), str) and target["repository"]
            and isinstance(target.get("branch"), str) and target["branch"], "Operation 目标非法")
    require(isinstance(value.get("evidence"), dict), "Operation evidence 非法")
    require(value.get("status") in set(TRANSITIONS) | TERMINAL, "Operation 状态非法")
    approval = value.get("approval")
    require(isinstance(approval, dict) and approval.get("status") in
            {"not_requested", "awaiting_approval", "approved", "rejected", "expired", "consumed"}, "Operation 审批状态非法")
    parse_time(value.get("createdAt", "")); parse_time(value.get("updatedAt", "")); parse_time(approval.get("expiresAt", ""))
    return value


def create_operation(args: argparse.Namespace) -> dict:
    require(args.operation in OPERATIONS and is_hex(args.source_commit, COMMIT_LENGTH)
            and is_hex(args.source_tree, COMMIT_LENGTH), "新建 Operation 参数非法")
    created = parse_time(args.created_at) if args.created_at else utc_now()
    expires = parse_time(args.expires_at) if args.expires_at else created + timedelta(hours=24)
    value = {"schemaVersion": 1, "operationId": args.operation_id, "taskId": args.task_id,
             "operation": args.operation, "source": {"commit": args.source_commit, "tree": args.source_tree},
             "target": {"repository": args.target_repository, "branch": args.target_branch},
             "evidence": {}, "approval": {"status": "not_requested", "expiresAt": timestamp(expires)},
             "status": "planned", "createdAt": timestamp(created), "updatedAt": timestamp(created)}
    return validate_operation(value)


def transition_operation(value: dict, new_status: str, at: str | None) -> dict:
    value = json.loads(json.dumps(validate_operation(value)))
    old = value["status"]
    require(new_status in TRANSITIONS.get(old, set()), f"Operation 状态不能从 {old} 变为 {new_status}")
    updated = parse_time(at) if at else utc_now()
    require(updated >= parse_time(value["updatedAt"]), "Operation 更新时间倒退")
    value["status"] = new_status
    value["updatedAt"] = timestamp(updated)
    if new_status == "awaiting_approval":
        value["approval"]["status"] = "awaiting_approval"
    elif new_status == "approved":
        value["approval"]["status"] = "approved"
    elif new_status == "rejected":
        value["approval"]["status"] = "rejected"
    return validate_operation(value)


def approval_card(operation: dict, certification_path: str | None, plan_path: str | None) -> dict:
    operation = validate_operation(operation)
    require(operation["status"] == "awaiting_approval" and operation["approval"]["status"] == "awaiting_approval",
            "只有 awaiting_approval Operation 可以生成审批卡")
    require(utc_now() <= parse_time(operation["approval"]["expiresAt"]), "Operation 审批请求已过期")
    immutable = {"sourceCommit": operation["source"]["commit"], "sourceTree": operation["source"]["tree"],
                 "targetRepository": operation["target"]["repository"], "targetBranch": operation["target"]["branch"]}
    checks = []
    if certification_path:
        data = Path(certification_path).read_bytes()
        cert = validate_certification(json.loads(data), source_commit=operation["source"]["commit"],
                                      source_tree=operation["source"]["tree"], now=utc_now())
        immutable["certificationSha256"] = digest(data)
        immutable["certificationRunId"] = cert["pipeline"]["runId"]
        checks.extend({"name": item["task"], "status": item["status"]} for item in cert["tasks"])
    release = None
    if plan_path:
        data = Path(plan_path).read_bytes()
        plan = json.loads(data)
        require(plan.get("schemaVersion") == 2 and plan.get("status") == "planned"
                and re.fullmatch(r"[0-9]{8}\.[1-9][0-9]*", str(plan.get("batchId", "")))
                and plan.get("releaseTag") == f"release/{plan.get('batchId')}"
                and isinstance(plan.get("packages"), list) and plan["packages"]
                and all(package.get("unit") and re.fullmatch(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)",
                                                             str(package.get("version", "")))
                        for package in plan["packages"]), "Release Plan 非法")
        immutable["planSha256"] = digest(data)
        release = {"batchId": plan["batchId"], "releaseTag": plan.get("releaseTag"),
                   "packages": [{key: package.get(key) for key in ("unit", "name", "version", "requiredChannels")}
                                for package in plan["packages"]]}
    if operation["operation"] in {"promote-public", "publish-release"}:
        require(certification_path, "公开晋级或发布审批必须绑定 Certification")
        if operation["operation"] == "publish-release":
            require(cert.get("scope", "full") == "full", "文档认证不可用于正式发布")
    if operation["operation"] in {"approve-release-plan", "publish-release"}:
        require(plan_path, "版本计划或正式发布审批必须绑定 Release Plan")
    labels = {"merge-internal": "合并内网开发 MR", "approve-release-plan": "批准准确版本、渠道和 Release Notes",
              "promote-public": "将已认证快照晋级到 GitHub",
              "publish-release": "发布已审核版本到指定渠道", "import-external": "将固定公开 PR 导入内网"}
    card = {"schemaVersion": 1, "operationId": operation["operationId"], "operation": operation["operation"],
            "summary": labels[operation["operation"]], "immutable": immutable, "checks": checks,
            "actions": ["approve_once", "reject", "request_changes"],
            "expiresAt": operation["approval"]["expiresAt"]}
    if release is not None:
        card["release"] = release
    return card


def parser() -> argparse.ArgumentParser:
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(dest="command", required=True)
    choose = commands.add_parser("impact")
    choose.add_argument("--base"); choose.add_argument("--head")
    choose.add_argument("--paths", nargs="*"); choose.add_argument("--paths-file")
    choose.add_argument("--output", default="-")
    diagnose = commands.add_parser("doctor")
    diagnose.add_argument("--selection", required=True); diagnose.add_argument("--results", required=True)
    diagnose.add_argument("--output", default="-")
    gate = commands.add_parser("change-gate")
    gate.add_argument("--from-env", action="store_true")
    gate.add_argument("--statuses-json"); gate.add_argument("--params-json")
    gate.add_argument("--output", default="-")
    cert = commands.add_parser("cert-create")
    cert.add_argument("--source-commit", required=True); cert.add_argument("--source-tree", required=True)
    cert.add_argument("--repository", required=True); cert.add_argument("--run-id", required=True)
    cert.add_argument("--attempt", type=int, default=1); cert.add_argument("--statuses", required=True)
    cert.add_argument("--artifacts", required=True); cert.add_argument("--created-at"); cert.add_argument("--expires-at")
    cert.add_argument("--toolchain-lock", default=str(TOOLCHAIN_LOCK))
    cert.add_argument("--release-authorization")
    cert.add_argument('--issuer', choices=['ci-certify', 'request-github-promotion'], default='ci-certify')
    cert.add_argument('--manual-promotion', action='store_true')
    cert.add_argument("--scope", choices=["full", "documentation"], default="full")
    cert.add_argument("--baseline"); cert.add_argument("--baseline-sha256"); cert.add_argument("--baseline-run-id")
    cert.add_argument("--valid-days", type=int, default=30); cert.add_argument("--output", default="-")
    verify = commands.add_parser("cert-verify")
    verify.add_argument("--file", required=True); verify.add_argument("--source-commit"); verify.add_argument("--source-tree")
    verify.add_argument("--repository")
    proof = verify.add_mutually_exclusive_group()
    proof.add_argument('--require-promotion-request', action='store_true')
    proof.add_argument('--manual-promotion-parent-run-id')
    verify.add_argument("--toolchain-lock", default=str(TOOLCHAIN_LOCK))
    verify.add_argument("--now"); verify.add_argument("--output", default="-")
    new = commands.add_parser("operation-new")
    new.add_argument("--operation-id", required=True); new.add_argument("--task-id", required=True)
    new.add_argument("--operation", required=True, choices=sorted(OPERATIONS))
    new.add_argument("--source-commit", required=True); new.add_argument("--source-tree", required=True)
    new.add_argument("--target-repository", required=True); new.add_argument("--target-branch", required=True)
    new.add_argument("--created-at"); new.add_argument("--expires-at"); new.add_argument("--output", default="-")
    move = commands.add_parser("operation-transition")
    move.add_argument("--file", required=True); move.add_argument("--status", required=True); move.add_argument("--at")
    move.add_argument("--output", default="-")
    card = commands.add_parser("approval-card")
    card.add_argument("--operation", required=True); card.add_argument("--certification"); card.add_argument("--plan")
    card.add_argument("--output", default="-")
    return cli


def main() -> int:
    args = parser().parse_args()
    try:
        if args.command == "impact":
            if args.base or args.head:
                require(args.base and args.head and not args.paths and not args.paths_file, "impact Git 模式参数冲突")
                paths = git_paths(args.base, args.head)
            elif args.paths_file:
                require(not args.paths, "impact 路径参数冲突")
                paths = Path(args.paths_file).read_text(encoding="utf-8").splitlines()
            else:
                paths = args.paths or []
            write_json(impact(paths), args.output)
        elif args.command == "doctor":
            write_json(doctor(Path(args.results), load_json(Path(args.selection))), args.output)
        elif args.command == "change-gate":
            if args.from_env:
                require(not args.statuses_json and not args.params_json, "change-gate 环境模式参数冲突")
                result = change_gate_from_environment(dict(os.environ))
            else:
                require(args.statuses_json and args.params_json, "change-gate 缺少状态或选择参数")
                result = change_gate(json.loads(args.statuses_json),
                                     {key: normalize_aone_bool(value)
                                      for key, value in json.loads(args.params_json).items()})
            write_json(result, args.output)
        elif args.command == "cert-create":
            write_json(create_certification(args), args.output)
        elif args.command == "cert-verify":
            data = Path(args.file).read_bytes()
            cert = validate_certification(json.loads(data), source_commit=args.source_commit, source_tree=args.source_tree,
                                          now=parse_time(args.now) if args.now else utc_now(),
                                          toolchain_lock=Path(args.toolchain_lock))
            if args.repository is not None:
                require(cert["repository"] == args.repository, "Certification 与当前仓库不匹配")
            if args.require_promotion_request:
                require(cert['pipeline']['name'] == 'request-github-promotion' and cert.get('scope') == 'full',
                        '普通主干认证不授权晋级，必须有显式晋级申请的全量证书')
            if args.manual_promotion_parent_run_id is not None:
                require_manual_promotion(cert, args.manual_promotion_parent_run_id)
            write_json({"schemaVersion": 1, "valid": True, "sha256": digest(data), "certification": cert}, args.output)
        elif args.command == "operation-new":
            write_json(create_operation(args), args.output)
        elif args.command == "operation-transition":
            write_json(transition_operation(load_json(Path(args.file)), args.status, args.at), args.output)
        elif args.command == "approval-card":
            write_json(approval_card(load_json(Path(args.operation)), args.certification, args.plan), args.output)
        return 0
    except (ContractError, OSError, json.JSONDecodeError) as error:
        print(json.dumps({"schemaVersion": 1, "status": "failed", "code": "contract_invalid", "message": str(error)}, ensure_ascii=False), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
