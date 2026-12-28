#!/usr/bin/env python3
"""Shared, offline-verifiable promotion contracts. Never execute candidate code."""
from __future__ import annotations

import base64
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time

import promotion_project as project

ROOT = Path(__file__).resolve().parents[2]
REPOSITORY = project.REPOSITORY
INTERNAL_REPOSITORY = project.INTERNAL_REPOSITORY
SHARED_ACTOR = "wuying-team-publisher[bot]"
MAINTENANCE_ACTOR = project.MAINTENANCE_ACTOR
PUBLIC_KEY = ROOT / "ci/promotion-recovery-public.pem"
RUN_PREFIX = "https://code.alibaba-inc.com/" + INTERNAL_REPOSITORY + "/ci/pipelines/"
RUN_URL = re.compile(re.escape(RUN_PREFIX) + r"([1-9][0-9]*)/runs/([1-9][0-9]*)")
SHA = re.compile(r"(?!0{40}$)[0-9a-f]{40}")
HASH = re.compile(r"[0-9a-f]{64}")
RECEIPT_FIELDS = {
    "schemaVersion", "purpose", "keyId", "targetRepository", "targetBranch", "promotionActor",
    "promotionRunUrl", "certificationRunId", "certificationAttempt", "certificationSha256",
    "internalCommit", "internalTree", "publicTree", "projectionPolicySha256",
    "excludedPathCount", "excludedFileCount", "publicBase", "previousInternalCommit",
    "previousPublicTree", "sourceEpoch", "issuedAt", "expiresAt", "certificationExpiresAt",
    "admissionRunId",
}


class RecoveryError(ValueError):
    """Only fixed diagnostic text, never external command output or credentials."""


def require(condition, message):
    if not condition:
        raise RecoveryError(message)


def canonical(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def now():
    return datetime.now(timezone.utc).replace(microsecond=0)


def stamp(value):
    return value.isoformat().replace("+00:00", "Z")


def parse_time(value):
    require(isinstance(value, str) and value.endswith("Z"), "凭证时间格式非法")
    try:
        result = datetime.fromisoformat(value[:-1] + "+00:00")
    except ValueError:
        raise RecoveryError("凭证时间格式非法") from None
    return result


def github_network_error(text):
    return bool(re.search(r"GITHUB_TRANSPORT_UNAVAILABLE|(?:api\.)?github\.com[^\n]{0,160}"
                          r"(?:timed out|timeout|connection reset|connection refused|unreachable|could not connect)"
                          r"|(?:failed to connect to|could not resolve host:|could not resolve|dial tcp: lookup) (?:api\.)?github\.com\b",
                          text, re.IGNORECASE))


def run(args, *, cwd=None, data=None, env=None, allow_failure=False, timeout=300):
    try:
        result = subprocess.run(list(map(str, args)), cwd=cwd, input=data,
                                capture_output=True, env=env, timeout=timeout)
    except subprocess.TimeoutExpired:
        if args[0] == "gh" or ("fetch" in args and "refs/heads/main:refs/remotes/origin/main" in args):
            raise RecoveryError("GITHUB_TRANSPORT_UNAVAILABLE：连接 GitHub 超时，请回读状态") from None
        if allow_failure:
            return subprocess.CompletedProcess(args, 124, stdout=b"", stderr=b"")
        raise RecoveryError("外部命令超时；请核对网络并回读状态") from None
    except OSError:
        raise RecoveryError("外部命令不可用或超时；请核对工具、登录与网络，再回读状态") from None
    if not allow_failure:
        if result.returncode and args[0] == "git" and github_network_error(result.stderr.decode(errors="replace")):
            raise RecoveryError("GITHUB_TRANSPORT_UNAVAILABLE：GitHub 连接失败，请回读状态")
        require(result.returncode == 0, "外部操作失败；请核对权限与网络，写入结果必须回读")
    return result


def git(root, *args, **kwargs):
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GIT_CONFIG_NOSYSTEM": "1",
           "GIT_CONFIG_GLOBAL": os.devnull}
    if args and args[0] in {"fetch", "push", "ls-remote"}:
        # Network operations preserve user proxy configuration; object creation stays isolated.
        env.pop("GIT_CONFIG_GLOBAL", None)
        env.pop("GIT_CONFIG_NOSYSTEM", None)
        env.update(GIT_HTTP_LOW_SPEED_LIMIT="1", GIT_HTTP_LOW_SPEED_TIME="60")
        kwargs.setdefault("timeout", 90)
    env.update(kwargs.pop("env", {}))
    return run(["git", "-c", "core.hooksPath=/dev/null", "-c", "credential.helper=",
                "-c", "credential.https://github.com.helper=!gh auth git-credential", "-C", root, *args],
               env=env, **kwargs).stdout.decode().strip()


