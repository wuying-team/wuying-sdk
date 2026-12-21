#!/usr/bin/env python3
"""Local Agent entry: one run URL, authenticated evidence, bounded recovery."""
from __future__ import annotations

import argparse
import base64
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import shutil
import tempfile
import time
from urllib.parse import urlsplit
import zipfile

import cicd_v2 as ci
import public_projection
import promotion_recovery as p

REPORT_FIELDS = {
    "schemaVersion", "requestedRunUrl", "promotionRunUrl", "internalCommit", "internalTree", "publicTree",
    "projectionPolicySha256", "excludedPathCount", "excludedFileCount", "certificationRunId",
    "certificationSha256", "certificationAttempt", "receiptSha256", "publicBase", "status", "message", "admissionRequest", "admissionRequestedAt",
    "admissionRunId", "previousAdmissionRunId", "publicCommit", "dispatchRequestedAt", "githubWorkflowRunId",
    "githubWorkflowUrl", "pullRequestUrl", "mergeCommit", "failedChecks",
}


def read_report(path):
    value = json.loads(path.read_bytes()) if path.is_file() else {}
    p.require(isinstance(value, dict), "恢复报告格式非法")
    return {key: item for key, item in value.items() if key in REPORT_FIELDS}


class Aone:
    def execute(self, *args):
        command = ["a1", "ci", *map(str, args), "--repo", p.INTERNAL_REPOSITORY, "-f", "json"]
        if shutil.which("at-cli"):
            command = ["at-cli", "exec", "skill", "a1", "--", *command]
        return p.run(command, env={**os.environ, "A1_NO_UPDATE_CHECK": "1"}).stdout

    def call(self, *args):
        data = self.execute(*args)
        try:
            return json.loads(data)
        except ValueError:
            raise p.RecoveryError("Aone 返回非法 JSON") from None

    def get(self, run_id):
        result = self.call("run", "get", run_id)
        p.require(result.get("id") == int(run_id) and result.get("isDeleted") is not True, "Aone run 身份不匹配")
        return result

    def pipeline(self, pipeline_id, path):
        value = self.call("pipeline", "get", pipeline_id)
        p.require(value.get("id") == pipeline_id and value.get("repo") == p.INTERNAL_REPOSITORY
                  and value.get("path") == path, "Aone 流水线不属于预期仓库入口")

    def download(self, run_id, name, destination):
        artifacts = self.call("artifact", "list", "--run", run_id)
        found = [item for item in artifacts if item.get("name") == name and item.get("run_id") == run_id]
        p.require(len(found) == 1, "缺少唯一的固定运行制品")
        self.execute("artifact", "download", name, "--run", run_id, "--output", destination)


def zip_member(path, name):
    with zipfile.ZipFile(path) as archive:
        found = [item for item in archive.infolist() if Path(item.filename).name == name
                 and not item.is_dir()]
        p.require(len(found) == 1 and found[0].file_size <= 2_000_000, "认证或凭证制品不唯一或过大")
        p.require(not Path(found[0].filename).is_absolute() and ".." not in Path(found[0].filename).parts,
                  "制品路径非法")
        return archive.read(found[0])


def job_statuses(run):
    jobs = run.get("jobs", [])
    names = [item.get("name") for item in jobs]
    p.require(len(names) == len(set(names)), "Aone Job 身份重复")
    p.require(all(item.get("pipelineRunId") == run["id"] for item in jobs), "Job 所属 run 不匹配")
    return {item["name"]: item.get("status") for item in jobs}


def actual_attempt(aone, run_id):
    attempts = aone.call("run", "attempts", run_id)
    ordered = sorted(attempts, key=lambda item: (item.get("startedAt", ""), item["id"]))
    attempt_ids = [item["id"] for item in ordered] or [int(run_id)]
    p.require(len(attempt_ids) == len(set(attempt_ids)) and int(run_id) in attempt_ids,
              "平台 attempt 记录不完整")
    return attempt_ids.index(int(run_id)) + 1


