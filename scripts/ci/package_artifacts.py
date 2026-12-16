#!/usr/bin/env python3
"""四语言包收集、独立消费验证和跨 Job 来源契约；不实现 SDK 构建。"""
import argparse
import csv
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import platform
import re
import shutil
import subprocess
import tarfile
import tempfile
import time
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[2]
PACKAGES = {"node": "js-sdk", "cli": "cli", "java": "java-sdk", "go": "go-sdk", "android": "android-sdk", "ios": "ios-sdk"}
COLUMNS = ["schema", "unit", "runtime", "package", "version", "commit", "internal_commit",
           "platform", "run_id", "os", "arch", "consumer", "file", "size", "sha256"]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def token(value):
    require(bool(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", value)), "标识含非法字符")
    return value


def sha(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def run(args, cwd, env=None):
    result = subprocess.run([str(x) for x in args], cwd=str(cwd), env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=900)
    if result.returncode != 0:
        output = (result.stderr or result.stdout).decode("utf-8", "replace").strip()
        require(False, "命令失败：" + str(args[0]) + "\n" + "\n".join(output.splitlines()[-20:]))
    return result.stdout.decode("utf-8")


def node_headers_root(env):
    """定位当前 Node 工具链自带的头文件，不依赖 npm 是否转发配置变量。"""
    candidates = []
    configured = env.get("npm_config_nodedir")
    if configured:
        candidates.append(Path(configured))
    executable = shutil.which("node", path=env.get("PATH"))
    if executable:
        node = Path(executable)
        candidates.extend((node.parent.parent, node.resolve().parent.parent))
    for candidate in candidates:
        if (candidate / "include/node/common.gypi").is_file():
            return candidate
    require(False, "CLI 消费者缺少本机 Node 头文件")


def git(*args):
    return run(["git", *args], ROOT).strip()


def internal_commit():
    """普通合并消息可能不带 trailer；仅从同树的单快照第二父提交恢复来源。"""
    pattern = r"(?m)^Internal-Commit: ([0-9a-f]{40})$"
    markers = re.findall(pattern, git("log", "-1", "--format=%B"))
    require(len(markers) <= 1, "Internal-Commit 标记不唯一")
    if markers:
        return markers[0]
    parents = git("show", "-s", "--format=%P", "HEAD").split()
    if len(parents) == 2:
        snapshot_markers = re.findall(pattern, git("log", "-1", "--format=%B", parents[1]))
        require(len(snapshot_markers) <= 1, "快照 Internal-Commit 标记不唯一")
        if snapshot_markers:
            require(git("show", "-s", "--format=%P", parents[1]) == parents[0]
                    and git("rev-parse", parents[1] + "^{tree}") == git("rev-parse", "HEAD^{tree}"),
                    "公开合并提交与来源快照不一致")
            return snapshot_markers[0]
    return "-"


def slot(unit, runtime):
    require(unit in PACKAGES, "未知语言单元")
    require(runtime in ("8", "11") if unit == "java" else runtime == "-", "非法运行时格")
    return "java-runtime-" + runtime if unit == "java" else unit


def paths(unit, runtime):
    name = slot(unit, runtime)
    base = ROOT / "_output/ci-artifacts"
    require(base.resolve() == base and (base / name).resolve() == base / name
            and (base / ".receipts").resolve() == base / ".receipts", "产物目录不能是符号链接")
    return base / name, base / ".receipts" / (name + ".json")


def fresh(path, start):
    require(path.is_file() and not path.is_symlink() and path.stat().st_size > 0,
            "缺少或为空的构建文件：" + path.name)
    require(path.stat().st_mtime >= start - 2, "拒绝陈旧构建输出：" + path.name)


def checksums(directory, files):
    (directory / "SHA256SUMS").write_text("".join(sha(directory / f) + "  " + f + "\n"
                                                for f in sorted(files)), encoding="utf-8")


def safe_tar(archive, destination):
    with tarfile.open(archive, "r:gz") as source:
        for member in source.getmembers():
            parts = PurePosixPath(member.name).parts
            require(parts and not member.name.startswith("/") and ".." not in parts
                    and (member.isdir() or member.isfile()), "归档存在越界、链接或特殊文件")
            require(not any(p in (".git", ".env", ".ci-results", "_output") for p in parts),
                    "归档混入非交付文件")
            if member.isdir():
                (destination / member.name).mkdir(parents=True, exist_ok=True)
            else:
                target = destination / member.name
                target.parent.mkdir(parents=True, exist_ok=True)
                with source.extractfile(member) as stream, target.open("wb") as output:
                    shutil.copyfileobj(stream, output)


def verify_directory(directory, unit, runtime, ci_platform, run_id, commit):
    require(directory.is_dir() and not directory.is_symlink(), "产物目录不存在或为链接")
    with (directory / "manifest.tsv").open(encoding="utf-8", newline="") as stream:
        reader = csv.DictReader(stream, delimiter="\t")
        require(reader.fieldnames == COLUMNS, "清单列不符合契约")
        rows = list(reader)
    require(len(rows) == 1, "单格交付必须恰有一份主包")
    row = rows[0]
    for key, value in {"schema": "1", "unit": unit, "runtime": runtime, "platform": ci_platform,
                       "run_id": run_id, "commit": commit, "consumer": "passed"}.items():
        require(row[key] == value, "产物来源或消费状态不匹配：" + key)
    name = token(row["file"])
    suffix = ".tgz" if unit in ("node", "cli") else ".tar.gz"
    require(name.endswith(suffix), "主包格式不匹配")
    require(bool(re.fullmatch(r"[0-9a-f]{64}", row["sha256"])), "非法校验值")
    allowed = {name, "manifest.tsv", "SHA256SUMS"}
    require({p.name for p in directory.iterdir()} == allowed, "混入未知、陈旧或重复产物")
    for path in directory.iterdir():
        require(path.is_file() and not path.is_symlink() and path.stat().st_size > 0, "非法产物条目")
    require(str((directory / name).stat().st_size) == row["size"] and sha(directory / name) == row["sha256"],
            "主包大小或 SHA-256 不匹配")
    expected = "".join(sha(directory / f) + "  " + f + "\n" for f in sorted({name, "manifest.tsv"}))
    require((directory / "SHA256SUMS").read_text() == expected, "SHA256SUMS 不匹配")
    return row


def npm_package(unit, package, output, start, commit, compiler=None):
    metadata = json.loads((package / "package.json").read_text())
    if unit == "node":
        for entry in ("dist/index.js", "dist/index.mjs", "dist/index.d.ts", "dist-browser/index.mjs"):
            fresh(package / entry, start)
    else:
        fresh(package / "src/sdk-build.json", start)
        identity = json.loads((package / "src/sdk-build.json").read_text())
        require(identity["revision"] == commit and not identity["includesUncommittedSource"], "CLI 构建身份不匹配")
        bundled = package / "node_modules/@wuying-team/wuying-sdk"
        require(not bundled.is_symlink(), "CLI 内嵌 SDK 不允许为源码链接")
        for field, entry in (("esmSha256", "dist/index.mjs"), ("browserEsmSha256", "dist-browser/index.mjs")):
            require(sha(bundled / entry) == identity[field], "CLI 内嵌 SDK 校验失败")
    # 忽略生命周期，防止 pack:release/prepack 隐式再次构建。
    result = json.loads(run(["npm", "pack", "--json", "--ignore-scripts", "--pack-destination", output], package))
    require(len(result) == 1, "npm pack 返回多份产物")
    archive = output / token(result[0]["filename"])
    if unit == "node":
        import public_copy
        public_copy.check_archive(archive.read_bytes())
    npm_consumer(unit, archive, metadata, compiler or package / "node_modules/typescript/bin/tsc")
    return archive, metadata["name"], metadata["version"]


def npm_consumer(unit, archive, metadata, compiler):
    """仅在无写凭据任务中消费已校验的实际包，不重新构建。"""
    with tempfile.TemporaryDirectory(prefix="wuying-consumer-") as temporary:
        consumer = Path(temporary)
        extracted = consumer / "inspect"
        safe_tar(archive, extracted)
        packed = json.loads((extracted / "package/package.json").read_text())
        require(packed["name"] == metadata["name"] and packed["version"] == metadata["version"], "npm 元数据不匹配")
        if unit == "cli":
            require((extracted / "package/node_modules/@wuying-team/wuying-sdk/dist/index.mjs").is_file(), "CLI 漏打包 SDK")
        shutil.rmtree(extracted)
        (consumer / "package.json").write_text('{"private":true,"name":"wuying-package-consumer","version":"1.0.0"}')
        env = dict(os.environ)
        env.pop("NODE_PATH", None)
        env.pop("NODE_OPTIONS", None)
        install = ["npm", "install", "--no-audit", "--no-fund", "--package-lock=false"]
        if unit == "cli":
            node_prefix = node_headers_root(env)
            install.extend(["--build-from-source", "--nodedir=" + str(node_prefix)])
        run([*install, archive], consumer, env)
        installed = consumer / "node_modules" / metadata["name"]
        require(installed.is_dir() and not installed.is_symlink(), "消费者错误地引用原仓库")
        if unit == "cli":
            run(["node", "node_modules/@wuying-team/wuying-cli/bin/wuying.mjs", "--help"], consumer, env)
        else:
            test = "const assert = require('node:assert/strict'); const sdk = require(" + json.dumps(metadata['name']) + "); assert.equal(typeof sdk.Client.create, 'function');"
            run(["node", "-e", test], consumer, env)
            test = "import assert from 'node:assert/strict'; import {Client} from " + json.dumps(metadata['name']) + "; assert.equal(typeof Client.create, 'function');"
            run(["node", "--input-type=module", "-e", test], consumer, env)
            compiler = Path(compiler)
            require(compiler.is_file(), "缺少现有 TypeScript 编译器")
            for extension in ("mts", "cts"):
                source = consumer / ("consumer." + extension)
                source.write_text("import { Client, type ClientOptions } from " + json.dumps(metadata['name']) + ";\nconst create: typeof Client.create = Client.create;\nlet options: ClientOptions = {};\nvoid create; void options;\n")
                run(["node", compiler, "--noEmit", "--strict", "--skipLibCheck", "--target", "ES2022",
                     "--module", "NodeNext", "--moduleResolution", "NodeNext", source], consumer, env)


def java_package(package, output, start, runtime):
    namespace = {"m": "http://maven.apache.org/POM/4.0.0"}
    pom = ET.parse(package / "pom.xml").getroot()
    group, artifact, version = [pom.findtext("m:" + key, namespaces=namespace)
                                for key in ("groupId", "artifactId", "version")]
    stem = artifact + "-" + version
    jdk11 = Path(os.environ.get("WY_JDK11_HOME", "/not-configured"))
    jdk = Path(os.environ.get("WY_JDK" + runtime + "_HOME", "/not-configured"))
    require(jdk11.is_dir() and jdk.is_dir(), "缺少 Java 消费验证工具链")
    for home, pattern in ((jdk11, r'javac 11\.'), (jdk, r'javac 1\.8\.' if runtime == "8" else r'javac 11\.')):
        result = subprocess.run([str(home / "bin/javac"), "-version"], capture_output=True, text=True)
        require(result.returncode == 0 and re.search(pattern, result.stdout + result.stderr), "Java 工具链不匹配")
    with tempfile.TemporaryDirectory(prefix="wuying-java-consumer-") as temporary:
        consumer = Path(temporary)
        delivery = consumer / "delivery"
        delivery.mkdir()
        files = [stem + ending for ending in (".jar", "-sources.jar", "-javadoc.jar")]
        for name in files:
            fresh(package / "target" / name, start)
            shutil.copyfile(package / "target" / name, delivery / name)
        shutil.copyfile(package / "pom.xml", delivery / "pom.xml")
        checksums(delivery, files + ["pom.xml"])
        env = dict(os.environ, JAVA_HOME=str(jdk11), PATH=str(jdk11 / "bin") + os.pathsep + os.environ["PATH"])
        maven = ["bash", package / "mvnw", "-B", "--strict-checksums", "--settings", package / ".mvn/settings.xml",
                 "-Dmaven.repo.local=" + str(consumer / "m2")]
        for classifier in ("", "sources", "javadoc"):
            name = stem + ("-" + classifier if classifier else "") + ".jar"
            args = [*maven, "org.apache.maven.plugins:maven-install-plugin:3.1.3:install-file",
                    "-Dfile=" + str(delivery / name), "-DpomFile=" + str(delivery / "pom.xml")]
            if classifier:
                args.append("-Dclassifier=" + classifier)
            run(args, consumer, env)
        (consumer / "pom.xml").write_text('<project><modelVersion>4.0.0</modelVersion><groupId>fixture</groupId><artifactId>consumer</artifactId><version>1</version><dependencies><dependency><groupId>' + group + '</groupId><artifactId>' + artifact + '</artifactId><version>' + version + '</version></dependency></dependencies></project>')
        run([*maven, "org.apache.maven.plugins:maven-dependency-plugin:3.8.1:build-classpath", "-Dmdep.outputFile=classpath.txt"], consumer, env)
        cp = (consumer / "classpath.txt").read_text().strip()
        (consumer / "Consumer.java").write_text('import com.aliyun.wuying.sdk.WuyingClient; public class Consumer { public static void main(String[] args) { System.out.println(WuyingClient.class.getName()); } }')
        # 用目标运行时自己的 javac 与 java 消费成品：runtime 8 由真实 JDK 8 编译，
        # 不依赖 ajdk-11 的 --release 8（该 JDK 未随带 Java 8 的 ct.sym）。
        target = dict(env, JAVA_HOME=str(jdk), PATH=str(jdk / "bin") + os.pathsep + env["PATH"])
        run([jdk / "bin/javac", "-cp", cp, "Consumer.java"], consumer, target)
        run([jdk / "bin/java", "-cp", "." + os.pathsep + cp, "Consumer"], consumer, target)
        with (delivery / "manifest.tsv").open("w", encoding="utf-8", newline="") as stream:
            writer = csv.writer(stream, delimiter="\t", lineterminator="\n")
            writer.writerow(["package", "version", "commit", "runtime", "consumer", "file", "size", "sha256"])
            for name in files + ["pom.xml"]:
                writer.writerow([group + ":" + artifact, version, git("rev-parse", "HEAD"), runtime,
                                 "passed", name, (delivery / name).stat().st_size, sha(delivery / name)])
        checksums(delivery, files + ["pom.xml", "manifest.tsv"])
        archive = output / (stem + "-runtime-" + runtime + ".tar.gz")
        with tarfile.open(archive, "w:gz") as target:
            for name in files + ["pom.xml", "manifest.tsv", "SHA256SUMS"]:
                target.add(delivery / name, arcname=name, recursive=False)
    return archive, group + ":" + artifact, version


def go_package(package, output, commit):
    require(not git("status", "--porcelain", "--untracked-files=no", "--", "packages/go-sdk"), "Go 模块存在未提交改动")
    version_path = package / 'VERSION'
    version = version_path.read_text().strip() if version_path.is_file() else commit
    require(version == commit or re.fullmatch(r'(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)', version), 'Go 下载版本非法')
    archive = output / ("wuying-sdk-go-" + version + ".tar.gz")
    data = subprocess.run(["git", "archive", "--format=tar", commit + ":packages/go-sdk"], cwd=str(ROOT),
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True).stdout
    with tempfile.TemporaryDirectory(prefix="wuying-go-consumer-") as temporary:
        consumer = Path(temporary)
        module_dir = consumer / "module"
        module_dir.mkdir()
        with tarfile.open(fileobj=io.BytesIO(data)) as source, tarfile.open(archive, "w:gz") as target:
            for member in source.getmembers():
                parts = PurePosixPath(member.name).parts
                require(not member.issym() and not member.islnk(), "Go 源码不允许符号链接")
                require(not any(p in ("node_modules", ".git", "target", "dist", "_output", ".ci-results")
                                or p.startswith(".env") or p.endswith((".db", ".zip", ".tgz")) for p in parts), "Git 模块混入非交付内容")
                target.addfile(member, source.extractfile(member) if member.isfile() else None)
            delivery = json.dumps({'schemaVersion': 1, 'version': version, 'commit': commit, 'delivery': 'go-module-source'}, sort_keys=True).encode()
            entry = tarfile.TarInfo('SOURCE-DELIVERY.json')
            entry.size = len(delivery)
            target.addfile(entry, io.BytesIO(delivery))
        safe_tar(archive, module_dir)
        content = (module_dir / "go.mod").read_text()
        module = re.search(r"(?m)^module\s+(\S+)\s*$", content).group(1)
        require((module_dir / "go.sum").is_file(), "Go 包缺少 go.sum")
        (consumer / "go.mod").write_text("module fixture.invalid/consumer\n\ngo 1.22\n\nrequire " + module + " v0.0.0\nreplace " + module + " => ./module\n")
        (consumer / "main.go").write_text('package main\nimport wuying "' + module + '"\nfunc main() { var c *wuying.Client; _ = c }\n')
        env = dict(os.environ, GOWORK="off", WUYING_DEMO_NODE="")
        run(["go", "mod", "tidy"], consumer, env)
        run(["go", "build", "-o", consumer / "consumer", "."], consumer, env)
    return archive, module, version


def mobile_source_package(unit, output, commit):
    version_file = ROOT / 'packages/go-sdk/VERSION'
    version = version_file.read_text().strip() if version_file.is_file() else commit
    require(version == commit or re.fullmatch(r'(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)', version), '移动源码版本非法')
    paths = ['packages/go-sdk', 'packages/' + PACKAGES[unit]]
    require(not git('status', '--porcelain', '--untracked-files=no', '--', *paths), '移动源码存在未提交修改')
    data = subprocess.run(['git', 'archive', '--format=tar', commit, '--', *paths], cwd=ROOT, capture_output=True, check=True).stdout
    archive = output / ('wuying-' + unit + '-sdk-source-' + version + '.tar.gz')
    with tarfile.open(fileobj=io.BytesIO(data)) as source, tarfile.open(archive, 'w:gz') as target:
        entries = source.getmembers()
        files = {item.name for item in entries if item.isfile()}
        require({'packages/go-sdk/go.mod', 'packages/go-sdk/go.sum',
                 'packages/go-sdk/scripts/generate-mobile/main.go'}.issubset(files)
                and any(name.startswith('packages/' + PACKAGES[unit] + '/') for name in files), '移动源码包不完整')
        for item in entries:
            require(item.isdir() or item.isfile(), '移动源码不允许链接或特殊文件')
            require(not any(part in ('.git', 'node_modules', 'target', 'dist', '_output', '.ci-results', '.npmrc')
                            or part.startswith('.env') or part.endswith(('.db', '.zip', '.tgz')) for part in PurePosixPath(item.name).parts), '移动源码混入非交付文件')
            target.addfile(item, source.extractfile(item) if item.isfile() else None)
        delivery = json.dumps({'schemaVersion': 1, 'version': version, 'commit': commit,
                              'delivery': 'source-only-no-native-binary', 'nativeBinaryVerified': False}, sort_keys=True).encode()
        entry = tarfile.TarInfo('SOURCE-DELIVERY.json'); entry.size = len(delivery)
        target.addfile(entry, io.BytesIO(delivery))
    return archive, 'wuying-' + unit + '-sdk-source', version


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("begin", "collect"))
    parser.add_argument("unit", choices=PACKAGES)
    parser.add_argument("--runtime", default="-")
    parser.add_argument("--platform", required=True, choices=("aone", "github", "local"))
    parser.add_argument("--run-id", required=True)
    args = parser.parse_args()
    token(args.run_id)
    output, receipt_path = paths(args.unit, args.runtime)
    commit = git("rev-parse", "HEAD")
    if args.mode == "begin":
        require(not output.exists(), "产物目录已存在；请使用干净工作区，禁止复用陈旧包")
        receipt_path.parent.mkdir(parents=True, exist_ok=True)
        require(not receipt_path.is_symlink(), "构建凭据不能为链接")
        receipt_path.write_text(json.dumps({"commit": commit, "platform": args.platform, "run_id": args.run_id, "start": time.time()}))
        return
    receipt = json.loads(receipt_path.read_text())
    for key, value in (("commit", commit), ("platform", args.platform), ("run_id", args.run_id)):
        require(receipt[key] == value, "构建凭据来源不一致")
    require(not output.exists() or (output.is_dir() and not any(output.iterdir())), "拒绝复用已有非空输出目录")
    output.mkdir(parents=True, exist_ok=True)
    package = ROOT / "packages" / PACKAGES[args.unit]
    changed = git("diff", "HEAD", "--name-only", "--", "packages/" + PACKAGES[args.unit]).splitlines()
    allowed_changes = {"packages/cli/src/sdk-build.json"} if args.unit == "cli" else set()
    require(set(changed).issubset(allowed_changes), "SDK 存在未提交改动，不能标记为当前提交交付")
    if args.unit in ("node", "cli"):
        archive, name, version = npm_package(args.unit, package, output, receipt["start"], commit)
    elif args.unit == "java":
        archive, name, version = java_package(package, output, receipt["start"], args.runtime)
    elif args.unit == 'go':
        archive, name, version = go_package(package, output, commit)
    else:
        archive, name, version = mobile_source_package(args.unit, output, commit)
    row = ["1", args.unit, args.runtime, name, version, commit, internal_commit(),
           args.platform, args.run_id, platform.system().lower(), platform.machine(), "passed",
           archive.name, str(archive.stat().st_size), sha(archive)]
    with (output / "manifest.tsv").open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream, delimiter="\t", lineterminator="\n")
        writer.writerow(COLUMNS)
        writer.writerow(row)
    checksums(output, [archive.name, "manifest.tsv"])
    verify_directory(output, args.unit, args.runtime, args.platform, args.run_id, commit)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if args.platform == "github" and summary:
        artifact = {"node": "node-sdk-package", "cli": "cli-package", "go": "go-sdk-source",
                    "java": "java-sdk-runtime-" + args.runtime, 'android': 'android-sdk-source', 'ios': 'ios-sdk-source'}[args.unit]
        with open(summary, "a", encoding="utf-8") as stream:
            stream.write("\n### " + artifact + "\n本语言本地包消费验证通过，非正式发布。保留 7 天。\n\n"
                         "在当前运行页面的 Artifacts 下载，或执行 `gh run download " + args.run_id + " -n " + artifact + "`。\n")
    print(args.unit + " 包收集与独立消费验证通过：" + archive.name)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.SubprocessError, KeyError) as error:
        raise SystemExit("包交付失败：" + str(error))