def check_release_window(root, previous, source):
    # GitHub detects requests across the whole projection, but Release CR authorizes only its merge commit.
    if previous == source:
        return
    prior = git(root, 'diff', '--name-only', '--no-renames', previous, source + '^1', '--', 'releases')
    for path in prior.splitlines():
        require(not re.fullmatch(r'releases/(?:\d{8}\.\d+|reauthorizations/\d{8}\.[1-9]\d*/[a-f0-9]{40})\.json', path),
                '累计变更包含非当前提交的发布申请，请先核对 Release CR 并重新取得对应来源的授权')


def validate_project():
    # A checkout is bound to one pair. Neither the URL nor a dispatch can select a project.
    require(re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:/[A-Za-z0-9_-][A-Za-z0-9_.-]*)+", INTERNAL_REPOSITORY)
            and re.fullmatch(r"wuying-team/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}", REPOSITORY),
            "晋级配置须绑定单个内网仓库和 wuying-team 目标仓库")
    require(MAINTENANCE_ACTOR is None or (MAINTENANCE_ACTOR != SHARED_ACTOR
            and re.fullmatch(r"[a-z0-9][a-z0-9-]*\[bot\]", MAINTENANCE_ACTOR)), "专用维护身份配置非法")


def validate_actor(actor):
    require(isinstance(actor, str) and actor in (SHARED_ACTOR, MAINTENANCE_ACTOR),
            "晋级 Bot 未配置或不在本仓允许名单中")
    return actor


def workflows_changed(repo, before, after):
    # Only verified public Git objects determine scope, never event flags or the worktree.
    # Disable rename detection so moving a file out of the directory counts as a deletion.
    return bool(git(repo, "diff", "--name-only", "--no-ext-diff", "--no-renames", "--ignore-submodules=none",
                    before, after, "--", ".github/workflows/", env={"GIT_ICASE_PATHSPECS": "0"}))


def parse_run_url(url):
    validate_project()
    match = RUN_URL.fullmatch(url or "")
    require(match is not None, "只接受本项目完整的 Aone CI run 链接")
    return tuple(map(int, match.groups()))


def identity(receipt):
    _, run_id = parse_run_url(receipt["promotionRunUrl"])
    return receipt["internalCommit"][:12] + "-" + str(run_id)


def promotion_branch(receipt, candidate):
    if validate_actor(receipt["promotionActor"]) == SHARED_ACTOR:
        require(SHA.fullmatch(candidate or ""), "共享晋级分支必须绑定完整候选 SHA")
        return "promote/" + candidate
    return "promote/" + identity(receipt)


def staging_branch(receipt):
    return "promotion-recovery/" + identity(receipt)


def validate_receipt(value, *, at=None):
    require(isinstance(value, dict) and set(value) == RECEIPT_FIELDS, "凭证字段集合非法")
    require(type(value["schemaVersion"]) is int and value["schemaVersion"] == 2 and value["purpose"] == project.DISPATCH_EVENT,
            "凭证用途或版本非法")
    validate_actor(value["promotionActor"])
    require(value["targetRepository"] == REPOSITORY and value["targetBranch"] == "main", "凭证目标非法")
    parse_run_url(value["promotionRunUrl"])
    for field in ("internalCommit", "internalTree", "publicTree", "publicBase",
                  "previousInternalCommit", "previousPublicTree"):
        require(isinstance(value[field], str) and SHA.fullmatch(value[field]), "凭证提交或 tree 非法")
    for field in ("keyId", "certificationSha256", "projectionPolicySha256"):
        require(isinstance(value[field], str) and HASH.fullmatch(value[field]), "凭证摘要非法")
    for field in ("certificationRunId", "certificationAttempt", "admissionRunId", "sourceEpoch"):
        require(type(value[field]) is int and value[field] > 0, "凭证运行身份非法")
    for field in ("excludedPathCount", "excludedFileCount"):
        require(type(value[field]) is int and value[field] >= 0, "凭证排除数量非法")
    issued, expires, cert_expires = map(parse_time, (value["issuedAt"], value["expiresAt"], value["certificationExpiresAt"]))
    require(issued < expires <= min(issued + timedelta(minutes=30), cert_expires), "凭证有效期非法")
    current = at or now()
    require(issued <= current + timedelta(seconds=60) and current <= expires, "凭证尚未生效或已过期")
    return value


