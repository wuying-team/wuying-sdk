#!/usr/bin/env python3
"""一次性文档仓迁移：保留公开父历史，仅创建一个准入文件树快照和 PR。"""
import base64
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
import urllib.error
import urllib.request

from check_whitespace import check as check_whitespace

REPOSITORY = "wuying-team/wuying-sdk"
PUBLIC_REMOTE = "https://github.com/" + REPOSITORY + ".git"
SHA = re.compile(r"[0-9a-f]{40}")


def require(condition, message):
    if not condition:
        raise BootstrapError(message)


class BootstrapError(ValueError):
    """仅包含本脚本生成的无密钥错误说明。"""

    def __init__(self, message, diagnostic=None):
        super().__init__(message)
        self.diagnostic = diagnostic


def full_sha(value):
    return bool(SHA.fullmatch(value)) and value != "0" * 40


def git_failure_category(stderr):
    # 原始错误只在内存中匹配固定分类，不输出 URL、认证头或服务端原文。
    text = stderr.decode("utf-8", errors="replace").lower()
    categories = (
        ("dns", ("could not resolve host", "could not resolve proxy")),
        ("tls", ("ssl certificate", "server certificate", "ssl connect error")),
        ("authentication", ("authentication failed", "could not read username",
                            "terminal prompts disabled", "http basic: access denied",
                            "invalid username or token")),
        ("permission", ("requested url returned error: 403", "permission denied")),
        ("repository-unavailable", ("requested url returned error: 404", "repository not found")),
        ("timeout", ("timed out", "timeout")),
        ("connection", ("failed to connect", "connection refused", "connection reset",
                        "network is unreachable", "recv failure", "empty reply from server",
                        "remote end hung up unexpectedly")),
        ("ref", ("couldn't find remote ref", "not our ref")),
    )
    for category, markers in categories:
        if any(marker in text for marker in markers):
            return category
    return "unclassified"


def git(root, *args, env=None, data=None):
    operation = args[0] if args[0] in ("fetch", "push", "ls-remote") else "local"

    def fail(category, exit_code):
        diagnostic = {"operation": operation, "category": category, "exitCode": exit_code}
        raise BootstrapError("Git 操作失败：%s（分类：%s；退出码：%s）" %
                             (operation, category, exit_code), diagnostic) from None

    try:
        result = subprocess.run(["git", "-C", str(root), *map(str, args)],
                                input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                env=env, timeout=300)
    except subprocess.TimeoutExpired:
        fail("timeout", None)
    if result.returncode != 0:
        fail(git_failure_category(result.stderr), result.returncode)
    return result.stdout.decode("utf-8").strip()


