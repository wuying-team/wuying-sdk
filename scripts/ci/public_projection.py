#!/usr/bin/env python3
"""Build and verify the deterministic public GitHub projection of an internal commit."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import subprocess
import tarfile
import tempfile

MANIFEST = "config/github-public-excludes.txt"
FORBIDDEN = "*?[]{}\\"


class ProjectionError(ValueError):
    pass


def run(repo: Path, *args: str, env: dict[str, str] | None = None, data: bytes | None = None) -> bytes:
    result = subprocess.run(["git", "-C", str(repo), *args], input=data, capture_output=True, env=env)
    if result.returncode:
        raise ProjectionError(result.stderr.decode("utf-8", "replace").strip() or "Git command failed")
    return result.stdout


def object_mode(repo: Path, ref: str, path: str) -> tuple[str, str] | None:
    rows = run(repo, "ls-tree", ref, "--", path).decode().splitlines()
    if not rows:
        return None
    if len(rows) != 1:
        raise ProjectionError("Projection path resolved to multiple objects: " + path)
    metadata, actual = rows[0].split("\t", 1)
    mode, kind, _ = metadata.split()
    if actual != path:
        raise ProjectionError("Projection path did not resolve exactly: " + path)
    return mode, kind


def manifest_bytes(repo: Path, policy_ref: str) -> bytes:
    entry = object_mode(repo, policy_ref, MANIFEST)
    if entry != ("100644", "blob"):
        raise ProjectionError("Projection manifest must be a regular tracked 100644 file")
    return run(repo, "show", f"{policy_ref}:{MANIFEST}")


def parse_manifest(raw: bytes) -> list[str]:
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as error:
        raise ProjectionError("Projection manifest must be UTF-8") from error
    paths: list[str] = []
    seen: set[str] = set()
    for number, original in enumerate(text.splitlines(), 1):
        line = original.strip()
        if not line or line.startswith("#"):
            continue
        if line != original or any(character in line for character in FORBIDDEN):
            raise ProjectionError(f"Invalid projection path on line {number}")
        pure = PurePosixPath(line.rstrip("/"))
        if line.startswith("/") or not pure.parts or any(part in ("", ".", "..") for part in pure.parts):
            raise ProjectionError(f"Unsafe projection path on line {number}")
        normalized = pure.as_posix() + ("/" if line.endswith("/") else "")
        if normalized != line or normalized == MANIFEST or normalized in seen:
            raise ProjectionError(f"Duplicate or reserved projection path on line {number}")
        seen.add(normalized)
        paths.append(normalized)
    if not paths:
        raise ProjectionError("Projection manifest must contain at least one path")
    return paths


def validate_source_paths(repo: Path, source_ref: str, paths: list[str]) -> int:
    count = 0
    for configured in paths:
        path = configured.rstrip("/")
        entry = object_mode(repo, source_ref, path)
        if entry is None:
            continue
        mode, kind = entry
        if mode == "120000":
            raise ProjectionError("Projection entries cannot be symbolic links: " + configured)
        if configured.endswith("/") and kind != "tree":
            raise ProjectionError("Directory projection entry is not a directory: " + configured)
        if not configured.endswith("/") and kind != "blob":
            raise ProjectionError("File projection entry is not a file: " + configured)
        if kind == "tree":
            names = run(repo, "ls-tree", "-r", "--name-only", source_ref, "--", path).splitlines()
            count += len(names)
        else:
            count += 1
    return count


def policy(repo: Path, source_ref: str, policy_ref: str) -> tuple[list[str], str, int]:
    paths = parse_manifest(manifest_bytes(repo, policy_ref))
    excluded_files = validate_source_paths(repo, source_ref, paths)
    normalized = ("\n".join(paths) + "\n").encode()
    return paths, hashlib.sha256(normalized).hexdigest(), excluded_files


def projected_tree(repo: Path, source_ref: str, paths: list[str]) -> str:
    with tempfile.TemporaryDirectory(prefix="wuying-public-index-") as temporary:
        index = Path(temporary) / "index"
        env = {**os.environ, "GIT_INDEX_FILE": str(index)}
        run(repo, "read-tree", f"{source_ref}^{{tree}}", env=env)
        names: set[bytes] = {MANIFEST.encode()}
        for configured in paths:
            names.update(run(repo, "ls-tree", "-r", "-z", "--name-only", source_ref, "--", configured.rstrip("/")).split(b"\0"))
        payload = b"\0".join(sorted(name for name in names if name)) + b"\0"
        run(repo, "update-index", "--force-remove", "-z", "--stdin", env=env, data=payload)
        return run(repo, "write-tree", env=env).decode().strip()


def safe_extract(data: bytes, output: Path) -> None:
    if output.exists() and any(output.iterdir()):
        raise ProjectionError("Projection output directory must be empty")
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(prefix="wuying-public-", suffix=".tar") as archive:
        archive.write(data)
        archive.flush()
        with tarfile.open(archive.name) as source:
            for member in source.getmembers():
                path = PurePosixPath(member.name)
                if member.name.startswith("/") or ".." in path.parts:
                    raise ProjectionError("Unsafe path in Git archive")
            source.extractall(output, filter="fully_trusted")


def verify_materialized_tree(output: Path) -> str:
    run(output, "init", "-q")
    try:
        run(output, "add", "--force", "--all")
        return run(output, "write-tree").decode().strip()
    finally:
        shutil.rmtree(output / ".git")


def project(repo: Path, source_ref: str, policy_ref: str, output: Path | None = None) -> dict[str, object]:
    repo = repo.resolve()
    source = run(repo, "rev-parse", f"{source_ref}^{{commit}}").decode().strip()
    internal_tree = run(repo, "rev-parse", f"{source}^{{tree}}").decode().strip()
    paths, policy_hash, excluded_files = policy(repo, source, policy_ref)
    public_tree = projected_tree(repo, source, paths)
    if output is not None:
        pathspecs = [".", *[":(exclude)" + path.rstrip("/") for path in paths], ":(exclude)" + MANIFEST]
        archive = run(repo, "archive", source, "--", *pathspecs)
        safe_extract(archive, output)
        if verify_materialized_tree(output) != public_tree:
            raise ProjectionError("Materialized public snapshot does not match the projected tree")
    return {
        "schemaVersion": 1,
        "internalCommit": source,
        "internalTree": internal_tree,
        "publicTree": public_tree,
        "projectionPolicySha256": policy_hash,
        "excludedPathCount": len(paths),
        "excludedFileCount": excluded_files,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", type=Path, default=Path.cwd())
    parser.add_argument("--source", required=True)
    parser.add_argument("--policy", required=True)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    try:
        print(json.dumps(project(args.repo, args.source, args.policy, args.output), sort_keys=True))
    except ProjectionError as error:
        raise SystemExit("projection error: " + str(error)) from error


if __name__ == "__main__":
    main()