def check_public_key(public_key):
    require(public_key.is_file() and not public_key.is_symlink(), "尚未配置受信的晋级验证公钥")
    result = run(["openssl", "rsa", "-pubin", "-in", public_key, "-text", "-noout"])
    bits = re.search(rb"\((\d+) bit\)", result.stdout)
    require(bits is not None and int(bits[1]) >= 3072, "晋级验证公钥必须为至少 3072 位 RSA")


def verify_receipt(value, signature, public_key=PUBLIC_KEY, *, at=None):
    validate_receipt(value, at=at)
    check_public_key(public_key)
    require(value["keyId"] == digest(public_key.read_bytes()), "凭证签名公钥不匹配")
    require(isinstance(signature, bytes) and 256 <= len(signature) <= 2048, "凭证签名长度非法")
    with tempfile.TemporaryDirectory(prefix="promotion-verify-") as directory:
        path = Path(directory)
        (path / "receipt.json").write_bytes(canonical(value))
        (path / "receipt.sig").write_bytes(signature)
        result = run(["openssl", "dgst", "-sha256", "-verify", public_key,
                      "-signature", path / "receipt.sig", path / "receipt.json"], allow_failure=True)
        require(result.returncode == 0, "晋级凭证签名验证失败")
    return value


def sign_receipt(value, private_key, public_key=PUBLIC_KEY):
    # Private key enters OpenSSL through stdin, never argv, a disk file or a report.
    validate_receipt(value)
    with tempfile.TemporaryDirectory(prefix="promotion-sign-") as directory:
        path = Path(directory) / "receipt.json"
        path.write_bytes(canonical(value))
        signature = run(["openssl", "dgst", "-sha256", "-sign", "/dev/stdin", path],
                        data=private_key.encode()).stdout
    verify_receipt(value, signature, public_key)
    return signature


def message(receipt):
    return "\n\n".join([
        "Promote internal snapshot " + receipt["internalCommit"][:12],
        "Internal-Commit: " + receipt["internalCommit"],
        "Internal-Tree: " + receipt["internalTree"], "Public-Tree: " + receipt["publicTree"],
        "Projection-Policy: sha256:" + receipt["projectionPolicySha256"],
        "Aone-Pipeline: " + receipt["promotionRunUrl"],
    ]) + "\n"


def pr_body(receipt):
    quote = chr(96)
    return ("Automated promotion of admitted internal commit {q}{internalCommit}{q}.\n\n"
            "Aone pipeline: {promotionRunUrl}\n\nInternal tree: {q}{internalTree}{q}\n\n"
            "Projected public tree: {q}{publicTree}{q}\n\nProjection policy: {q}sha256:{projectionPolicySha256}{q}. "
            "GitHub merges this PR only after every required machine check passes.").format(q=quote, **receipt)


def candidate_commit(directory, receipt):
    actor = validate_actor(receipt["promotionActor"])
    email = actor + "@users.noreply.github.com"
    env = {"GIT_AUTHOR_NAME": actor, "GIT_COMMITTER_NAME": actor,
           "GIT_AUTHOR_EMAIL": email, "GIT_COMMITTER_EMAIL": email,
           "GIT_AUTHOR_DATE": "@%s +0000" % receipt["sourceEpoch"],
           "GIT_COMMITTER_DATE": "@%s +0000" % receipt["sourceEpoch"]}
    return git(directory, "commit-tree", receipt["publicTree"], "-p", receipt["publicBase"],
               data=message(receipt).encode(), env=env)


