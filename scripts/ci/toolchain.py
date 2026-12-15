#!/usr/bin/env python3
"""Validate immutable CI toolchain metadata and prepare verified offline runtimes."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
import tarfile
from pathlib import Path, PurePosixPath
from urllib.parse import urlparse


ROOT = Path(__file__).resolve().parents[2]
DEFAULT_LOCK = ROOT / ".ci/toolchains/toolchain-lock.json"
DEFAULT_POLICIES = ROOT / ".ci/toolchains/policies.json"
DOCS_JOB = ROOT / ".aoneci/include/jobs/docs-site-check.yaml"
SHA256 = re.compile(r"^[0-9a-f]{64}$")
DIGEST = re.compile(r"^sha256:[0-9a-f]{64}$")
VERSION = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+$")


class ToolchainError(ValueError):
    pass


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ToolchainError(message)


def load(path: Path) -> dict:
    require(path.is_file() and not path.is_symlink(), f"缺少普通 JSON 文件：{path}")
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        raise ToolchainError(f"JSON 非法：{path}") from error
    require(isinstance(value, dict), f"JSON 根必须是对象：{path}")
    return value


def canonical(value: object) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode()


def sha256(path: Path) -> str:
    value = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def validate_policies(value: dict) -> dict:
    require(value.get("schemaVersion") == 1, "Toolchain policy schema 非法")
    sources = value.get("allowedSources")
    require(isinstance(sources, dict) and sources, "Toolchain 来源白名单为空")
    for host, patterns in sources.items():
        require(isinstance(host, str) and host == host.lower() and host, "Toolchain 来源域名非法")
        require(isinstance(patterns, list) and patterns, f"Toolchain 来源路径白名单为空：{host}")
        for pattern in patterns:
            require(isinstance(pattern, str), f"Toolchain 来源路径规则非法：{host}")
            try:
                re.compile(pattern)
            except re.error as error:
                raise ToolchainError(f"Toolchain 来源路径规则非法：{host}") from error
    require(value.get("digestAlgorithm") == "sha256", "Toolchain 仅允许 SHA-256")
    require(isinstance(value.get("maximumArtifactBytes"), int)
            and 1 <= value["maximumArtifactBytes"] <= 10 * 1024**3, "Toolchain 文件大小上限非法")
    require(isinstance(value.get("internalObjectPrefix"), str)
            and value["internalObjectPrefix"].endswith("/"), "Toolchain 内网对象前缀非法")
    require(value.get("registryPrefix") == "hub.docker.alibaba-inc.com/", "Toolchain Registry 前缀非法")
    tags = value.get("forbiddenImageTags")
    require(isinstance(tags, list) and all(isinstance(tag, str) and tag for tag in tags), "Toolchain 禁止 tag 非法")
    return value


def validate_source(url: object, policies: dict) -> None:
    require(isinstance(url, str), "Toolchain 外部来源必须是字符串")
    parsed = urlparse(url)
    require(parsed.scheme == "https" and not parsed.username and not parsed.password
            and parsed.port is None and not parsed.query and not parsed.fragment, "Toolchain 外部来源必须是固定 HTTPS URL")
    patterns = policies["allowedSources"].get(parsed.hostname or "")
    require(patterns and any(re.fullmatch(pattern, parsed.path) for pattern in patterns), "Toolchain 外部来源不在白名单")


def validate_image(name: str, value: object, policies: dict) -> None:
    require(isinstance(value, dict), f"Toolchain 镜像非法：{name}")
    require(set(value) == {"repository", "tag", "digest"}, f"Toolchain 镜像字段非法：{name}")
    repository, tag, image_digest = value["repository"], value["tag"], value["digest"]
    require(isinstance(repository, str) and repository.startswith(policies["registryPrefix"])
            and "<" not in repository and " " not in repository, f"Toolchain 镜像仓库非法：{name}")
    require(isinstance(tag, str) and tag and tag not in policies["forbiddenImageTags"]
            and "<" not in tag and " " not in tag, f"Toolchain 镜像 tag 非法：{name}")
    require(isinstance(image_digest, str) and DIGEST.fullmatch(image_digest), f"Toolchain 镜像 digest 非法：{name}")


def validate_lock(value: dict, policies: dict, *, require_active: bool = False) -> dict:
    require(value.get("schemaVersion") == 1, "Toolchain lock schema 非法")
    state = value.get("state")
    require(state in {"bootstrap", "active"}, "Toolchain lock state 非法")
    storage_mode = value.get("artifactStorageMode")
    require(storage_mode in {"external-only", "registry-only", "internal-object"},
            "Toolchain 对象存储模式非法")
    if require_active:
        require(state == "active", "Toolchain 尚未激活：必须先验收并固定镜像 digest")
    artifacts = value.get("externalArtifacts")
    require(isinstance(artifacts, dict) and set(artifacts) == {"mintlifyFramework"}, "Toolchain 外部对象集合非法")
    artifact = artifacts["mintlifyFramework"]
    require(isinstance(artifact, dict)
            and set(artifact) == {"source", "internalObject", "size", "sha256"}, "Mintlify framework 契约非法")
    validate_source(artifact["source"], policies)
    require(isinstance(artifact["size"], int) and 0 < artifact["size"] <= policies["maximumArtifactBytes"],
            "Mintlify framework 大小非法")
    require(isinstance(artifact["sha256"], str) and SHA256.fullmatch(artifact["sha256"]),
            "Mintlify framework SHA-256 非法")
    internal = artifact["internalObject"]
    if storage_mode == "internal-object":
        require(isinstance(internal, str) and internal.startswith(policies["internalObjectPrefix"])
                and artifact["sha256"] in internal and not PurePosixPath(internal).is_absolute()
                and ".." not in PurePosixPath(internal).parts, "Mintlify framework 内网对象非法")
    else:
        require(internal is None, "非 internal-object 模式不能声明内网对象")

    images = value.get("images")
    require(isinstance(images, dict), "Toolchain images 非法")
    for name, image in images.items():
        validate_image(name, image, policies)
    profiles = value.get("profiles")
    require(isinstance(profiles, dict) and set(profiles) == {"docs"}, "Toolchain profile 集合非法")
    docs = profiles["docs"]
    require(isinstance(docs, dict) and set(docs) == {"image", "tools", "externalRuntimeDownloads"},
            "docs Toolchain profile 非法")
    tools = docs["tools"]
    require(isinstance(tools, dict) and set(tools) == {"node", "mint", "mintlifyFramework"}
            and all(isinstance(item, str) and VERSION.fullmatch(item) for item in tools.values()), "docs 工具版本非法")
    expected_version = re.fullmatch(r"https://releases\.mintlify\.com/mint-([0-9.]+)\.tar\.gz", artifact["source"])
    require(expected_version and expected_version.group(1) == tools["mintlifyFramework"], "Mintlify framework 版本与 URL 不一致")
    if state == "active":
        require(storage_mode in {"registry-only", "internal-object"},
                "active 状态的对象存储模式非法")
        require(set(images) >= {"base", "docs"} and docs["image"] == "docs", "active docs profile 必须引用 docs 镜像")
        require(docs["externalRuntimeDownloads"] == [], "active docs profile 禁止运行时外网下载")
    else:
        require(storage_mode == "external-only", "bootstrap 状态必须声明 external-only")
        require(images == {} and docs["image"] is None
                and docs["externalRuntimeDownloads"] == ["mintlifyFramework"], "bootstrap profile 必须如实声明外网依赖")
    return value


def validate_ci_binding(lock: dict, job_path: Path = DOCS_JOB) -> None:
    # 公开投影不含内网 Aone 配置，默认 CI 绑定只在内网完整仓库校验。
    if job_path == DOCS_JOB and not job_path.exists() and not (ROOT / ".aoneci").is_dir():
        return
    require(job_path.is_file() and not job_path.is_symlink(), "docs-site-check 定义不存在或为链接")
    match = re.search(r"(?m)^image: ([^\s]+)$", job_path.read_text(encoding="utf-8"))
    require(match is not None, "docs-site-check 缺少唯一静态 image")
    actual = match.group(1)
    if lock["state"] == "bootstrap":
        require(actual == "alios-8u", "bootstrap docs-site-check 镜像与现状不一致")
        return
    docs = lock["images"]["docs"]
    expected = f"{docs['repository']}@{docs['digest']}"
    require(actual == expected, "active docs-site-check 未使用 lock 中的镜像 digest")


def verify_artifact(lock: dict, name: str, path: Path) -> dict:
    require(name in lock["externalArtifacts"], f"未知 Toolchain 对象：{name}")
    require(path.is_file() and not path.is_symlink(), f"Toolchain 对象不是普通文件：{path}")
    expected = lock["externalArtifacts"][name]
    size, actual = path.stat().st_size, sha256(path)
    require(size == expected["size"], f"Toolchain 对象大小不匹配：期望 {expected['size']}，实际 {size}")
    require(actual == expected["sha256"], f"Toolchain 对象 SHA-256 不匹配：{actual}")
    return {"schemaVersion": 1, "name": name, "file": path.name, "size": size, "sha256": actual, "verified": True}


def safe_extract(archive: Path, destination: Path) -> None:
    destination.mkdir(parents=True, exist_ok=False)
    with tarfile.open(archive, "r:gz") as bundle:
        members = bundle.getmembers()
        require(members, "Toolchain archive 为空")
        for member in members:
            parts = PurePosixPath(member.name).parts
            require(member.name and not PurePosixPath(member.name).is_absolute()
                    and ".." not in parts and not member.issym() and not member.islnk()
                    and (member.isdir() or member.isfile()), f"Toolchain archive 含不安全条目：{member.name}")
        bundle.extractall(destination, filter="data")


def prepare_mintlify(lock: dict, archive: Path, destination: Path) -> dict:
    evidence = verify_artifact(lock, "mintlifyFramework", archive)
    require(not destination.exists(), f"Toolchain 目标已存在：{destination}")
    temporary = destination.with_name(destination.name + ".partial")
    require(not temporary.exists(), f"Toolchain 临时目标已存在：{temporary}")
    staged = temporary.with_name(temporary.name + ".mint")
    require(not staged.exists(), f"Toolchain 暂存目标已存在：{staged}")
    try:
        safe_extract(archive, temporary)
        version = lock["profiles"]["docs"]["tools"]["mintlifyFramework"]
        entries = list(temporary.iterdir())
        require(len(entries) == 1 and entries[0].name == "mint"
                and entries[0].is_dir() and not entries[0].is_symlink(),
                "Toolchain archive 顶层必须只有 mint 目录")
        source = entries[0]
        package = load(source / "apps/client/package.json")
        require(package.get("name") == "@mintlify/client", "Toolchain archive client package 名称非法")
        require(package.get("version") == version,
                f"Toolchain archive client 版本不匹配：期望 {version}，实际 {package.get('version')}")
        version_file = source / "mint-version.txt"
        require(not version_file.exists(), "Toolchain archive 含非官方 mint-version.txt")
        version_file.write_text(version + "\n", encoding="utf-8")
        source.rename(staged)
        shutil.rmtree(temporary)
        staged.rename(destination)
    except Exception:
        shutil.rmtree(temporary, ignore_errors=True)
        shutil.rmtree(staged, ignore_errors=True)
        raise
    return {**evidence, "version": version, "destination": str(destination)}


def evidence(lock_path: Path, lock: dict) -> dict:
    docs = lock["profiles"]["docs"]
    image = lock["images"].get(docs["image"]) if docs["image"] else None
    return {
        "schemaVersion": 1,
        "state": lock["state"],
        "artifactStorageMode": lock["artifactStorageMode"],
        "lockSha256": sha256(lock_path),
        "jobs": {
            "docs-site-check": {
                "image": image["repository"] if image else "alios-8u",
                "imageDigest": image["digest"] if image else None,
                "tools": docs["tools"],
                "externalRuntimeDownloads": docs["externalRuntimeDownloads"],
            }
        },
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--lock", type=Path, default=DEFAULT_LOCK)
    parser.add_argument("--policies", type=Path, default=DEFAULT_POLICIES)
    commands = parser.add_subparsers(dest="command", required=True)
    check = commands.add_parser("check"); check.add_argument("--require-active", action="store_true")
    verify = commands.add_parser("verify-artifact"); verify.add_argument("--name", required=True); verify.add_argument("--file", type=Path, required=True)
    prepare = commands.add_parser("prepare-mintlify"); prepare.add_argument("--archive", type=Path, required=True); prepare.add_argument("--destination", type=Path, required=True)
    commands.add_parser("evidence")
    args = parser.parse_args(argv)
    try:
        policies = validate_policies(load(args.policies))
        lock = validate_lock(load(args.lock), policies, require_active=getattr(args, "require_active", False))
        validate_ci_binding(lock)
        result = {"schemaVersion": 1, "valid": True, "state": lock["state"], "lockSha256": sha256(args.lock)}
        if args.command == "verify-artifact":
            result = verify_artifact(lock, args.name, args.file)
        elif args.command == "prepare-mintlify":
            result = prepare_mintlify(lock, args.archive, args.destination)
        elif args.command == "evidence":
            result = evidence(args.lock, lock)
        print(json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True))
        return 0
    except (ToolchainError, OSError, tarfile.TarError) as error:
        print(json.dumps({"schemaVersion": 1, "status": "failed", "code": "toolchain_invalid", "message": str(error)}, ensure_ascii=False), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