def resolve(aone, url):
    pipeline_id, requested_id = p.parse_run_url(url)
    aone.pipeline(pipeline_id, ".aoneci/promote-github.yml")
    requested = aone.get(requested_id)
    p.require(requested["pipelineId"] == pipeline_id, "链接中的 pipeline ID 与 run 不匹配")
    original = requested
    seen = set()
    # Aone retries have their own IDs and MANUAL triggerMode. Keep the first USED identity.
    while original.get("rerunInfo", {}).get("rerunFrom") not in (None, original["id"]):
        p.require(original["id"] not in seen and len(seen) < 10, "重跑来源链非法")
        seen.add(original["id"])
        previous = aone.get(original["rerunInfo"]["rerunFrom"])
        p.require(previous["pipelineId"] == pipeline_id and previous["revision"] == requested["revision"]
                  and previous.get("parent") == requested.get("parent"), "重跑记录的认证或提交发生变化")
        original = previous
    p.require(original.get("triggerMode") == "USED" and original.get("parentType") == "CI"
              and original.get("ref") == "refs/heads/master"
              and p.SHA.fullmatch(original.get("revision", "")), "原晋级运行不是 master Certification 的主动调用")
    parent = aone.get(original["parent"])
    aone.pipeline(parent["pipelineId"], ".aoneci/ci-certify.yml")
    p.require(parent.get("revision") == original["revision"] and parent.get("ref") == "refs/heads/master",
              "父认证与晋级来源不一致")
    canonical_url = url.rsplit("/", 1)[0] + "/" + str(original["id"])
    return {"requestedRunUrl": url, "promotionRunUrl": canonical_url, "run": original,
            "certification": parent, "internalCommit": original["revision"]}


def certification(aone, context, root):
    parent = context["certification"]
    with tempfile.TemporaryDirectory(prefix="promotion-cert-") as directory:
        archive = Path(directory) / "certification.zip"
        aone.download(parent["id"], "wuying-sdk-certification", archive)
        raw = zip_member(archive, "certification.json")
    cert = json.loads(raw)
    source = context["internalCommit"]
    tree = p.git(root, "rev-parse", source + "^{tree}")
    # The same verifier used in CI also enforces documentation baseline ancestry and expiry.
    old_root = ci.ROOT
    ci.ROOT = root
    try:
        ci.validate_certification(cert, source_commit=source, source_tree=tree, now=p.now(),
                                  toolchain_lock=root / ".ci/toolchains/toolchain-lock.json")
    finally:
        ci.ROOT = old_root
    p.require(cert["repository"] == p.INTERNAL_REPOSITORY
              and str(cert["pipeline"]["runId"]) == str(parent["id"]), "证书未绑定父认证 run")
    p.require(cert["pipeline"]["attempt"] == actual_attempt(aone, parent["id"]),
              "证书 attempt 与平台记录不匹配")
    statuses = job_statuses(parent)
    p.require(statuses.get("admission-gate") == statuses.get("certification") == "SUCCESS",
              "父运行准入或认证任务未通过")
    for task in cert["tasks"]:
        expected = "SUCCESS" if task["status"] == "passed" else "SKIPPED"
        p.require(statuses.get(task["task"]) == expected, "平台必需任务与证书状态不一致")
    if cert.get("scope", "full") == "full":
        p.require(statuses.get("java-sdk-check-11") == "SUCCESS", "Java 11 检查未通过")
    return cert, p.digest(raw)


def fetch_internal(root):
    remote = p.git(root, "remote", "get-url", "origin")
    parsed = urlsplit(remote)
    valid_url = (parsed.scheme in {"https", "ssh"}
                 and parsed.hostname in {"code.alibaba-inc.com", "gitlab.alibaba-inc.com"}
                 and parsed.path == "/ytz/wuying-sdk.git" and not parsed.query and not parsed.fragment)
    p.require(valid_url or remote == "git@gitlab.alibaba-inc.com:ytz/wuying-sdk.git", "本地 origin 不是目标内网仓库")
    args = ["fetch", "--quiet", "--no-tags"]
    if p.git(root, "rev-parse", "--is-shallow-repository") == "true":
        args += ["--unshallow"]
    # Preserve the user's existing internal Git credential provider/proxy. No candidate code is executed.
    p.run(["git", "-c", "core.hooksPath=/dev/null", "-C", root, *args,
           "origin", "refs/heads/master:refs/remotes/origin/master"],
          env={**os.environ, "GIT_TERMINAL_PROMPT": "0"})
    return p.git(root, "rev-parse", "origin/master")