def validate_candidate(directory, receipt, candidate):
    require(SHA.fullmatch(candidate or ""), "候选 SHA 非法")
    require(git(directory, "show", "-s", "--format=%P", candidate) == receipt["publicBase"], "候选父提交不匹配")
    require(git(directory, "rev-parse", candidate + "^{tree}") == receipt["publicTree"], "候选内容被修改")
    require(candidate_commit(directory, receipt) == candidate, "候选提交标记、身份或时间不匹配")


def previous_internal(directory, base):
    text = git(directory, "log", "-1", "-E", "--grep=^Internal-Commit: [0-9a-f]{40}$", "--format=%B", base)
    matches = re.findall(r"(?m)^Internal-Commit: ([0-9a-f]{40})$", text)
    require(len(matches) == 1, "公开 main 缺少唯一晋级来源记录")
    return matches[0]


class GitHub:
    """Use gh's existing credential provider; never read its credential files."""
    def request(self, method, path, payload=None):
        args = ["gh", "api", "--method", method, path,
                "-H", "Accept: application/vnd.github+json"]
        data = None
        if payload is not None:
            args += ["--input", "-"]
            data = canonical(payload)
        # Read-only calls may be retried. Mutations are sent exactly once here.
        for attempt in range(3 if method == "GET" else 1):
            result = run(args, data=data, allow_failure=True, timeout=30)
            if result.returncode == 0:
                try:
                    return json.loads(result.stdout) if result.stdout.strip() else None
                except ValueError:
                    raise RecoveryError("GitHub 返回非法 JSON") from None
            if attempt < (2 if method == "GET" else 0):
                time.sleep(2 ** attempt)
        if github_network_error(result.stderr.decode(errors="replace")):
            raise RecoveryError("GITHUB_TRANSPORT_UNAVAILABLE：GitHub API 连接失败，请回读状态")
        raise RecoveryError("GitHub 请求未确认；请回读精确对象，禁止盲目重放写入")

    def repo(self, method, suffix, payload=None):
        return self.request(method, "repos/" + REPOSITORY + suffix, payload)

    def branch_sha(self, branch):
        values = self.repo("GET", "/git/matching-refs/heads/" + branch)
        exact = [item for item in values if item.get("ref") == "refs/heads/" + branch]
        require(len(exact) <= 1, "分支身份不唯一")
        return exact[0]["object"]["sha"] if exact else None

    def pulls(self):
        values = []
        for page in range(1, 101):
            batch = self.repo("GET", "/pulls?state=all&base=main&per_page=100&page=" + str(page))
            require(isinstance(batch, list), "PR 列表不完整")
            values.extend(batch)
            if len(batch) < 100:
                return values
        raise RecoveryError("PR 分页超过回读上限")


def find_pr(pulls, receipt, branch=None):
    # Shared refs use the candidate hash, which is unknown before recovering the historical base.
    marker = "Aone pipeline: " + receipt["promotionRunUrl"]
    refs = {"promote/" + identity(receipt)}
    if branch:
        refs.add(branch)
    matches = [pr for pr in pulls if (pr["head"].get("repo") or {}).get("full_name") == REPOSITORY
               and (pr["head"]["ref"] in refs or marker in (pr.get("body") or "").splitlines())]
    require(len(matches) <= 1, "同一晋级存在多个 PR")
    return matches[0] if matches else None


def exact_pr(pulls, receipt, candidate):
    branch = promotion_branch(receipt, candidate)
    pr = find_pr(pulls, receipt, branch)
    if not pr:
        return None
    require(pr["head"]["ref"] == branch and pr.get("user", {}).get("login") == receipt["promotionActor"]
            and pr.get("user", {}).get("type") == "Bot"
            and pr.get("head", {}).get("sha") == candidate
            and pr.get("base", {}).get("ref") == "main"
            and pr.get("base", {}).get("repo", {}).get("full_name") == REPOSITORY
            and pr.get("body") == pr_body(receipt), "已有 PR 身份或内容冲突")
    return pr


