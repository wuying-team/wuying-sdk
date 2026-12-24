#!/usr/bin/env python3
"""Node 双渠道派生与受控发布；anpm 认证适配未获官方确认时拒绝真实写入。"""
import argparse
import base64
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

CONTROL_ROOT = Path(__file__).resolve().parents[2]
ROOT = CONTROL_ROOT
sys.path.insert(0, str(CONTROL_ROOT / "scripts/ci"))
import package_artifacts as artifacts

PUBLIC_NAME = "@wuying-team/wuying-sdk"
PUBLIC_CLI_NAME = "@wuying-team/wuying-cli"
INTERNAL_NAME = "@ali/wuying-sdk"
PUBLIC_REGISTRY = "https://registry.npmjs.org"
INTERNAL_REGISTRY = "https://registry.anpm.alibaba-inc.com"
REPOSITORY = "wuying-team/wuying-sdk"
BLOCKED_AUTH = "blocked-pending-official-noninteractive-auth"
LIMIT = 256 * 1024 * 1024
AONE_CHECKS = ("node-sdk-check", "go-sdk-check", "node-sdk-compatibility", "go-sdk-compatibility",
               "java-sdk-check", "java-sdk-check-11", "cli-check", "android-host-check",
               "local-contract-check", "docs-check", "docs-site-check", "changelog-check", "yy-sensitive-scan", "admission-gate")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def full_sha(value):
    require(bool(re.fullmatch(r"[0-9a-f]{40}", value or "")) and value != "0" * 40, "提交 SHA 非法")
    return value