def admit(aone, url, public_base, previous, admission_run_id, root=p.ROOT):
    own_run = aone.get(int(admission_run_id))
    aone.pipeline(own_run["pipelineId"], ".aoneci/promotion-admission.yml")
    p.require(own_run.get("params") == {"promotion_run_url": url, "expected_public_base": public_base,
                                       "previous_internal_commit": previous}, "准入参数与平台运行不匹配")
    p.require(os.environ.get("AONE_SOURCE_BRANCH") == "master"
              and own_run.get("ref") == "refs/heads/master"
              and own_run.get("revision") == p.git(root, "rev-parse", "HEAD") == fetch_internal(root),
              "准入只允许在当前 master 执行")
    context = resolve(aone, url)
    source = context["internalCommit"]
    p.require(source == p.git(root, "rev-parse", "origin/master"), "来源已不再是当前 master；需要当前提交认证")
    cert, cert_hash = certification(aone, context, root)
    p.require(p.SHA.fullmatch(public_base or "") and p.SHA.fullmatch(previous or ""), "公开基线输入非法")
    p.git(root, "merge-base", "--is-ancestor", previous, source)
    projection = public_projection.project(root, source, source)
    old_projection = public_projection.project(root, previous, previous)
    public_key = root / "ci/promotion-recovery-public.pem"
    p.check_public_key(public_key)
    issued = p.now()
    receipt = {"schemaVersion": 1, "purpose": "wuying-sdk-promotion",
               "keyId": p.digest(public_key.read_bytes()), "targetRepository": p.REPOSITORY,
               "targetBranch": "main", "promotionRunUrl": context["promotionRunUrl"],
               "certificationRunId": context["certification"]["id"],
               "certificationAttempt": cert["pipeline"]["attempt"], "certificationSha256": cert_hash,
               **{key: projection[key] for key in ("internalCommit", "internalTree", "publicTree",
                  "projectionPolicySha256", "excludedPathCount", "excludedFileCount")},
               "publicBase": public_base, "previousInternalCommit": previous,
               "previousPublicTree": old_projection["publicTree"],
               "sourceEpoch": int(p.git(root, "show", "-s", "--format=%ct", source)),
               "issuedAt": p.stamp(issued), "certificationExpiresAt": cert["expiresAt"],
               "expiresAt": p.stamp(min(issued + timedelta(minutes=30), p.parse_time(cert["expiresAt"]))),
               "admissionRunId": int(admission_run_id)}
    key = os.environ.get("WUYING_PROMOTION_SIGNING_PRIVATE_KEY", "")
    p.require(key, "尚未配置受保护的晋级签名密钥")
    signature = p.sign_receipt(receipt, key, public_key)
    return receipt, signature


def github_checkout(directory):
    p.git(directory, "init", "--quiet")
    p.git(directory, "remote", "add", "origin", "https://github.com/" + p.REPOSITORY + ".git")
    p.git(directory, "fetch", "--quiet", "--no-tags", "origin", "refs/heads/main:refs/remotes/origin/main")
    return p.git(directory, "rev-parse", "origin/main")


def prepare_candidate(root, directory, receipt):
    snapshot = directory / "snapshot"
    projection = public_projection.project(root, receipt["internalCommit"], receipt["internalCommit"], snapshot)
    p.require(all(projection[key] == receipt[key] for key in projection if key != "schemaVersion"), "本地公开投影与凭证不一致")
    p.git(directory, "read-tree", "--empty")
    p.git(directory, "--work-tree=" + str(snapshot), "add", "--force", "--all")
    p.require(p.git(directory, "write-tree") == receipt["publicTree"], "本地候选 tree 不匹配")
    return p.candidate_commit(directory, receipt)


def write_report(root, requested_id, value):
    path = root / ".ci-results/promotion-recovery" / str(requested_id) / "report.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(p.canonical(value))
    return value