def confirm_merged(api, pr, receipt, candidate):
    require(pr.get("merged_at") and SHA.fullmatch(pr.get("merge_commit_sha") or ""), "PR 尚未合并")
    merged = api.repo("GET", "/git/commits/" + pr["merge_commit_sha"])
    require([p["sha"] for p in merged["parents"]] == [receipt["publicBase"], candidate]
            and merged["tree"]["sha"] == receipt["publicTree"], "合并提交来源或内容不匹配")
    tip = api.branch_sha("main")
    comparison = api.repo("GET", "/compare/" + pr["merge_commit_sha"] + "..." + tip)
    require(comparison.get("status") in {"identical", "ahead"}, "合并提交不在公开 main 历史中")
    return {"status": "merged", "pullRequestUrl": pr["html_url"], "mergeCommit": pr["merge_commit_sha"]}


def write_promotion(api, receipt, candidate):
    """Called only by the trusted GitHub workflow after signature/candidate verification."""
    def base_check():
        validate_receipt(receipt)
        require(api.branch_sha("main") == receipt["publicBase"], "公开 main 已变化，停止写入")

    pulls = api.pulls()
    pr = exact_pr(pulls, receipt, candidate)
    if pr and pr.get("merged_at"):
        return confirm_merged(api, pr, receipt, candidate)
    require(not pr or pr.get("state") == "open", "原 PR 已关闭且未合并，需要维护者处理")
    require(not any(p.get("state") == "open" and p.get("head", {}).get("repo", {}).get("full_name") == REPOSITORY
                    and p.get("head", {}).get("ref", "").startswith("promote/")
                    and (not pr or p["number"] != pr["number"]) for p in pulls), "另一个晋级 PR 尚未完成")
    base_check()
    branch = promotion_branch(receipt, candidate)
    existing = api.branch_sha(branch)
    require(existing in {None, candidate}, "原晋级分支内容冲突")
    if existing is None:
        try:
            api.repo("POST", "/git/refs", {"ref": "refs/heads/" + branch, "sha": candidate})
        except RecoveryError:
            pass
        require(api.branch_sha(branch) == candidate, "分支写入未确认，停止；请回读后继续")
    base_check()
    if pr is None:
        try:
            api.repo("POST", "/pulls", {"title": "Promote internal snapshot " + receipt["internalCommit"][:12],
                                       "head": branch, "base": "main", "body": pr_body(receipt),
                                       "maintainer_can_modify": False})
        except RecoveryError:
            pass
        pr = exact_pr(api.pulls(), receipt, candidate)
        require(pr is not None, "PR 写入未确认，停止；请回读后继续")
    if pr.get("merged_at"):
        return confirm_merged(api, pr, receipt, candidate)
    require(pr.get("state") == "open" and pr["base"]["sha"] == receipt["publicBase"], "PR 基线或状态变化")
    base_check()
    if not pr.get("auto_merge"):
        try:
            api.request("POST", "graphql", {
                "query": "mutation($id:ID!,$head:GitObjectID!){enablePullRequestAutoMerge(input:{pullRequestId:$id,mergeMethod:MERGE,expectedHeadOid:$head}){pullRequest{number}}}",
                "variables": {"id": pr["node_id"], "head": candidate}})
        except RecoveryError:
            pass
        expected_node = pr["node_id"]
        pr = exact_pr(api.pulls(), receipt, candidate)
        require(pr and pr.get("node_id") == expected_node, "PR 回读缺失或身份变化")
    if pr.get("merged_at"):
        return confirm_merged(api, pr, receipt, candidate)
    require(pr.get("state") == "open" and pr["base"]["sha"] == receipt["publicBase"]
            and (pr.get("auto_merge") or {}).get("merge_method") == "merge", "自动合并请求未确认；请回读后继续")
    return {"status": "awaiting-checks", "pullRequestUrl": pr["html_url"], "publicCommit": candidate}


if __name__ == "__main__":
    # Legacy preflight and the protected writer must use the same reviewed, single-repo binding.
    import sys
    validate_project()
    if len(sys.argv) == 1:
        print(INTERNAL_REPOSITORY, REPOSITORY, SHARED_ACTOR, MAINTENANCE_ACTOR or "")
    else:
        previous, source = sys.argv[1:]
        try:
            check_release_window(ROOT, previous, source)
        except RecoveryError as error:
            raise SystemExit(str(error)) from None