class GitHubAPI:
    def __init__(self, token=None):
        self.token = token

    def request(self, method, path, payload=None):
        headers = {"Accept": "application/vnd.github+json", "User-Agent": "wuying-sdk-bootstrap",
                   "X-GitHub-Api-Version": "2022-11-28"}
        if self.token:
            headers["Authorization"] = "Bearer " + self.token
        data = None
        if payload is not None:
            data = json.dumps(payload).encode()
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request("https://api.github.com" + path, data=data,
                                         headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                body = response.read()
                return json.loads(body) if body else None
        except urllib.error.HTTPError as error:
            raise BootstrapError("GitHub API 失败（HTTP %s）；请回读远端状态后处理" % error.code) from None
        except (urllib.error.URLError, TimeoutError):
            raise BootstrapError("GitHub API 响应不确定；请回读远端状态，禁止盲目重试") from None

    def open_promotions(self):
        # 必须分页检查全部开放 PR，不能只检查第一页。
        for page in range(1, 101):
            pulls = self.request("GET", "/repos/" + REPOSITORY +
                                 "/pulls?state=open&per_page=100&page=" + str(page))
            require(isinstance(pulls, list), "开放 PR 响应格式错误")
            if any(item.get("head", {}).get("ref", "").startswith("promote/") for item in pulls):
                return True
            if len(pulls) < 100:
                return False
        raise BootstrapError("开放 PR 超过检查上限，拒绝初始化")

    def create_pr(self, branch, source, tree, pipeline):
        body = ("一次性迁移已准入的源码文件树，替换旧根文件但保留公开历史。\n\n"
                "Internal-Commit: `%s`\n\n源码 tree: `%s`\n\nAone: %s\n\n"
                "请确认文档发布根目录已切换、许可与公开审核已完成，且所有必需检查通过。"
                "本 PR 不启用自动合并，不创建标签或 Release。") % (source, tree, pipeline)
        return self.request("POST", "/repos/" + REPOSITORY + "/pulls", {
            "title": "首次导入无影 SDK 快照 " + source[:12], "head": branch,
            "base": "main", "body": body, "maintainer_can_modify": False})


def b64url(value):
    return base64.urlsafe_b64encode(value).decode().rstrip("=")


def installation_token(env, *, permissions=None, promotion_actor=None, workflows_changed=False):
    require(permissions is None or promotion_actor is None, "传输与晋级令牌角色互斥")
    require(type(workflows_changed) is bool, "workflows_changed 必须是布尔值")
    require(not workflows_changed or promotion_actor is not None, "workflows_changed=True 仅适用于晋级 actor")
    recovery = permissions is not None or promotion_actor is not None
    if recovery:
        import promotion_recovery as p

        repository = p.REPOSITORY
        require(isinstance(repository, str), "恢复目标仓库配置无效")
        owner, _, name = repository.partition("/")
        require(owner == "wuying-team" and name not in (".", "..")
                and re.fullmatch(r"[A-Za-z0-9_.-]{1,100}", name),
                "恢复目标必须是 wuying-team 下的单个仓库")
        actors = (p.SHARED_ACTOR, p.MAINTENANCE_ACTOR)
        if permissions is not None:
            requested = {"contents": "write", "pull_requests": "read"}
            transport_grants = {**requested, "workflows": "write"}
            if permissions == transport_grants:
                requested = transport_grants
            else:
                require(permissions == requested, "传输令牌权限集合不匹配")
        else:
            require(isinstance(promotion_actor, str) and promotion_actor in actors,
                    "晋级 actor 不在本仓白名单中")
            requested = {"contents": "write", "pull_requests": "write"}
            if workflows_changed:
                requested["workflows"] = "write"
    else:
        name = REPOSITORY.split("/")[1]
        requested = {"contents": "write", "pull_requests": "write", "workflows": "write"}

    # 私钥仅在内存和匿名管道中使用，不写文件，不通过命令行参数传递。
    app_id = env.get("GITHUB_APP_ID", "")
    installation = env.get("GITHUB_APP_INSTALLATION_ID", "")
    key = env.get("GITHUB_APP_PRIVATE_KEY", "").encode()
    require(app_id.isdigit() and installation.isdigit() and 0 < len(key) <= 8192,
            "缺少有效的 GitHub App 注入配置")
    now = int(time.time())
    header = b64url(b'{"alg":"RS256","typ":"JWT"}')
    payload = b64url(json.dumps({"iat": now - 60, "exp": now + 540, "iss": app_id}).encode())
    unsigned = header + "." + payload
    read_fd, write_fd = os.pipe()
    try:
        os.write(write_fd, key)
        os.close(write_fd)
        write_fd = None
        result = subprocess.run(["openssl", "dgst", "-sha256", "-sign", "/dev/fd/" + str(read_fd)],
                                input=unsigned.encode(), stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, pass_fds=(read_fd,), timeout=30)
        require(result.returncode == 0, "GitHub App 签名失败")
    finally:
        os.close(read_fd)
        if write_fd is not None:
            os.close(write_fd)
    api = GitHubAPI(unsigned + "." + b64url(result.stdout))
    if recovery:
        app = api.request("GET", "/app")
        slug = app.get("slug") if isinstance(app, dict) else None
        require(isinstance(slug, str) and re.fullmatch(r"[a-z0-9][a-z0-9_.-]*", slug),
                "无法确认 GitHub App 身份")
        actor = slug + "[bot]"
        if permissions is not None:
            require(actor != "wuying-sdk-promotion[bot]" and actor not in actors,
                    "传输 App 必须独立于晋级 App")
            require(app.get("permissions") in (transport_grants, {**transport_grants, "metadata": "read"}),
                    "传输 App 必须仅有 Contents/Workflows 写权限和 PR 读权限，请核实配置及组织批准情况")
        else:
            require(actor == promotion_actor, "晋级 App 与准入 actor 不匹配")
        target = api.request("GET", "/repos/" + repository + "/installation")
        account = target.get("account") if isinstance(target, dict) else None
        require(isinstance(account, dict) and account.get("type") == "Organization"
                and account.get("login") == owner and type(target.get("id")) is int
                and str(target["id"]) == installation, "GitHub App installation 与目标组织或仓库不匹配")
        require(target.get("suspended_at") is None and target.get("suspended_by") is None,
                "GitHub App installation 已暂停")
        if requested.get("workflows") == "write":
            granted = target.get("permissions")
            require(isinstance(granted, dict) and granted.get("workflows") == "write",
                    "GitHub App installation 缺少 Workflows 写权限，请组织管理员显式批准")
    response = api.request("POST", "/app/installations/" + installation + "/access_tokens", {
        "repositories": [name], "permissions": requested})
    token = response.get("token") if isinstance(response, dict) else None
    require(isinstance(token, str) and bool(token), "未取得 installation token")
    return token


def git_environment(token):
    env = dict(os.environ)
    if token:
        credentials = base64.b64encode(("x-access-token:" + token).encode()).decode()
        env.update(GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="http.https://github.com/.extraheader",
                   GIT_CONFIG_VALUE_0="AUTHORIZATION: basic " + credentials)
    env["GIT_TERMINAL_PROMPT"] = "0"
    return env


def validate_config(env):
    source = env.get("SOURCE_SHA", "")
    expected_source = env.get("EXPECTED_SOURCE_SHA", "")
    base = env.get("EXPECTED_PUBLIC_SHA", "")
    require(full_sha(source) and full_sha(expected_source) and source == expected_source,
            "SOURCE_SHA 必须等于显式确认的 EXPECTED_SOURCE_SHA")
    require(full_sha(base), "EXPECTED_PUBLIC_SHA 必须是显式确认的完整公开提交")
    require(env.get("SOURCE_BRANCH") == "master", "仅允许内网 master 来源")
    trigger = env.get("AONE_TRIGGER_MODE", "")
    agent_approved = env.get("AGENT_BOOTSTRAP_APPROVED", "false")
    require(agent_approved in ("true", "false"), "AGENT_BOOTSTRAP_APPROVED 必须是 true 或 false")
    require(trigger in ("MANUAL", "AGENT"), "仅允许人工或显式授权的 AGENT 运行")
    require(trigger != "AGENT" or agent_approved == "true", "AGENT 首迁尚未取得显式授权")
    require(env.get("GITHUB_REPOSITORY", REPOSITORY) == REPOSITORY, "不允许修改目标仓库")
    dry = env.get("PROMOTION_DRY_RUN", "true")
    require(dry in ("true", "false"), "PROMOTION_DRY_RUN 必须是 true 或 false")
    run_id = env.get("AONE_PIPELINE_RUN_ID", "")
    require(bool(re.fullmatch(r"[0-9]{1,20}", run_id)), "缺少有效流水线运行 ID")
    pipeline = env.get("AONE_PIPELINE_URL", "")
    require(bool(re.fullmatch(r"https://code\.alibaba-inc\.com/[^\s]+/ci/pipelines/[0-9]+/runs/" + run_id, pipeline)),
            "缺少有效流水线审计地址")
    if dry == "false":
        require(env.get("PUBLICATION_APPROVED") == "true", "许可及全仓公开审核尚未确认")
        require(env.get("DOCS_SITE_READY") == "true", "文档站点切换尚未确认")
    return source, base, dry == "true", run_id, pipeline


def validate_source(root, source):
    require(git(root, "rev-parse", "HEAD") == source, "检出提交与准入提交不一致")
    require(not git(root, "status", "--porcelain", "--untracked-files=no"), "拒绝未提交源码改动")
    args = ["fetch", "--quiet", "--no-tags"]
    if git(root, "rev-parse", "--is-shallow-repository") == "true":
        args.append("--unshallow")
    git(root, *args, "origin", "refs/heads/master:refs/remotes/origin/master")
    git(root, "merge-base", "--is-ancestor", source, "refs/remotes/origin/master")
    return git(root, "rev-parse", source + "^{tree}")


def snapshot(root, source, tree, work):
    public = work / "public"
    public.mkdir()
    archive = work / "snapshot.tar"
    with archive.open("wb") as stream:
        result = subprocess.run(["git", "-C", str(root), "archive", "--format=tar", source],
                                stdout=stream, stderr=subprocess.PIPE, timeout=300)
    require(result.returncode == 0, "源码快照导出失败")
    subprocess.run(["tar", "-xf", str(archive), "-C", str(public)], check=True, timeout=300)
    git(public, "init", "--quiet")
    git(public, "-c", "core.autocrlf=false", "-c", "core.filemode=true", "-c", "core.symlinks=true",
        "add", "--force", "--all")
    require(git(public, "write-tree") == tree, "导出的文件树与准入 tree 不一致")
    return public


def public_preflight(public, remote, base, branch, api, env):
    git(public, "fetch", "--quiet", "--no-tags", remote,
        "+refs/heads/main:refs/remotes/public/main", env=env)
    require(git(public, "rev-parse", "refs/remotes/public/main") == base,
            "公开 main 已变化；停止并重新确认迁移范围")
    previous = git(public, "log", "-1", "-E", "--grep=^Internal-Commit: [0-9a-f]{40}$",
                   "--format=%H", "refs/remotes/public/main")
    require(not previous, "公开 main 已有晋级记录；禁止再次初始化")
    require(not api.open_promotions(), "存在开放的 promote/* PR；禁止并发迁移")
    require(not git(public, "ls-remote", "--heads", remote, "refs/heads/" + branch, env=env),
            "本次迁移分支已存在；请回读对应提交和 PR 后人工处理")
    # 失败后换运行 ID 也不能绕过残留分支；需先回读原运行，不能盲目重试。
    require(not git(public, "ls-remote", "--heads", remote, "refs/heads/promote/*", env=env),
            "存在残留的 promote/* 分支；请回读原提交和 PR 后人工处理")


def bootstrap(root, env, api=None, remote=PUBLIC_REMOTE, authenticated_env=None):
    source, base, dry, run_id, pipeline = validate_config(env)
    branch = "promote/bootstrap-" + source[:12] + "-" + run_id
    result_path = root / ".ci-results/bootstrap/mapping.json"
    result_path.parent.mkdir(parents=True, exist_ok=True)
    mapping = {"internalCommit": source, "internalTree": None, "publicBase": base,
               "publicCommit": None, "publicBranch": branch, "pullRequestUrl": None,
               "pipelineUrl": pipeline, "dryRun": dry, "status": "preflight",
               "triggerMode": env["AONE_TRIGGER_MODE"],
               "agentBootstrapApproved": env.get("AGENT_BOOTSTRAP_APPROVED", "false") == "true",
               "phase": "source-validation", "failure": None}

    def record(status=None, phase=None):
        if status is not None:
            mapping["status"] = status
        if phase is not None:
            mapping["phase"] = phase
            print("一次性迁移阶段：" + phase, flush=True)
        result_path.write_text(json.dumps(mapping, ensure_ascii=False, indent=2) + "\n")

    # 在来源检查和 App 认证前覆盖旧预演审计，避免正式失败仍留下成功记录。
    record("preflight", "source-validation")
    try:
        tree = validate_source(root, source)
        mapping["internalTree"] = tree
        # 预演只使用公开 GET 和匿名 Git 读取，不取 App token，不推分支或创建 PR。
        if api is None:
            record(phase="public-read-setup" if dry else "app-token")
            token = None if dry else installation_token(env)
            api = GitHubAPI(token)
            authenticated_env = git_environment(token)
        with tempfile.TemporaryDirectory(prefix="wuying-bootstrap-") as directory:
            record(phase="snapshot")
            public = snapshot(root, source, tree, Path(directory))
            record(phase="public-preflight")
            public_preflight(public, remote, base, branch, api, authenticated_env)
            record(phase="candidate")
            # 只设置临时仓库引用，保留已核验的快照 index；正常 commit/push 执行 hooks。
            git(public, "update-ref", "refs/heads/" + branch, base)
            git(public, "symbolic-ref", "HEAD", "refs/heads/" + branch)
            git(public, "-c", "user.name=wuying-sdk-promotion[bot]",
                "-c", "user.email=wuying-sdk-promotion[bot]@users.noreply.github.com",
                "commit", "--quiet", "--allow-empty",
                "-m", "首次导入无影 SDK 快照 " + source[:12],
                "-m", "Internal-Commit: " + source, "-m", "Aone-Pipeline: " + pipeline)
            candidate = git(public, "rev-parse", "HEAD")
            require(git(public, "rev-parse", candidate + "^{tree}") == tree,
                    "公开候选 tree 与准入 tree 不一致")
            require(git(public, "rev-parse", candidate + "^@") == base,
                    "公开候选必须仅有确认过的公开父提交")
            require(git(public, "rev-list", "--count", base + ".." + candidate) == "1",
                    "公开候选必须仅新增一个快照提交")
            mapping["publicCommit"] = candidate
            record(phase="import-whitespace")
            check_whitespace(public, base, candidate, mode="import")
            if dry:
                record("dry-run-passed")
                return mapping
            # 写入之前重复验证来源和公开状态；不允许将过期预演结果当作授权。
            record(phase="source-revalidation")
            require(validate_source(root, source) == tree, "来源 tree 已变化")
            record(phase="public-revalidation")
            public_preflight(public, remote, base, branch, api, authenticated_env)
            record("push-requested", "branch-push")
            git(public, "push", "--quiet", remote, candidate + ":refs/heads/" + branch,
                env=authenticated_env)
            record(phase="branch-readback")
            pushed = git(public, "ls-remote", "--heads", remote, "refs/heads/" + branch,
                         env=authenticated_env).split()
            require(pushed and pushed[0] == candidate, "推送结果未核实；请回读远端分支")
            record("branch-pushed", "public-base-readback")
            require(git(public, "ls-remote", "--heads", remote, "refs/heads/main",
                        env=authenticated_env).split()[0] == base, "公开 main 已前进；保留审计分支，停止创建 PR")
            record("pr-requested", "pr-create")
            pr = api.create_pr(branch, source, tree, pipeline)
            record(phase="pr-readback")
            require(isinstance(pr, dict) and pr.get("state") == "open" and
                    pr.get("head", {}).get("sha") == candidate and
                    pr.get("base", {}).get("sha") == base and
                    pr.get("user", {}).get("type") == "Bot" and
                    pr.get("auto_merge") is None and
                    isinstance(pr.get("html_url"), str) and
                    pr["html_url"].startswith("https://github.com/" + REPOSITORY + "/pull/"),
                    "PR 身份或结果不符合迁移契约；请回读远端 PR")
            mapping["pullRequestUrl"] = pr["html_url"]
            record("pr-created-awaiting-review")
            return mapping
    except Exception as error:
        # 不序列化异常原文；仅记录 Git 包装器生成的固定分类或通用失败标记。
        mapping["failure"] = (error.diagnostic if isinstance(error, BootstrapError) and
                              error.diagnostic else {"category": "operation-failed"})
        record("failed-" + mapping["status"])
        raise


def main():
    root = Path(__file__).resolve().parents[2]
    try:
        result = bootstrap(root, dict(os.environ))
        print("一次性迁移：" + result["status"])
        if result["pullRequestUrl"]:
            print(result["pullRequestUrl"])
    except BootstrapError as error:
        raise SystemExit("一次性迁移未完成：" + str(error)) from None
    except (ValueError, OSError, subprocess.SubprocessError, IndexError):
        # 不输出原始异常中的命令环境或潜在凭据；详细阶段已写入无密钥审计记录。
        raise SystemExit("一次性迁移未完成；请检查来源、显式确认参数及无密钥审计记录，回读远端后处理") from None


if __name__ == "__main__":
    main()
