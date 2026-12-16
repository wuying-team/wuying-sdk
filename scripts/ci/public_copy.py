#!/usr/bin/env python3
"""Check public package copy, including the actual packed README and metadata."""
import argparse
import io
import hashlib
import json
from pathlib import Path
import re
import tarfile


INTERNAL_INSTALL = re.compile(rb"\banpm\b|\btnpm\b|@ali/wuying-sdk|registry\.anpm\.alibaba-inc\.com", re.I)
COPY_SUFFIXES = (".md", ".mdx", ".txt", ".json", ".html")


def check_files(files):
    failures = [name for name, content in files.items()
                if name.lower().endswith(COPY_SUFFIXES) and INTERNAL_INSTALL.search(content)]
    if failures:
        raise ValueError("公开包文案含内部安装信息：" + ", ".join(sorted(failures)))


def check_archive(data):
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        files = {}
        for member in archive.getmembers():
            if not member.isfile():
                raise ValueError("公开包不允许非普通文件：" + member.name)
            if member.name in files:
                raise ValueError("公开包文件重复：" + member.name)
            files[member.name] = archive.extractfile(member).read()
        check_files(files)


def check_published_readme(readme, data):
    check_archive(data)
    if not isinstance(readme, str):
        raise ValueError("公开 registry 缺少 README 回读")
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        try:
            expected = archive.extractfile("package/README.md").read().decode("utf-8")
        except KeyError as error:
            raise ValueError("实际包缺少公开 README") from error
    if readme.replace("\r\n", "\n").strip() != expected.replace("\r\n", "\n").strip():
        raise ValueError("npm 展示 README 尚未与本次实际包一致")
    return hashlib.sha256(readme.encode()).hexdigest()


def check_source(root):
    package = root / "packages/js-sdk"
    metadata = json.loads((package / "package.json").read_text())
    files = {"package.json": (package / "package.json").read_bytes()}
    for name in {"README.md", "CHANGELOG.md", *metadata.get("files", [])}:
        path = package / name
        if path.is_file():
            files[name] = path.read_bytes()
        elif path.is_dir() and not name.startswith(("dist", "node_modules")):
            for child in path.rglob("*"):
                if child.is_file() and not child.is_symlink():
                    files[child.relative_to(package).as_posix()] = child.read_bytes()
    check_files(files)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path)
    args = parser.parse_args()
    try:
        check_archive(args.archive.read_bytes()) if args.archive else check_source(Path(__file__).resolve().parents[2])
    except ValueError as error:
        raise SystemExit(str(error)) from error
    print("Public package copy passed")