def request_admission(aone, context, base, previous, state, save):
    pipelines = aone.call("pipeline", "list")
    found = [item for item in pipelines if item.get("path") == ".aoneci/promotion-admission.yml"
             and item.get("status") == "NORMAL" and item.get("repo") == p.INTERNAL_REPOSITORY]
    p.require(len(found) == 1, "尚未配置唯一可用的内网晋级准入流水线")
    params = {"promotion_run_url": context["promotionRunUrl"], "expected_public_base": base,
              "previous_internal_commit": previous}
    if state.get("admissionRunId"):
        prior = aone.get(state["admissionRunId"])
        finished = prior.get("completedAt")
        stale = finished and datetime.fromisoformat(finished.replace("Z", "+00:00")) < p.now() - timedelta(minutes=25)
        if prior.get("isFinished") and (prior.get("isFailure") or stale):
            state["previousAdmissionRunId"] = state.pop("admissionRunId")
            state.pop("admissionRequest", None)
    # Persist intention before sending. Ambiguous responses are resolved by authoritative list/get.
    pending = state.get("admissionRequest")
    if pending and pending != params:
        state.pop("admissionRunId", None)
        state.pop("admissionRequest", None)
    if not state.get("admissionRequest"):
        state["admissionRequest"] = params
        state["admissionRequestedAt"] = p.stamp(p.now())
        save()
        try:
            response = aone.call("pipeline", "run", found[0]["id"], "--branch", "master",
                                 *[arg for key, value in params.items() for arg in ("--param", key + "=" + value)])
            if isinstance(response, dict) and type(response.get("id")) is int:
                state["admissionRunId"] = response["id"]
                save()
        except p.RecoveryError:
            pass
    if not state.get("admissionRunId"):
        matches = []
        for page in range(1, 21):
            rows = aone.call("run", "list", "--pipeline", found[0]["id"], "--commit", context["internalCommit"],
                             "--with-params", "--per-page", "100", "--page", page)
            if isinstance(rows, dict):
                rows = rows.get("list", [])
            matches += [row for row in rows if row.get("params") == params
                        and row.get("startedAt") and datetime.fromisoformat(row["startedAt"].replace("Z", "+00:00"))
                        >= p.parse_time(state["admissionRequestedAt"])]
            if len(rows) < 100:
                break
        p.require(len(matches) == 1, "准入请求结果未确认；保留记录，禁止重复触发，请回读平台运行")
        state["admissionRunId"] = matches[0]["id"]
        save()
    deadline = time.monotonic() + 900
    while True:
        admission = aone.get(state["admissionRunId"])
        p.require(admission["pipelineId"] == found[0]["id"] and admission["revision"] == context["internalCommit"]
                  and admission.get("params") == params, "准入运行来源或参数不一致")
        if admission.get("isFinished"):
            p.require(admission.get("isFailure") is False, "内网准入任务未通过，请查看对应 run")
            break
        p.require(time.monotonic() < deadline, "内网准入仍在运行；下次继续回读同一运行")
        time.sleep(10)
    with tempfile.TemporaryDirectory(prefix="promotion-admission-") as directory:
        path = Path(directory) / "admission.zip"
        aone.download(admission["id"], "github-promotion-admission", path)
        return json.loads(zip_member(path, "receipt.json")), zip_member(path, "receipt.sig")


def trigger_github(api, receipt, signature, candidate, mode):
    payload = {"candidate_sha": candidate, "candidate_ref": p.staging_branch(receipt),
               "receipt": base64.b64encode(p.canonical(receipt)).decode(),
               "signature": base64.b64encode(signature).decode()}
    if mode == "ci":
        api.repo("POST", "/dispatches", {"event_type": "wuying-sdk-promotion", "client_payload": payload})
    else:
        api.repo("POST", "/actions/workflows/promote.yml/dispatches", {"ref": "main", "inputs": payload})


def checks_failed(api, pr):
    response = api.repo("GET", "/commits/" + pr["head"]["sha"] + "/check-runs?per_page=100")
    p.require(response.get("total_count", 0) <= 100, "检查分页不完整")
    return [item.get("name") for item in response.get("check_runs", [])
            if item.get("conclusion") in {"failure", "cancelled", "timed_out", "action_required", "startup_failure"}]


def workflow_runs(api, receipt):
    matches = []
    for page in range(1, 21):
        response = api.repo("GET", "/actions/workflows/promote.yml/runs?per_page=100&page=" + str(page))
        rows = response.get("workflow_runs", [])
        matches += [row for row in rows if row.get("display_title") == "Promote " + p.staging_branch(receipt)
                    and row.get("head_branch") == "main"
                    and row.get("event") in {"workflow_dispatch", "repository_dispatch"}]
        if len(rows) < 100:
            return sorted(matches, key=lambda item: item["id"], reverse=True)
    raise p.RecoveryError("工作流回读分页超过上限，停止重放请求")