def stable_version(value):
    require(isinstance(value, str) and bool(re.fullmatch(r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)", value)), "正式版本非法")
    return tuple(int(item) for item in value.split("."))


def preview_version(base, timestamp, commit):
    stable_version(base)
    full_sha(commit)
    require(isinstance(timestamp, int) and timestamp > 0, "提交时间戳非法")
    return f"{base}-master.{timestamp}.g{commit}"


def preview_parts(version):
    match = re.fullmatch(r"([0-9]+\.[0-9]+\.[0-9]+)-master\.([1-9][0-9]*)\.g([0-9a-f]{40})", version)
    require(match, "预览版本非法")
    stable_version(match[1])
    full_sha(match[3])
    return match


def command(args, cwd=None, env=None):
    # 发布认证可能出现在客户端 stderr 中，错误只记录程序和退出码。
    cwd = ROOT if cwd is None else cwd
    result = subprocess.run([str(item) for item in args], cwd=cwd, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, timeout=900, env=env)
    require(result.returncode == 0, f"命令失败：{Path(str(args[0])).name}，退出码 {result.returncode}")
    return result.stdout


def git(*args):
    return command(["git", *args]).decode().strip()


def configure_release_root(value):
    """让当前 main 的控制脚本校验锁定发布提交的工作区。"""
    global ROOT
    if not value:
        return
    root = Path(value)
    require(root.is_absolute(), "发布工作区必须是绝对路径")
    root = root.resolve()
    workspace = os.environ.get("GITHUB_WORKSPACE")
    control_sha = os.environ.get("GITHUB_SHA")
    require(workspace and Path(workspace).resolve() == root, "发布工作区不是 GitHub 固定工作区")
    require(bool(re.fullmatch(r"[0-9a-f]{40}", control_sha or "")), "当前 main 控制提交非法")
    require((root / ".git").exists() and (root / "releases").is_dir()
            and (root / "packages/js-sdk").is_dir(), "发布工作区结构不完整")
    require(command(["git", "rev-parse", "HEAD"], cwd=CONTROL_ROOT).decode().strip() == control_sha,
            "发布控制脚本未绑定工作流 main 提交")
    ROOT = root


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_json(path):
    return json.loads(Path(path).read_text())


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def archive_files(data):
    require(len(data) <= LIMIT, "压缩包过大")
    files, total, seen = {}, 0, set()
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as source:
        for entry in source:
            require(entry.name.rstrip("/") == str(PurePosixPath(entry.name)), "归档路径不是规范路径")
            parts = PurePosixPath(entry.name).parts
            require(parts and parts[0] == "package" and not entry.name.startswith("/")
                    and ".." not in parts and "\\" not in entry.name, "归档路径非法")
            require(entry.name not in seen, "归档条目重复")
            seen.add(entry.name)
            require(entry.isdir() or entry.isfile(), "归档不允许链接或特殊文件")
            require(not any(part.startswith(".env") or part in (".git", ".npmrc", ".tnpmrc", ".ci-results", "_output")
                            for part in parts), "归档含非交付文件或认证配置")
            if entry.isdir():
                continue
            relative = str(PurePosixPath(*parts[1:]))
            require(relative != ".", "归档文件根目录非法")
            total += entry.size
            require(total <= LIMIT and len(files) < 20000, "归档展开过大")
            require(not any(relative.startswith(name + "/") or name.startswith(relative + "/")
                            for name in files), "归档文件路径冲突")
            files[relative] = source.extractfile(entry).read()
    require("package.json" in files, "归档缺少 package.json")
    return files


def file_index(files):
    return {name: digest(data) for name, data in sorted(files.items())}


def metadata(files, unit="node"):
    value = json.loads(files["package.json"])
    require(unit in ("node", "cli"), "未知 npm 消费单元")
    if unit == "cli":
        require(value.get("name") == PUBLIC_CLI_NAME and value.get("bin") == {"wuying": "bin/wuying.mjs"},
                "CLI 包名或命令入口不匹配")
        require(value.get("repository", {}).get("url") == "https://github.com/" + REPOSITORY,
                "CLI repository.url 不匹配 OIDC 发布仓库")
        require(bool(files.get("bin/wuying.mjs")) and bool(files.get("src/sdk-build.json")), "CLI 缺少命令或构建身份")
        require("@wuying-team/wuying-sdk" in value.get("bundleDependencies", []), "CLI 未声明内嵌 SDK")
        bundled = {name.removeprefix("node_modules/@wuying-team/wuying-sdk/"): data
                   for name, data in files.items() if name.startswith("node_modules/@wuying-team/wuying-sdk/")}
        require("package.json" in bundled, "CLI 缺少内嵌 SDK")
        require(metadata(bundled).get("name") == PUBLIC_NAME, "CLI 内嵌 SDK 身份不匹配")
        return value
    require(value.get("exports") and set(value["exports"]) == {"."}, "包公开导出不匹配")
    for name in ("dist/index.js", "dist/index.mjs", "dist/index.d.ts", "dist-browser/index.mjs"):
        require(bool(files.get(name)), "缺少编译输出：" + name)
    return value


def distribution_plan(path, version, batch=None):
    plan = read_json(path)
    require(plan.get("schemaVersion") == 1 and plan.get("status") == "planned"
            and plan.get("repository") == REPOSITORY, "发布计划身份错误")
    require(re.fullmatch(r"\d{8}\.\d+", plan.get("batchId", "")), "发布批次非法")
    if batch is not None:
        require(plan["batchId"] == batch, "发布批次不匹配")
    units = plan.get("packages", [])
    require(units and len({item.get('unit') for item in units}) == len(units)
            and all(item.get('unit') in ('js-sdk', 'cli', 'java-sdk', 'go-mobile') for item in units), '发布单元重复或非法')
    selected = [item for item in units if item.get('unit') == 'js-sdk']
    require(len(selected) == 1, '计划缺少唯一 Node 单元')
    unit = selected[0]
    expected_tag = 'js/v' + version if plan.get('initialRelease') else 'release/' + plan['batchId']
    require(unit.get("name") == PUBLIC_NAME
            and unit.get("version") == version and unit.get("tag") == expected_tag,
            "发布单元身份不匹配")
    config = unit.get("distribution", {})
    require(config.get("npm") is True and config.get("githubRelease") is True
            and config.get("npmRegistry") == PUBLIC_REGISTRY and config.get("npmTag") == "latest",
            "公共分发目标不匹配")
    internal = config.get("anpm", {})
    require(internal.get("name") == INTERNAL_NAME and internal.get("registry") == INTERNAL_REGISTRY
            and internal.get("stableVersion") == version and internal.get("stableTag") == "latest"
            and internal.get("previewTag") == "next" and internal.get("enabled") is False
            and internal.get("authentication") == BLOCKED_AUTH, "内网分发目标或认证门禁不匹配")
    stable_version(version)
    fragments = plan.get("fragments", [])
    require(fragments, "计划缺少片段来源")
    root = Path(path).resolve().parent.parent
    archive_map = {}
    for manifest_path in sorted((root / 'releases/archive').glob('*/manifest.json')):
        require(manifest_path.resolve() == manifest_path, '归档清单为链接')
        manifest = read_json(manifest_path)
        require(manifest.get('schemaVersion') == 1 and manifest_path.parent.name == manifest.get('batchId'), '归档清单身份错误')
        for entry in manifest.get('fragments', []):
            require(entry.get('id') not in archive_map, '重复归档 ID')
            archive_map[entry['id']] = entry
    for fragment in fragments:
        require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", fragment.get("id", ""))
                and fragment.get("path") == ".changes/" + fragment["id"] + ".md"
                and fragment.get('includedUnits') and len(set(fragment['includedUnits'])) == len(fragment['includedUnits'])
                and set(fragment['includedUnits']).issubset({item['unit'] for item in units}) and fragment.get("retained") is True,
                "计划片段身份错误")
        fragment_path = root / fragment['path']
        archived = archive_map.get(fragment['id'])
        if archived:
            require(not fragment_path.exists() and archived.get('sha256') == fragment.get('sha256')
                    and re.fullmatch(r'releases/archive/\d{8}\.[1-9]\d*/fragments/' + re.escape(fragment['id']) + r'\.md', archived.get('archivePath', '')), '归档映射冲突或旧片段带回')
            fragment_path = root / archived['archivePath']
        require(fragment_path.is_file() and fragment_path.resolve() == fragment_path, "计划片段缺失或为链接")
        require(artifacts.sha(fragment_path) == fragment.get("sha256"), "计划片段摘要改变")
    return plan


def node_plan_path(version, batch=None):
    candidates = []
    paths = [path for path in (ROOT / 'releases').glob('*.json') if re.fullmatch(r'\d{8}\.[1-9]\d*', path.stem)]
    for path in sorted(paths, key=lambda value: tuple(int(part) for part in value.stem.split('.'))):
        plan = read_json(path)
        if plan.get('status') == 'planned' and (batch is None or plan.get('batchId') == batch):
            if any(item.get('unit') == 'js-sdk' and item.get('version') == version
                   and item.get('publishRequired', True) is True for item in plan.get('packages', [])):
                candidates.append(path)
    require(candidates, '缺少与 Node 基线对应的已纳入计划')
    return candidates[-1]


def source_bundle(directory, platform, run_id, commit):
    row = artifacts.verify_directory(Path(directory), "node", "-", platform, run_id, full_sha(commit))
    data = (Path(directory) / row["file"]).read_bytes()
    files = archive_files(data)
    package = metadata(files)
    require(row["package"] == package["name"] == PUBLIC_NAME
            and row["version"] == package["version"], "基线包名或版本错误")
    stable_version(package["version"])
    config = package.get("publishConfig", {})
    require(all(key in ("registry", "tag", "access") for key in config)
            and config.get("registry", PUBLIC_REGISTRY) == PUBLIC_REGISTRY
            and config.get("tag", "latest") == "latest" and config.get("access", "public") == "public",
            "公共包 publishConfig 可能覆盖正式发布目标")
    return row, files


def replace_reference(data):
    # 只替换完整 npm 包名，不改类似包名、子路径或编译产物。
    return re.sub(rb"(?<![A-Za-z0-9_@/-])" + re.escape(PUBLIC_NAME.encode()) + rb"(?![A-Za-z0-9_/-])",
                  INTERNAL_NAME.encode(), data)


def derive_internal(files, version, tag):
    require(tag in ("next", "latest"), "内网 tag 非法")
    original = metadata(files)
    require(original["name"] == PUBLIC_NAME, "派生源包名错误")
    if tag == "latest":
        stable_version(version)
    else:
        preview_parts(version)
    package = dict(original)
    package.update(name=INTERNAL_NAME, version=version,
                   publishConfig={"registry": INTERNAL_REGISTRY, "tag": tag})
    package.pop("scripts", None)
    result = dict(files)
    result["package.json"] = (json.dumps(package, ensure_ascii=False, indent=2) + "\n").encode()
    for name, data in files.items():
        if name == "README.md" or name.endswith((".md", ".mdx")) or name.startswith("examples/"):
            require(not name.startswith(("dist/", "dist-browser/")), "编译输出不能作为文档替换")
            result[name] = replace_reference(data)
    validate_derivation(files, result, version, tag)
    return result


def validate_derivation(original, candidate, version, tag):
    expected = metadata(original).copy()
    expected.update(name=INTERNAL_NAME, version=version,
                    publishConfig={"registry": INTERNAL_REGISTRY, "tag": tag})
    expected.pop("scripts", None)
    require(metadata(candidate) == expected, "派生元数据存在越界修改")
    require(set(original) == set(candidate), "派生文件列表改变")
    for name, data in original.items():
        if name == "package.json":
            continue
        allowed = (name == "README.md" or name.endswith((".md", ".mdx")) or name.startswith("examples/")) and not name.startswith(("dist/", "dist-browser/"))
        expected_data = replace_reference(data) if allowed else data
        require(candidate[name] == expected_data, "派生内容超出允许范围：" + name)


def aone_gate(branch, trigger, channel, statuses, agent_approved="false", expected_source="", source=""):
    require(branch == "master", "仅允许 master 来源")
    require(agent_approved in ("true", "false"), "Agent 任务授权必须为 true 或 false")
    require(trigger in ("MANUAL", "AGENT", "PIPELINE_RUN"), "内网发布触发方式错误")
    if trigger == "AGENT":
        require(agent_approved == "true" and full_sha(expected_source) == full_sha(source), "Agent 缺少任务授权或固定来源不匹配")
    require(trigger != "PIPELINE_RUN" or channel == "preview", "自动运行只能发布预览版")
    require(set(statuses) == set(AONE_CHECKS) and all(value == "SUCCESS" for value in statuses.values()),
            "内网必需检查缺失、跳过或未成功")


def prepare_anpm(args):
    agent_approved = os.environ.get("AGENT_TASK_APPROVED", "false")
    aone_gate(args.branch, args.trigger, args.mode, json.loads(os.environ.get("AONE_ADMISSION_STATUSES", "{}")),
              agent_approved, args.expected_source_sha, args.commit)
    require(git("rev-parse", "HEAD") == full_sha(args.commit), "checkout 与准入提交不一致")
    require(not git("status", "--porcelain", "--untracked-files=no"), "工作区有未提交修改")
    command(["git", "fetch", "--no-tags", "origin", "master"])
    command(["git", "merge-base", "--is-ancestor", args.commit, "FETCH_HEAD"])
    row, original = source_bundle(args.source, "aone", args.run_id, args.commit)
    plan_path = node_plan_path(row['version'], args.batch if args.mode == 'stable' else None)
    plan = distribution_plan(plan_path, row["version"], args.batch if args.mode == "stable" else None)
    timestamp = int(git("show", "-s", "--format=%ct", args.commit))
    version = preview_version(row["version"], timestamp, args.commit) if args.mode == "preview" else row["version"]
    tag = "next" if args.mode == "preview" else "latest"
    if args.mode == "stable":
        require(args.expected_source_sha == args.commit and args.version == version, "正式发布缺少确认过的版本或 SHA")
    run_url = os.environ.get("AONE_PIPELINE_URL", "")
    require(re.fullmatch(r"https://code\.alibaba-inc\.com/ytz/wuying-sdk/ci/pipelines/[1-9][0-9]*/runs/" + re.escape(args.run_id), run_url),
            "内网运行链接缺失或与当前运行不一致")
    output = Path(args.output)
    require(not output.exists() and not output.is_symlink(), "派生输出已存在，拒绝复用陈旧包")
    derived = derive_internal(original, version, tag)
    stage = output / "package"
    stage.mkdir(parents=True)
    for relative, data in derived.items():
        target = stage / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    # 使用现有锁定编译器，不在派生目录中创建 node_modules。
    compiler = ROOT / "packages/js-sdk/node_modules/typescript/bin/tsc"
    require(compiler.is_file(), "缺少现有 TypeScript 编译器")
    with tempfile.TemporaryDirectory(prefix="wuying-internal-pack-") as temporary:
        temp = Path(temporary)
        archive, name, actual_version = artifacts.npm_package("node", stage, temp, 0, args.commit, compiler)
        require(name == INTERNAL_NAME and actual_version == version, "候选包身份错误")
        candidate = archive_files(archive.read_bytes())
        validate_derivation(original, candidate, version, tag)
        (output / archive.name).write_bytes(archive.read_bytes())
    audit = {"schemaVersion": 1, "registry": INTERNAL_REGISTRY, "package": INTERNAL_NAME,
             "version": version, "tag": tag, "internalCommit": args.commit,
             "sourceTree": git("rev-parse", args.commit + "^{tree}"), "sourceRunId": args.run_id, "sourceRunUrl": run_url,
             "sourceFilename": row["file"], "sourceSha256": row["sha256"], "sourceFiles": file_index(original),
             "candidateFilename": archive.name, "candidateSha256": artifacts.sha(output / archive.name),
             "candidateFiles": file_index(candidate), "consumer": "passed", "planSha256": artifacts.sha(plan_path),
             "planPath": str(Path(plan_path).relative_to(ROOT)),
             "batchId": plan["batchId"], "status": "prepared", "authentication": BLOCKED_AUTH,
             "allowedChanges": [name for name in original if original[name] != candidate[name]],
             "admission": json.loads(os.environ["AONE_ADMISSION_STATUSES"]), "trigger": args.trigger,
             "agentTaskApproved": agent_approved == "true", "expectedSourceSha": args.expected_source_sha}
    write_json(output / "candidate.json", audit)
    write_json(args.audit, audit)


def verify_candidate(directory, audit):
    artifacts.token(audit["candidateFilename"])
    require(not (Path(directory) / audit["candidateFilename"]).is_symlink(), "候选不能为链接")
    files = archive_files((Path(directory) / audit["candidateFilename"]).read_bytes())
    require(artifacts.sha(Path(directory) / audit["candidateFilename"]) == audit["candidateSha256"], "候选摘要改变")
    require(file_index(files) == audit["candidateFiles"] and audit["consumer"] == "passed", "候选内容或消费状态错误")
    package = metadata(files, audit.get("unit", "node"))
    require(package["name"] == audit["package"] and package["version"] == audit["version"], "候选包身份错误")
    return files


def publication_request(audit, branch, execute, approved, enabled):
    expected_branch = "master" if audit["registry"] == INTERNAL_REGISTRY else "main"
    require(branch == expected_branch, "发布分支错误")
    require(audit["registry"] in (INTERNAL_REGISTRY, PUBLIC_REGISTRY), "registry 不在白名单")
    public_name = PUBLIC_CLI_NAME if audit.get("unit", "node") == "cli" else PUBLIC_NAME
    require(audit["package"] == (INTERNAL_NAME if branch == "master" else public_name), "registry 与包名错配")
    if execute:
        require(approved and enabled, "缺少发布批准或平台启用条件")
    return execute


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ValueError("registry 不允许重定向至未确认地址")


class Registry:
    def __init__(self, registry):
        require(registry in (PUBLIC_REGISTRY, INTERNAL_REGISTRY), "registry 不在白名单")
        self.registry = registry

    def get(self, url, missing=False):
        require(urllib.parse.urlparse(url).scheme == "https"
                and urllib.parse.urlparse(url).netloc == urllib.parse.urlparse(self.registry).netloc,
                "registry 下载地址越界")
        try:
            with urllib.request.build_opener(NoRedirect).open(url, timeout=30) as response:
                data = response.read(LIMIT + 1)
                require(len(data) <= LIMIT, "registry 响应过大")
                return data
        except urllib.error.HTTPError as error:
            if error.code == 404 and missing:
                return None
            raise ValueError(f"registry 查询失败，HTTP {error.code}") from None
        except urllib.error.URLError:
            raise ValueError("registry 网络查询失败，不能视为版本不存在") from None

    def package(self, name):
        data = self.get(self.registry + "/" + urllib.parse.quote(name, safe="@"), missing=True)
        if data is None:
            return {"versions": {}, "dist-tags": {}}
        value = json.loads(data)
        require(value.get("name") == name and isinstance(value.get("versions"), dict)
                and isinstance(value.get("dist-tags"), dict), "registry 包响应身份错误")
        return value

    def download(self, value):
        data = self.get(value["dist"]["tarball"])
        integrity = value["dist"].get("integrity")
        require(isinstance(integrity, str) and integrity.startswith("sha512-"), "缺少可验证的远端 integrity")
        require("sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode() == integrity,
                "远端包 integrity 不匹配")
        return data

    def publish(self, archive):
        require(self.registry == PUBLIC_REGISTRY, BLOCKED_AUTH)
        command(["npm", "publish", "./" + Path(archive).name, "--ignore-scripts", "--registry", PUBLIC_REGISTRY,
                 "--access", "public", "--tag", "latest", "--json"], Path(archive).parent)


def tag_advance(current, wanted, tag, ancestor=None):
    if current is None or current == wanted:
        return
    if tag == "latest":
        require(stable_version(current) <= stable_version(wanted), "禁止回退 latest")
        return
    old, new = preview_parts(current), preview_parts(wanted)
    require((stable_version(old[1]), int(old[2])) <= (stable_version(new[1]), int(new[2])), "禁止旧任务回退 next")
    require(ancestor is not None and ancestor(full_sha(old[3]), full_sha(new[3])), "next 来源不是已确认祖先")


def publish_and_verify(audit, archive, registry, save, internal=False, ancestor=None):
    package, version, tag = audit["package"], audit["version"], audit["tag"]
    before = registry.package(package)
    require(tag in ("next", "latest"), "未知分发 tag")
    for current in before["dist-tags"].values():
        require(current in before["versions"], "既有 tag 指向未知版本")
    tag_advance(before["dist-tags"].get(tag), version, tag, ancestor)
    other_tag = "latest" if tag == "next" else "next"
    other_before = before["dist-tags"].get(other_tag)
    def verify(value):
        require(value.get("name") == package and value.get("version") == version, "远端版本身份不匹配")
        data = registry.download(value)
        if internal:
            require(file_index(archive_files(data)) == audit["candidateFiles"], "远端派生内容不匹配")
        else:
            require(digest(data) == audit["candidateSha256"], "远端 npm 与 Release 包摘要不一致")
        audit["remoteSha256"] = digest(data)
    if version in before["versions"]:
        verify(before["versions"][version])
        require(before["dist-tags"].get(tag) == version, "版本已存在但 tag 未对齐；需另行确认修复，不重发")
        audit["status"] = "verified-existing"
        save(audit)
        return
    audit["status"] = "publish-requested"
    save(audit)
    try:
        registry.publish(archive)
    except Exception:
        audit["status"] = "publish-unconfirmed"
        save(audit)
        # 先回读原精确版本；未发现版本也不在本次自动重试。
        after = registry.package(package)
        if version not in after["versions"]:
            raise ValueError("发布未确认且回读未发现版本；禁止自动重试") from None
    # npm 接受上传后可能延迟公开元数据；只重复回读，不重试上传。
    for attempt in range(21):
        after = registry.package(package)
        if version in after["versions"]:
            break
        require(attempt < 20, "发布后精确版本不可见，需回读")
        time.sleep(15)
    audit["status"] = "published"
    save(audit)
    verify(after["versions"][version])
    require(after["dist-tags"].get(tag) == version, "发布后 tag 不匹配")
    require(after["dist-tags"].get(other_tag) == other_before, "发布意外改变另一分发 tag")
    audit["status"] = "verified"
    save(audit)


class GitHub:
    def __init__(self, readonly=False):
        self.readonly = readonly

    def run(self, argv):
        if not self.readonly:
            return command(argv)
        require(os.environ.get('PROTECTION_READONLY_CONFIRMED') == 'true'
                and os.environ.get('PROTECTION_READ_TOKEN'), '保护核验缺少已隔离确认的只读用途身份')
        env = {key: os.environ[key] for key in ('PATH', 'HOME', 'TMPDIR', 'SYSTEMROOT') if key in os.environ}
        env['GH_TOKEN'] = os.environ['PROTECTION_READ_TOKEN']
        return command(argv, env=env)

    def get(self, path):
        return json.loads(self.run(["gh", "api", "repos/" + REPOSITORY + ("/" + path if path else "")]))

    def download_release_asset(self, asset_id):
        return self.run(["gh", "api", "repos/" + REPOSITORY + f"/releases/assets/{asset_id}",
                         "-H", "Accept: application/octet-stream"])

    def pages(self, path, key=None):
        result = []
        for page in range(1, 101):
            value = self.get(path + ("&" if "?" in path else "?") + f"per_page=100&page={page}")
            values = value[key] if key else value
            result.extend(values)
            if len(values) < 100:
                return result
        raise ValueError("GitHub 分页超限")


def protected_main(api, auto_merge=False):
    """实时验证经典保护及所有规则集；无法完整读取时拒绝生产操作。"""
    repository = api.get("")
    require(repository.get("full_name") == REPOSITORY, "公开仓身份不符")
    # allow_merge_commit / allow_auto_merge 仅 repo admin 可见，其他身份返回 null。
    # 字段不可见时由晋级 merge commit（Q 双父提交）与 PR auto_merge 记录证明，不做硬失败。
    if repository.get("allow_merge_commit") is not None:
        require(repository.get("allow_merge_commit") is True, "公开仓禁止 merge commit")
    if auto_merge and repository.get("allow_auto_merge") is not None:
        require(repository.get("allow_auto_merge") is True, "仓库自动合并尚未开启")
    branch = api.get("branches/main")
    require(branch.get("protected") is True, "公开 main 尚未受保护")
    protection = api.get("branches/main/protection")
    reviews = protection.get("required_pull_request_reviews", {})
    require(type(reviews.get("required_approving_review_count")) is int
            and reviews["required_approving_review_count"] == 0
            and reviews.get("dismiss_stale_reviews") is True
            and reviews.get("require_last_push_approval") is False,
            "公开 main 仍要求人工 Review 或保护配置不完整")
    require(all(not values for values in reviews.get("bypass_pull_request_allowances", {}).values()), "存在评审绕过身份")
    require(protection.get("enforce_admins", {}).get("enabled") is True
            and protection.get("required_conversation_resolution", {}).get("enabled") is True
            and protection.get("allow_force_pushes", {}).get("enabled") is False
            and protection.get("allow_deletions", {}).get("enabled") is False
            and protection.get("required_linear_history", {}).get("enabled") is False,
            "主干保护不完整、允许绕过或禁止 merge commit")
    checks = protection.get("required_status_checks", {})
    contexts = set(checks.get("contexts", [])) | {item["context"] for item in checks.get("checks", [])}
    required = {"CI / Quality", "Promotion eligibility", "Dependency review",
                "CodeQL (javascript-typescript)", "CodeQL (go)", "CodeQL (java-kotlin)"}
    require(checks.get("strict") is True and required.issubset(contexts), "当前必需检查或最新基线要求不完整")
    for entry in api.pages("rulesets?includes_parents=true"):
        ruleset = api.get("rulesets/" + str(entry["id"]))
        require(ruleset.get("enforcement") in ("active", "disabled") and not ruleset.get("bypass_actors"),
                "规则集未强制执行或允许绕过")
        require(ruleset.get("enforcement") != "active"
                or not any(rule.get("type") == "required_linear_history" for rule in ruleset.get("rules", [])),
                "规则集禁止保留快照的 merge commit")
    return branch["commit"]["sha"]


def production_gate(api, environment):
    protected_main(api)
    require(environment in ("npm-production", "release-production"), "未知生产审批环境")
    value = api.get("environments/" + environment)
    reviewers = [rule for rule in value.get("protection_rules", []) if rule.get("type") == "required_reviewers"]
    require(value.get("name") == environment and value.get("can_admins_bypass") is False
            and not reviewers, "生产环境仍要求人工审批或可被绕过")
    require(value.get("deployment_branch_policy", {}).get("custom_branch_policies") is True,
            "生产环境未限制到 main")
    policies = api.pages("environments/" + environment + "/deployment-branch-policies", "branch_policies")
    require(len(policies) == 1 and policies[0].get("name") == "main"
            and policies[0].get("type", "branch") == "branch", "生产审批允许非 main 来源")


def successful_run(api, run_id, commit, path, event=None):
    run = api.get("actions/runs/" + str(run_id))
    require(run.get("head_sha") == commit and run.get("path") == path
            and run.get("status") == "completed" and run.get("conclusion") == "success"
            and run.get("head_repository", {}).get("full_name") == REPOSITORY, "指定运行来源或终态不符")
    if event is not None:
        require(run.get("event") == event, "指定运行触发方式不符")
    jobs = api.pages(f"actions/runs/{run_id}/attempts/{run['run_attempt']}/jobs", "jobs")
    return run, jobs


def require_jobs(jobs, names):
    for name in names:
        found = [item for item in jobs if item.get("name") == name or item.get("name", "").endswith(" / " + name)]
        require(len(found) == 1 and found[0].get("conclusion") == "success", "必需任务未成功：" + name)


def github_gate(api, commit, ci_id, required_units=None):
    full_sha(commit)
    compare = api.get("compare/" + commit + "...main")
    require(compare.get("status") in ("ahead", "identical"), "Q 不属于公开 main 历史")
    ci, jobs = successful_run(api, ci_id, commit, ".github/workflows/ci.yml")
    require(ci["event"] in ("push", "workflow_dispatch") and ci.get("head_branch") == "main", "CI 并非 main 准入")
    require_jobs(jobs, ["CI / Quality", "Detect changed areas", "Promotion eligibility"])
    legacy = required_units is None
    required_units = {"js-sdk", "cli", "java-sdk", "go-mobile"} if legacy else set(required_units)
    require(required_units and required_units <= {"js-sdk", "cli", "java-sdk", "go-mobile"}, "发布门禁缺少合法单元")
    if "js-sdk" in required_units:
        require_jobs(jobs, ["Node SDK / Node 22.12.0 compatibility", "Node SDK / Node 22.22.2 compatibility",
                            "Node SDK / Node 24.23.0 compatibility", "Node SDK / Build and artifact smoke"])
    required_prefixes = []
    for unit, prefixes in {"go-mobile": ["Go SDK /", "Android host /", "iOS host /"],
                           "java-sdk": ["Java SDK /"], "cli": ["CLI /"]}.items():
        if unit in required_units:
            required_prefixes.extend(prefixes)
    if legacy:
        required_prefixes.extend(["Cross-language contracts /", "Docs and generated files /", "Docs site /"])
    for prefix in required_prefixes:
        selected = [job for job in jobs if job.get("name", "").startswith(prefix)]
        require(selected and all(job.get("conclusion") == "success" for job in selected), "正式准备未完整运行：" + prefix)
    node_artifacts = []
    if "js-sdk" in required_units:
        artifact_list = api.pages(f"actions/runs/{ci_id}/artifacts", "artifacts")
        node_artifacts = [item for item in artifact_list if item.get("name") == "node-sdk-package"]
        require(len(node_artifacts) == 1 and node_artifacts[0].get("expired") is False
                and node_artifacts[0].get("created_at", "") >= ci["run_started_at"], "Node 制品缺失、过期或来自旧 attempt")
    q = api.get("git/commits/" + commit)
    require(len(q.get("parents", [])) == 2, "Q 必须是审核后公开合并提交")
    base, public = [parent["sha"] for parent in q["parents"]]
    p = api.get("git/commits/" + public)
    require(len(p.get("parents", [])) == 1 and p["parents"][0]["sha"] == base
            and p["tree"]["sha"] == q["tree"]["sha"], "公开快照父提交或 tree 不匹配")
    match = re.search(r"(?m)^Internal-Commit: ([0-9a-f]{40})$", p["message"])
    internal_tree = re.search(r"(?m)^Internal-Tree: ([0-9a-f]{40})$", p["message"])
    public_tree = re.search(r"(?m)^Public-Tree: ([0-9a-f]{40})$", p["message"])
    projection = re.search(r"(?m)^Projection-Policy: sha256:([0-9a-f]{64})$", p["message"])
    pipeline = re.findall(r"(?m)^Aone-Pipeline: (https://code\.alibaba-inc\.com/ytz/wuying-sdk/ci/pipelines/[1-9][0-9]*/runs/[1-9][0-9]*)$", p["message"])
    require(match and internal_tree and public_tree and projection
            and len(re.findall(r"(?m)^Internal-Commit:", p["message"])) == 1
            and len(re.findall(r"(?m)^Internal-Tree:", p["message"])) == 1
            and len(re.findall(r"(?m)^Public-Tree:", p["message"])) == 1
            and len(re.findall(r"(?m)^Projection-Policy:", p["message"])) == 1
            and public_tree[1] == p["tree"]["sha"] == q["tree"]["sha"] and len(pipeline) == 1,
            "缺少唯一公开投影准入映射")
    full_sha(match[1])
    prs = api.pages("commits/" + commit + "/pulls")
    prs = [pr for pr in prs if pr.get("merged_at") and pr.get("merge_commit_sha") == commit
           and pr["base"]["ref"] == "main" and pr["head"]["sha"] == public
           and pr["head"]["repo"]["full_name"] == REPOSITORY and pr["head"]["ref"].startswith("promote/")
           and pr["user"]["type"] == "Bot"]
    require(len(prs) == 1, "找不到唯一已合并晋级 PR")
    pr_summary = prs[0]
    pr = api.get(f"pulls/{pr_summary['number']}")
    require(pr.get("merged") is True and pr.get("merged_at") == pr_summary["merged_at"]
            and pr.get("merge_commit_sha") == commit and pr.get("base", {}).get("ref") == "main"
            and pr.get("head", {}).get("sha") == public
            and pr.get("head", {}).get("repo", {}).get("full_name") == REPOSITORY,
            "晋级 PR 完整记录与合并快照不匹配")
    codeql = ["CodeQL (javascript-typescript)", "CodeQL (go)", "CodeQL (java-kotlin)"]
    security = api.pages("actions/workflows/security.yml/runs?head_sha=" + commit, "workflow_runs")
    security = [run for run in security if run.get("head_sha") == commit
                and run.get("event") in ("push", "workflow_dispatch") and run.get("head_branch") == "main"]
    require(security, "Q 缺少公开安全检查")
    security_run, security_jobs = successful_run(api, security[0]["id"], commit, ".github/workflows/security.yml")
    require(security_run.get("event") in ("push", "workflow_dispatch")
            and security_run.get("head_branch") == "main", "安全运行并非固定 main 来源")
    require_jobs(security_jobs, codeql)
    pr_runs = {}
    for workflow, required in (("security.yml", ["Dependency review"]), ("ci.yml", ["CI / Quality", "Promotion eligibility"])):
        runs = api.pages("actions/workflows/" + workflow + "/runs?event=pull_request&head_sha=" + public, "workflow_runs")
        matching = [run for run in runs if run.get("head_sha") == public
                    and run.get("event") == "pull_request" and run.get("head_branch") == pr["head"]["ref"]
                    and run.get("head_repository", {}).get("full_name") == REPOSITORY]
        require(matching, "晋级 PR 缺少检查运行：" + workflow)
        pr_run, pr_jobs = successful_run(api, matching[0]["id"], public, ".github/workflows/" + workflow, "pull_request")
        require_jobs(pr_jobs, required)
        pr_runs[workflow] = pr_run["id"]
    mapping = {"promotionSchemaVersion": 2, "publicCommit": commit, "publicSnapshot": public, "internalCommit": match[1],
            "internalTree": internal_tree[1], "publicTree": public_tree[1],
            "projectionPolicySha256": projection[1], "sourceRunId": str(ci_id),
            "ciRunUrl": ci["html_url"], "internalRunUrl": pipeline[0],
            "securityRunId": security_run["id"], "dependencyRunId": pr_runs["security.yml"],
            "pullRequestCiRunId": pr_runs["ci.yml"], "pullRequestUrl": pr_summary["html_url"],
            "publicApprovalMode": "native-rules-auto-merge",
            "sourceRunAttempt": ci["run_attempt"]}
    if node_artifacts:
        mapping["artifactId"] = node_artifacts[0]["id"]
    return mapping


def release_draft(api, version, commit, directory, files, allow_published=False):
    tag = "js/v" + version
    releases = [item for item in api.pages("releases") if item.get("tag_name") == tag]
    require(len(releases) == 1, "发布草稿缺失或标签重复")
    release = releases[0]
    require((release.get("draft") is True or (allow_published and release.get("draft") is False))
            and release.get("prerelease") is False
            and release.get("name") == "Wuying Node.js SDK " + version, "发布草稿身份不匹配")
    ref = api.get("git/ref/tags/" + tag)["object"]
    for _ in range(5):
        if ref["type"] == "commit":
            break
        require(ref["type"] == "tag", "标签对象非法")
        ref = api.get("git/tags/" + ref["sha"])["object"]
    require(ref["type"] == "commit" and ref["sha"] == commit, "标签不指向 Q")
    assets = release.get("assets", [])
    require(len(assets) == 3 and {asset["name"] for asset in assets} == set(files), "草稿附件必须恰好三份")
    for asset in assets:
        data = api.download_release_asset(asset['id'])
        require(digest(data) == artifacts.sha(Path(directory) / asset["name"]), "草稿附件与构建产物不一致")
    return release


def preflight_github(args):
    require(args.branch == "main" and os.environ.get("GITHUB_REPOSITORY") == REPOSITORY, "公开仓或分支错误")
    require(git("rev-parse", "HEAD") == full_sha(args.commit)
            and not git("status", "--porcelain", "--untracked-files=no"), "公开 checkout 身份错误")
    api = GitHub(readonly=True)
    mapping = github_gate(api, args.commit, args.run_id)
    row, files = source_bundle(args.source, "github", args.run_id, args.commit)
    plan = distribution_plan(args.plan, row["version"], args.batch)
    require(git("rev-parse", "HEAD^{tree}") == mapping["publicTree"], "本地 Q tree 不符")
    require(row["internal_commit"] == mapping["internalCommit"], "制品内外来源映射不符")
    release = release_draft(api, row["version"], args.commit, args.source,
                            [row["file"], "manifest.tsv", "SHA256SUMS"], allow_published=True)
    audit = {"schemaVersion": 1, **mapping, "registry": PUBLIC_REGISTRY, "package": PUBLIC_NAME,
             "version": row["version"], "tag": "latest", "batchId": plan["batchId"],
             "planSha256": artifacts.sha(args.plan), "candidateFilename": row["file"],
             "candidateSha256": row["sha256"], "candidateFiles": file_index(files), "consumer": "passed",
             "releaseId": release["id"], "releaseUrl": release["html_url"], "status": "prepared"}
    write_json(args.audit, audit)


def publish_npm(args):
    audit = read_json(args.audit)
    verify_candidate(args.source, audit)
    require(audit.get("publicCommit") == full_sha(args.commit) and args.branch == "main"
            and os.environ.get("GITHUB_REPOSITORY") == REPOSITORY, "发布审计仓库或提交错误")
    publication_request(audit, args.branch, args.execute, args.approved,
                        os.environ.get("NPM_PUBLISH_ENABLED") == "true")
    if not args.execute:
        audit["status"] = "dry-run-passed"
        write_json(args.audit, audit)
        return
    production_gate(GitHub(readonly=True), "npm-production")
    # 每次受保护发布任务都重新回读准入，而非相信其他任务上传的任意 JSON。
    require(git("rev-parse", "HEAD") == args.commit and not git("status", "--porcelain", "--untracked-files=no"), "发布 checkout 身份错误")
    mapping = github_gate(GitHub(), args.commit, audit["sourceRunId"])
    row, files = source_bundle(args.source, "github", audit["sourceRunId"], args.commit)
    distribution_plan(args.plan, audit["version"], audit["batchId"])
    require(artifacts.sha(args.plan) == audit["planSha256"] and row["internal_commit"] == mapping["internalCommit"]
            and row["sha256"] == audit["candidateSha256"] and mapping["publicTree"] == audit["publicTree"]
            and mapping["internalTree"] == audit["internalTree"]
            and mapping["projectionPolicySha256"] == audit["projectionPolicySha256"]
            and mapping["artifactId"] == audit["artifactId"] and mapping["sourceRunAttempt"] == audit["sourceRunAttempt"],
            "发布审计与实际准入不一致")
    release = release_draft(GitHub(), audit["version"], args.commit, args.source,
                            [row["file"], "manifest.tsv", "SHA256SUMS"], allow_published=True)
    require(release["id"] == audit["releaseId"], "Release 身份改变")
    require(command(["npm", "--version"]).decode().strip() == "11.5.2", "发布 npm 必须固定为 11.5.2")
    require(not os.environ.get("NODE_AUTH_TOKEN") and not os.environ.get("NPM_TOKEN")
            and os.environ.get("ACTIONS_ID_TOKEN_REQUEST_URL") and os.environ.get("ACTIONS_ID_TOKEN_REQUEST_TOKEN"),
            "OIDC 缺失或混入长期 token，拒绝认证回退")
    registry = Registry(PUBLIC_REGISTRY)
    if release["draft"] is False:
        require(audit["version"] in registry.package(PUBLIC_NAME)["versions"],
                "Release 已正式但 npm 原版本缺失，停止确认")
    publish_and_verify(audit, Path(args.source) / audit["candidateFilename"], registry,
                       lambda value: write_json(args.audit, value))


def verify_remote_npm(args):
    audit = read_json(args.audit)
    require(audit.get("status") in ("verified", "verified-existing") and audit["publicCommit"] == full_sha(args.commit),
            "npm 发布尚未验证")
    require(not os.environ.get("NODE_AUTH_TOKEN") and not os.environ.get("NPM_TOKEN"), "消费者不得持有写凭据")
    publication_request(audit, args.branch, False, False, False)
    verify_candidate(args.source, audit)
    registry = Registry(PUBLIC_REGISTRY)
    package = registry.package(audit["package"])
    require(package["dist-tags"].get("latest") == audit["version"], "远端 latest 已改变")
    data = registry.download(package["versions"][audit["version"]])
    require(digest(data) == audit["candidateSha256"] == audit["remoteSha256"], "远端摘要不一致")
    unit = audit.get("unit", "node")
    if getattr(args, "check_public_copy", False) and unit == "node":
        import public_copy
        audit["publicReadmeSha256"] = public_copy.check_published_readme(package.get("readme"), data)
    with tempfile.TemporaryDirectory(prefix="wuying-remote-consumer-") as temporary:
        archive = Path(temporary) / audit["candidateFilename"]
        archive.write_bytes(data)
        artifacts.npm_consumer(unit, archive, metadata(archive_files(data), unit),
                               ROOT / "packages/js-sdk/node_modules/typescript/bin/tsc")
    audit.update(status="verified-consumer", remoteConsumer="passed")
    write_json(args.audit, audit)


def finish_release(args):
    audit = read_json(args.audit)
    require(audit.get("status") == "verified-consumer" and audit.get("remoteConsumer") == "passed"
            and args.execute and args.approved and os.environ.get("NPM_PUBLISH_ENABLED") == "true",
            "npm 尚未验证或缺少正式 Release 批准")
    require(args.branch == "main" and audit["publicCommit"] == full_sha(args.commit)
            and os.environ.get("GITHUB_REPOSITORY") == REPOSITORY and git("rev-parse", "HEAD") == args.commit,
            "Release 来源错误")
    production_gate(GitHub(readonly=True), "release-production")
    publication_request(audit, args.branch, args.execute, args.approved, True)
    verify_candidate(args.source, audit)
    api = GitHub()
    mapping = github_gate(api, args.commit, audit["sourceRunId"])
    row, _ = source_bundle(args.source, "github", audit["sourceRunId"], args.commit)
    distribution_plan(args.plan, audit["version"], audit["batchId"])
    require(artifacts.sha(args.plan) == audit["planSha256"] and mapping["artifactId"] == audit["artifactId"]
            and mapping["sourceRunAttempt"] == audit["sourceRunAttempt"]
            and mapping["publicTree"] == audit["publicTree"] and mapping["internalTree"] == audit["internalTree"]
            and mapping["projectionPolicySha256"] == audit["projectionPolicySha256"]
            and row["internal_commit"] == mapping["internalCommit"],
            "Release 收尾来源或计划改变")
    release = release_draft(api, audit["version"], args.commit, args.source,
                            [audit["candidateFilename"], "manifest.tsv", "SHA256SUMS"], allow_published=True)
    require(release["id"] == audit["releaseId"], "草稿已改变")
    registry = Registry(PUBLIC_REGISTRY)
    remote = registry.package(PUBLIC_NAME)
    require(remote["dist-tags"].get("latest") == audit["version"]
            and digest(registry.download(remote["versions"][audit["version"]])) == audit["candidateSha256"], "npm 回读改变")
    if release["draft"]:
        audit["status"] = "release-requested"
        write_json(args.audit, audit)
        try:
            command(["gh", "api", "--method", "PATCH", "repos/" + REPOSITORY + f"/releases/{release['id']}",
                     "-F", "draft=false", "-F", "prerelease=false"])
        except Exception:
            actual = api.get(f"releases/{release['id']}")
            require(actual.get("draft") is False, "Release 写入未确认；回读后人工重试")
    actual = release_draft(api, audit["version"], args.commit, args.source,
                           [audit["candidateFilename"], "manifest.tsv", "SHA256SUMS"], allow_published=True)
    require(actual["id"] == audit["releaseId"] and actual["draft"] is False and actual["prerelease"] is False,
            "正式 Release 尚未确认或身份改变")
    audit.update(status="npm-and-release-verified", releaseUrl=actual["html_url"])
    write_json(args.audit, audit)


class InternalRegistry(Registry):
    """只接受平台注入且维护者确认的 npmrc token 配置，不读取个人登录文件。"""
    def __init__(self):
        require(os.environ.get("ANPM_AUTH_CONFIRMED") == "true", BLOCKED_AUTH)
        config = os.environ.get("ANPM_AUTH_CONFIG", "")
        require(config and len(config) < 16384, "受控 anpm 配置缺失")
        values = {}
        for line in config.splitlines():
            if not line.strip() or line.lstrip().startswith(("#", ";")):
                continue
            key, separator, value = line.partition("=")
            require(separator and key.strip() in ("registry", "//registry.anpm.alibaba-inc.com/:_authToken", "always-auth"),
                    "受控 anpm 配置含未核实字段")
            require(key.strip() not in values, "受控 anpm 配置字段重复")
            values[key.strip()] = value.strip()
        self.token = values.get("//registry.anpm.alibaba-inc.com/:_authToken", "")
        require(values.get("registry", INTERNAL_REGISTRY).rstrip("/") == INTERNAL_REGISTRY
                and self.token and not any(char in self.token for char in "\r\n\x00${}"), "受控 anpm 目标或凭据非法")
        super().__init__(INTERNAL_REGISTRY)

    def get(self, url, missing=False):
        require(urllib.parse.urlparse(url).scheme == "https"
                and urllib.parse.urlparse(url).netloc == urllib.parse.urlparse(INTERNAL_REGISTRY).netloc,
                "registry 下载地址越界")
        request = urllib.request.Request(url, headers={"Authorization": "Bearer " + self.token})
        try:
            with urllib.request.build_opener(NoRedirect).open(request, timeout=30) as response:
                data = response.read(LIMIT + 1)
                require(len(data) <= LIMIT, "registry 响应过大")
                return data
        except urllib.error.HTTPError as error:
            if error.code == 404 and missing:
                return None
            raise ValueError(f"anpm 查询失败，HTTP {error.code}") from None
        except urllib.error.URLError:
            raise ValueError("anpm 查询失败，不能视为版本不存在") from None

    def publish(self, archive):
        files = archive_files(Path(archive).read_bytes())
        package = metadata(files)
        tag = package.get("publishConfig", {}).get("tag")
        require(package.get("name") == INTERNAL_NAME and tag in ("next", "latest") and "scripts" not in package,
                "内网发布目录身份非法")
        with tempfile.TemporaryDirectory(prefix="wuying-anpm-publisher-") as temporary:
            root = Path(temporary)
            stage = root / "package"
            stage.mkdir()
            for relative, data in files.items():
                target = stage / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
            config = root / "managed.npmrc"
            config.write_text("registry=" + INTERNAL_REGISTRY + "\n//registry.anpm.alibaba-inc.com/:_authToken=" + self.token + "\n")
            config.chmod(0o600)
            env = {key: os.environ[key] for key in ("PATH", "SYSTEMROOT", "TMPDIR") if key in os.environ}
            env.update(HOME=str(root), NPM_CONFIG_USERCONFIG=str(config), NPM_CONFIG_GLOBALCONFIG=str(root / "empty.npmrc"),
                       NPM_CONFIG_CACHE=str(root / "cache"), NPM_CONFIG_IGNORE_SCRIPTS="true")
            (root / "empty.npmrc").write_text("")
            def run(items):
                result = subprocess.run(items, cwd=stage, env=env, capture_output=True, timeout=600)
                require(result.returncode == 0, "anpm 客户端失败，退出码 " + str(result.returncode))
                return result.stdout.decode().strip()
            require(run(["node", "--version"]) == "v22.22.2" and run(["tnpm", "--version"]) == "10.8.2",
                    "anpm 发布客户端未钉定为已验证版本")
            run(["tnpm", "publish", ".", "--ignore-scripts", "--registry", INTERNAL_REGISTRY, "--tag", tag, "--json"])


def verify_remote_anpm(args):
    audit = read_json(args.audit)
    require(audit.get("status") in ("verified", "verified-existing") and audit.get("internalCommit") == full_sha(args.commit),
            "anpm 发布未确认")
    require(not os.environ.get("ANPM_AUTH_CONFIG") and not os.environ.get("NODE_AUTH_TOKEN") and not os.environ.get("NPM_TOKEN"),
            "消费者不得持有发布凭据")
    files = verify_candidate(args.source, audit)
    registry = Registry(INTERNAL_REGISTRY)
    remote = registry.package(INTERNAL_NAME)
    require(remote["dist-tags"].get(audit["tag"]) == audit["version"] and audit["version"] in remote["versions"], "anpm tag 或版本改变")
    data = registry.download(remote["versions"][audit["version"]])
    require(file_index(archive_files(data)) == file_index(files) and digest(data) == audit["remoteSha256"], "anpm 远端文件改变")
    with tempfile.TemporaryDirectory(prefix="wuying-anpm-consumer-") as temporary:
        archive = Path(temporary) / audit["candidateFilename"]
        archive.write_bytes(data)
        artifacts.npm_consumer("node", archive, metadata(files), ROOT / "packages/js-sdk/node_modules/typescript/bin/tsc")
    audit.update(status="verified-consumer", remoteConsumer="passed")
    write_json(args.audit, audit)


def publish_anpm(args):
    audit = read_json(args.audit)
    files = verify_candidate(args.source, audit)
    package = metadata(files)
    require(audit.get("internalCommit") == full_sha(args.commit) and git("rev-parse", "HEAD") == args.commit,
            "内网发布候选来源错误")
    publication_request(audit, args.branch, args.execute, args.approved,
                        os.environ.get("ANPM_PUBLISH_ENABLED") == "true")
    require(package.get("publishConfig") == {"registry": INTERNAL_REGISTRY, "tag": audit["tag"]}
            and "scripts" not in package, "内网目录含脚本或错误 publishConfig")
    if audit["tag"] == "next":
        require(preview_parts(audit["version"])[3] == args.commit, "预览版本与提交不一致")
    else:
        require(audit["tag"] == "latest", "未知内网分发 tag")
        stable_version(audit["version"])
    if not args.execute:
        audit["status"] = "dry-run-passed"
        write_json(args.audit, audit)
        return
    if os.environ.get("ANPM_AUTH_CONFIRMED") != "true":
        audit["status"] = "blocked-authentication"
        write_json(args.audit, audit)
        raise ValueError(BLOCKED_AUTH)
    require(not git("status", "--porcelain", "--untracked-files=no"), "发布工作区存在修改")
    channel = "preview" if audit["tag"] == "next" else "stable"
    trigger = os.environ.get("AONE_TRIGGER_MODE", "")
    statuses = json.loads(os.environ.get("AONE_ADMISSION_STATUSES", "{}"))
    agent_approved = os.environ.get("AGENT_TASK_APPROVED", "false")
    expected_source = os.environ.get("EXPECTED_SOURCE_SHA", "")
    aone_gate(args.branch, trigger, channel, statuses, agent_approved, expected_source, args.commit)
    if trigger == "AGENT":
        require(audit.get("agentTaskApproved") is True and audit.get("expectedSourceSha") == expected_source,
                "Agent 候选授权审计与当前任务不一致")
    require(audit.get("trigger") == trigger and audit.get("admission") == statuses
            and audit.get("sourceRunId") == os.environ.get("AONE_CURRENT_RUN_ID"), "候选与当前准入不一致")
    command(["git", "fetch", "--no-tags", "origin", "master"])
    command(["git", "merge-base", "--is-ancestor", args.commit, "FETCH_HEAD"])
    row, original = source_bundle(getattr(args, "original", "_output/ci-artifacts/node"), "aone", audit["sourceRunId"], args.commit)
    plan_path = ROOT / audit.get('planPath', 'releases/20261202.1.json')
    require(plan_path.parent == ROOT / 'releases' and re.fullmatch(r'\d{8}\.[1-9]\d*\.json', plan_path.name), '计划路径越界')
    distribution_plan(plan_path, row["version"], audit["batchId"])
    require(artifacts.sha(plan_path) == audit["planSha256"] and row["sha256"] == audit["sourceSha256"], "内网计划或基线包改变")
    expected_version = preview_version(row["version"], int(git("show", "-s", "--format=%ct", args.commit)), args.commit) if channel == "preview" else row["version"]
    require(expected_version == audit["version"], "候选版本不匹配")
    validate_derivation(original, files, audit["version"], audit["tag"])
    def ancestor(old, new):
        try:
            command(["git", "merge-base", "--is-ancestor", old, new])
            return True
        except ValueError:
            return False
    registry = InternalRegistry()
    audit["authentication"] = "maintainer-confirmed-managed-npmrc"
    publish_and_verify(audit, Path(args.source) / audit["candidateFilename"], registry,
                       lambda value: write_json(args.audit, value), internal=True, ancestor=ancestor)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("check-production", "prepare-anpm", "publish-anpm", "verify-remote-anpm", "preflight-github", "publish-npm", "verify-remote-npm", "finish-release"))
    parser.add_argument("--source", default="_output/ci-artifacts/node")
    parser.add_argument("--output", default="_output/node-anpm-candidate")
    parser.add_argument("--original", default="_output/ci-artifacts/node")
    parser.add_argument("--audit", default=".ci-results/node-publish/audit.json")
    parser.add_argument("--plan", default="releases/20261202.1.json")
    parser.add_argument("--commit", required=True)
    parser.add_argument("--run-id", default="")
    parser.add_argument("--branch", required=True)
    parser.add_argument("--batch", default="20261202.1")
    parser.add_argument("--version", default="")
    parser.add_argument("--expected-source-sha", default="")
    parser.add_argument("--trigger", default="")
    parser.add_argument("--environment", choices=("npm-production", "release-production"))
    parser.add_argument("--channel", choices=("preview", "stable"), default="preview")
    parser.add_argument("--release-root", default="")
    parser.add_argument("--execute", action="store_true")
    parser.add_argument("--approved", action="store_true")
    parser.add_argument("--check-public-copy", action="store_true")
    args = parser.parse_args()
    configure_release_root(args.release_root)
    operation = args.mode
    if operation in ("prepare-anpm", "preflight-github"):
        write_json(args.audit, {"schemaVersion": 1, "status": "preflight-started", "operation": operation})
    try:
        if operation == "check-production":
            require(args.branch == "main" and os.environ.get("GITHUB_REF") == "refs/heads/main"
                    and os.environ.get("GITHUB_SHA") == full_sha(args.commit)
                    and git("rev-parse", "HEAD") == args.commit, "生产运行未绑定固定 main 提交")
            production_gate(GitHub(readonly=True), args.environment)
        elif operation == "prepare-anpm":
            args.mode = args.channel
            prepare_anpm(args)
        elif operation == "publish-anpm":
            publish_anpm(args)
        elif operation == "verify-remote-anpm":
            verify_remote_anpm(args)
        elif operation == "preflight-github":
            preflight_github(args)
        elif operation == "publish-npm":
            publish_npm(args)
        elif operation == "verify-remote-npm":
            verify_remote_npm(args)
        else:
            finish_release(args)
    except Exception as error:
        if Path(args.audit).is_file():
            audit = read_json(args.audit)
            audit.update(failureStage=operation, failureType=type(error).__name__)
            write_json(args.audit, audit)
        raise


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # 不输出第三方响应、CLI 原文或环境，以免认证信息被上传。
        print(str(error) if isinstance(error, ValueError) else "发布步骤失败：" + type(error).__name__, file=sys.stderr)
        sys.exit(1)