def recover(command, url, *, root=p.ROOT, aone=None, api=None, mode="local", wait_seconds=3600):
    aone, api = aone or Aone(), api or p.GitHub()
    _, requested_id = p.parse_run_url(url)
    report_path = root / ".ci-results/promotion-recovery" / str(requested_id) / "report.json"
    state = read_report(report_path)
    context = resolve(aone, url)
    source = context["internalCommit"]
    if p.run(["git", "-C", root, "cat-file", "-e", source + "^{commit}"], allow_failure=True).returncode:
        fetch_internal(root)
    if mode == "ci":
        p.require(source == os.environ.get("SOURCE_SHA") == os.environ.get("EXPECTED_SOURCE_SHA")
                  == p.git(root, "rev-parse", "HEAD") and context["run"]["id"] == requested_id,
                  "自动传输运行或源码与固定 CI 上下文不匹配")
    state.update({"schemaVersion": 1, "requestedRunUrl": url, "promotionRunUrl": context["promotionRunUrl"],
                  "internalCommit": source, "certificationRunId": context["certification"]["id"]})
    save = lambda: write_report(root, requested_id, state)
    pulls = api.pulls()
    branch = "promote/" + source[:12] + "-" + str(context["run"]["id"])
    matches = [pr for pr in pulls if pr.get("head", {}).get("ref") == branch
               and pr.get("head", {}).get("repo", {}).get("full_name") == p.REPOSITORY]
    p.require(len(matches) <= 1, "同一晋级存在多个 PR")
    if command == "status":
        state["status"] = "awaiting-checks" if matches else "not-submitted"
    with tempfile.TemporaryDirectory(prefix="wuying-promotion-recovery-") as temporary:
        directory = Path(temporary)
        base = github_checkout(directory)
        previous = p.previous_internal(directory, base)
        # Read-only completed-result verification precedes freshness requirements.
        if matches:
            pr = matches[0]
            candidate = pr["head"]["sha"]
            p.git(directory, "fetch", "--quiet", "origin", candidate)
            text = p.git(directory, "show", "-s", "--format=%B", candidate)
            projection = public_projection.project(root, source, source)
            receipt = {**projection, "promotionRunUrl": context["promotionRunUrl"], "publicBase": pr["base"]["sha"]}
            expected_base = p.git(directory, "show", "-s", "--format=%P", candidate)
            p.require(p.SHA.fullmatch(expected_base), "历史候选父提交非法")
            receipt["publicBase"] = expected_base
            p.require(text == p.message(receipt).strip(), "已合并 PR 的审计标记不匹配")
            p.exact_pr(pulls, receipt, candidate)
            p.require(p.git(directory, "rev-parse", candidate + "^{tree}") == receipt["publicTree"], "已有 PR 的实际 tree 不匹配")
            if pr.get("merged_at"):
                state.update(p.confirm_merged(api, pr, receipt, candidate))
                save()
                return state
            p.require(pr.get("state") == "open", "原 PR 已关闭且未合并，需要维护者处理")
            failed = checks_failed(api, pr) if mode == "local" else []
            if failed:
                state.update(status="failed-checks", failedChecks=failed, pullRequestUrl=pr["html_url"])
                save()
                return state
            if (pr.get("auto_merge") or {}).get("merge_method") == "merge":
                deadline = time.monotonic() + (wait_seconds if command == "resume" and mode == "local" else 0)
                while True:
                    state.update(status="awaiting-checks", pullRequestUrl=pr["html_url"])
                    save()
                    if time.monotonic() >= deadline:
                        return state
                    time.sleep(15)
                    pr = p.exact_pr(api.pulls(), receipt, candidate)
                    p.require(pr and pr.get("state") in {"open", "closed"}, "已有 PR 回读未确认")
                    if pr.get("merged_at"):
                        state.update(p.confirm_merged(api, pr, receipt, candidate))
                        save()
                        return state
                    p.require(pr.get("state") == "open", "原 PR 已关闭且未合并")
                    failed = checks_failed(api, pr)
                    if failed:
                        state.update(status="failed-checks", failedChecks=failed)
                        save()
                        return state
        if command == "status":
            if matches:
                state["pullRequestUrl"] = matches[0]["html_url"]
                failed = checks_failed(api, matches[0])
                if failed:
                    state.update(status="failed-checks", failedChecks=failed)
            save()
            return state
        tip = fetch_internal(root)
        p.require(source == tip, "来源已不再是当前 master；需要当前提交认证")
        cert, cert_hash = certification(aone, context, root)
        projection = public_projection.project(root, source, source)
        p.git(root, "merge-base", "--is-ancestor", previous, source)
        old = public_projection.project(root, previous, previous)
        p.require(p.git(directory, "rev-parse", base + "^{tree}") == old["publicTree"], "公开 main 存在投影之外的额外变更")
        if projection["publicTree"] == old["publicTree"]:
            state.update(status="no-op", publicBase=base)
            save()
            return state
        state.update(projection, status="eligible", certificationSha256=cert_hash,
                     certificationAttempt=cert["pipeline"]["attempt"], publicBase=base)
        save()
        if command == "inspect":
            return state
        p.check_public_key(root / "ci/promotion-recovery-public.pem")
        if mode == "local":
            backend = api.repo("GET", "/actions/variables/PROMOTION_BACKEND")
            p.require(backend.get("value") == "github", "GitHub 统一晋级入口尚未启用")
        receipt, signature = request_admission(aone, context, base, previous, state, save)
        p.verify_receipt(receipt, signature, root / "ci/promotion-recovery-public.pem")
        p.require(receipt["internalCommit"] == source and receipt["promotionRunUrl"] == context["promotionRunUrl"]
                  and receipt["publicBase"] == base and receipt["certificationSha256"] == cert_hash,
                  "准入凭证未绑定本次恢复")
        candidate = prepare_candidate(root, directory, receipt)
        staging = p.staging_branch(receipt)
        remote = api.branch_sha(staging)
        p.require(remote in {None, candidate}, "暂存分支冲突")
        p.require(fetch_internal(root) == source and api.branch_sha("main") == base, "写入前内外基线已变化")
        if remote is None:
            try:
                p.git(directory, "push", "--quiet", "--no-force", "origin", candidate + ":refs/heads/" + staging)
            except p.RecoveryError:
                pass
            p.require(api.branch_sha(staging) == candidate, "候选上传未确认；保留原对象，禁止盲目重推")
        state.update(publicCommit=candidate, admissionRunId=receipt["admissionRunId"], status="dispatch-requested",
                     receiptSha256=p.digest(p.canonical(receipt)))
        save()
        executions = workflow_runs(api, receipt) if mode == "local" else []
        active = [row for row in executions if row.get("status") != "completed"]
        if state.get("dispatchRequestedAt") and not active:
            confirmed = [row for row in executions if datetime.fromisoformat(row["created_at"].replace("Z", "+00:00"))
                         >= p.parse_time(state["dispatchRequestedAt"])]
            p.require(confirmed, "上次 dispatch 状态无法确认；停止重放，请回读 GitHub 工作流")
            p.require(all(row.get("conclusion") in {"failure", "cancelled", "timed_out"} for row in confirmed),
                      "已有工作流执行结果需要核实；停止重复 dispatch")
        if not active:
            state["dispatchRequestedAt"] = p.stamp(p.now())
            save()
            try:
                trigger_github(api, receipt, signature, candidate, mode)
            except p.RecoveryError:
                # The request may have reached GitHub; only authoritative reads follow.
                pass
        deadline = time.monotonic() + wait_seconds
        while True:
            pr = p.exact_pr(api.pulls(), receipt, candidate)
            if pr:
                state.update(pullRequestUrl=pr["html_url"], status="awaiting-checks")
                if pr.get("merged_at"):
                    state.update(p.confirm_merged(api, pr, receipt, candidate))
                    save()
                    return state
                p.require(pr.get("state") == "open", "原 PR 已关闭且未合并")
                failed = checks_failed(api, pr) if mode == "local" else []
                if failed:
                    state.update(status="failed-checks", failedChecks=failed)
                    save()
                    return state
                if mode == "ci" and (pr.get("auto_merge") or {}).get("merge_method") == "merge":
                    save()
                    return state
            if mode == "local":
                executions = workflow_runs(api, receipt)
                if executions:
                    execution = executions[0]
                    state.update(githubWorkflowRunId=execution["id"], githubWorkflowUrl=execution["html_url"])
                    if not pr and execution.get("status") == "completed":
                        state["status"] = "needs-attention"
                        save()
                        return state
            save()
            if time.monotonic() >= deadline:
                state["status"] = "awaiting-checks" if pr else "needs-attention"
                save()
                return state
            time.sleep(15)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("inspect", "resume", "status", "transport-ci"):
        sub = commands.add_parser(name)
        sub.add_argument("--run-url", required=True)
    sub = commands.add_parser("admit")
    sub.add_argument("--run-url", required=True)
    sub.add_argument("--public-base", required=True)
    sub.add_argument("--previous-internal", required=True)
    sub = commands.add_parser("certification-attempt")
    sub.add_argument("--run-id", type=int, required=True)
    args = parser.parse_args()
    try:
        if args.command == "certification-attempt":
            print(actual_attempt(Aone(), args.run_id))
            return
        if args.command == "admit":
            receipt, signature = admit(Aone(), args.run_url, args.public_base, args.previous_internal,
                                       os.environ.get("AONE_PIPELINE_RUN_ID"))
            output = p.ROOT / ".ci-results/promotion-admission"
            output.mkdir(parents=True, exist_ok=True)
            (output / "receipt.json").write_bytes(p.canonical(receipt))
            (output / "receipt.sig").write_bytes(signature)
            value = {"status": "admitted", "admissionRunId": receipt["admissionRunId"]}
        else:
            mode = "ci" if args.command == "transport-ci" else "local"
            if mode == "ci":
                _, run_id = p.parse_run_url(args.run_url)
                p.require(os.environ.get("AONE_TRIGGER_MODE") == "USED"
                          and os.environ.get("AONE_PIPELINE_RUN_ID") == str(run_id)
                          and os.environ.get("PROMOTION_BACKEND") == "github"
                          and os.environ.get("SOURCE_BRANCH") == "master"
                          and os.environ.get("GITHUB_REPOSITORY") == p.REPOSITORY,
                          "自动传输入口仅接受固定 master USED 上下文")
                p.require(os.environ.get("SOURCE_SHA") == os.environ.get("EXPECTED_SOURCE_SHA")
                          == p.git(p.ROOT, "rev-parse", "HEAD"), "自动传输源码与检出不匹配")
                from bootstrap_github import installation_token
                os.environ["GH_TOKEN"] = installation_token(os.environ, permissions={
                    "contents": "write", "pull_requests": "read", "workflows": "write"})
            value = recover("resume" if mode == "ci" else args.command, args.run_url, mode=mode)
        if args.command == "transport-ci":
            mapping = p.ROOT / ".ci-results/promotion/mapping.json"
            mapping.parent.mkdir(parents=True, exist_ok=True)
            mapping.write_bytes(p.canonical({**value, "schemaVersion": 2, "dryRun": False,
                "publicBranch": "promote/" + value["internalCommit"][:12] + "-" + value["promotionRunUrl"].rsplit("/", 1)[1],
                "pipelineUrl": value["promotionRunUrl"], "runId": value["promotionRunUrl"].rsplit("/", 1)[1],
                "triggerMode": "USED", "agentTaskApproved": False, "expectedSourceSha": value["internalCommit"]}))
        print(json.dumps(value, ensure_ascii=False))
        if value["status"] in {"needs-attention", "failed-checks"}:
            raise SystemExit(1)
    except (p.RecoveryError, ci.ContractError, public_projection.ProjectionError, ValueError, KeyError,
            zipfile.BadZipFile, TypeError) as error:
        # Only our fixed diagnostics are displayed; parser and remote error text can contain data.
        message = str(error) if isinstance(error, p.RecoveryError) else "恢复证据不完整或验证失败"
        report = {"status": "blocked", "message": message}
        if getattr(args, "run_url", None) and p.RUN_URL.fullmatch(args.run_url):
            _, requested_id = p.parse_run_url(args.run_url)
            path = p.ROOT / ".ci-results/promotion-recovery" / str(requested_id) / "report.json"
            if path.is_file():
                try:
                    report = {**read_report(path), **report}
                except ValueError:
                    pass
            write_report(p.ROOT, requested_id, report)
        if args.command == "transport-ci":
            path = p.ROOT / ".ci-results/promotion/mapping.json"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(p.canonical(report))
        print(json.dumps(report, ensure_ascii=False))
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
