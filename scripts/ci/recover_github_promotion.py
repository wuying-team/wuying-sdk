#!/usr/bin/env python3
"""Discover one failed promotion; pin its Aone URL before any recovery write."""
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

import public_projection
import promotion_recovery as p

REPORT_FIELDS = {
    "schemaVersion", "requestedRunUrl", "promotionRunUrl", "internalCommit", "internalTree", "publicTree",
    "projectionPolicySha256", "excludedPathCount", "excludedFileCount", "parentRunId", "certificationRunId",
    "certificationSha256", "certificationAttempt", "receiptSha256", "publicBase", "status", "message", "admissionRequest", "admissionRequestedAt",
    "admissionRunId", "previousAdmissionRunId", "publicCommit", "dispatchRequestedAt", "githubWorkflowRunId",
    "githubWorkflowUrl", "pullRequestUrl", "mergeCommit", "failedChecks", "promotionActor", "publicBranch", "workflowsChanged",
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


def configured_pipeline(aone, path):
    found = []
    for page in range(1, 21):
        rows = aone.call("pipeline", "list", "--per-page", "100", "--page", page)
        if isinstance(rows, dict):
            rows = rows["list"]
        found.extend(row["id"] for row in rows if row.get("repo") == p.INTERNAL_REPOSITORY
                     and row.get("path") == path and row.get("status") == "NORMAL")
        if len(rows) < 100:
            break
    else:
        raise p.RecoveryError("无法完整回读本仓流水线列表")
    p.require(len(found) == 1 and type(found[0]) is int and found[0] > 0,
              "未找到唯一启用的本仓流水线：" + path)
    return found[0]


def discover(aone, root):
    """Read-only: never guess between independent promotions, even for the same SHA."""
    tip = fetch_internal(root)
    pipeline_id = configured_pipeline(aone, ".aoneci/promote-github.yml")
    rows = aone.call("run", "list", "--pipeline", pipeline_id, "--commit", tip,
                     "--per-page", "100", "--page", 1)
    if isinstance(rows, dict):
        rows = rows["list"]
    p.require(len(rows) < 100, "当前提交的晋级记录过多，请指定原始 run 链接")
    p.require(rows, "当前 master 暂无晋级记录，请核对认证进度或提供原始 run 链接")
    candidates = {}
    for row in rows:
        p.require(row.get("revision") == tip and row.get("pipelineId") == pipeline_id
                  and row.get("ref") == "refs/heads/master" and type(row.get("id")) is int,
                  "晋级列表与本仓当前 master 不匹配")
        p.require(row.get("isFinished") is True and row.get("status") == "FAILED",
                  "当前提交有进行中、已成功或非失败的晋级；请核对状态或提供原始 run 链接")
        url = f"{p.RUN_PREFIX}{pipeline_id}/runs/{row['id']}"
        if row.get("triggerMode") == "USED" and row.get("parentType") == "CI" and not row.get("rerunInfo"):
            # The selected run is authoritatively resolved below, not once per list row.
            candidates[url] = row["id"]
        else:
            context = resolve(aone, url)
            p.require(context["internalCommit"] == tip, "晋级来源与当前提交不匹配")
            candidates[context["promotionRunUrl"]] = context["run"]["id"]
    return sorted(candidates, key=candidates.get, reverse=True)


def resolve(aone, url):
    pipeline_id, requested_id = p.parse_run_url(url)
    aone.pipeline(pipeline_id, ".aoneci/promote-github.yml")
    requested = aone.get(requested_id)
    p.require(requested["pipelineId"] == pipeline_id, "链接中的 pipeline ID 与 run 不匹配")
    original = requested
    seen = set()
    # Aone retries have their own IDs and MANUAL triggerMode. Keep the first USED identity.
    while (original.get("rerunInfo") or {}).get("rerunFrom") not in (None, original["id"]):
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
    params = parent.get('params') or {}
    if parent['pipelineId'] == MASTER_CERTIFICATION_ID:
        aone.pipeline(parent['pipelineId'], MASTER_CERTIFICATION_PATH)
        approved = params.get('promote_to_github')
        p.require(parent.get('triggerMode') == 'MANUAL' and (approved is True or approved == 'true')
                  and params.get('expected_source_sha') == original['revision'],
                  '主干认证未明确授权本次固定提交晋级')
    else:
        aone.pipeline(parent['pipelineId'], '.aoneci/request-github-promotion.yml')
        p.require(p.project.authorized_request(parent.get('triggerMode'), original['revision'],
                                              params.get('expected_source_sha'), params.get('agent_task_approved', False)),
                  '父运行不是本次固定提交的显式晋级申请')
    p.require(parent.get("revision") == original["revision"] and parent.get("ref") == "refs/heads/master",
              "父认证与晋级来源不一致")
    canonical_url = url.rsplit("/", 1)[0] + "/" + str(original["id"])
    return {"requestedRunUrl": url, "promotionRunUrl": canonical_url, "run": original,
            "certification": parent, "internalCommit": original["revision"]}


def certification_bytes(aone, run_id):
    with tempfile.TemporaryDirectory(prefix="promotion-cert-") as directory:
        archive = Path(directory) / "certification.zip"
        aone.download(run_id, p.project.CERTIFICATION_ARTIFACT, archive)
        return zip_member(archive, "certification.json")


MASTER_CERTIFICATION_ID = 367038
MASTER_CERTIFICATION_PATH = '.aoneci/ci-certify.yml'
PROMOTION_PLAN_ARTIFACT = 'github-promotion-plan'
PROMOTION_PROOF_NAME = 'certification-verification.json'


def verify_master_certification(aone, run, pipeline_id, source, root):
    p.require(run.get('pipelineId') == pipeline_id and run.get('revision') == source
              and run.get('ref') == 'refs/heads/master' and run.get('status') == 'SUCCESS'
              and run.get('isFinished') is True and run.get('isFailure') is False
              and run.get('triggerMode') in ('PUSH', 'MANUAL'), '不是当前提交的成功主干认证')
    raw = certification_bytes(aone, run['id'])
    cert = json.loads(raw)
    issuer = cert['pipeline']
    p.require(cert.get('schemaVersion') == 3 and cert.get('scope') == 'full'
              and cert.get('repository') == p.INTERNAL_REPOSITORY and issuer.get('name') == 'ci-certify'
              and str(issuer.get('runId')) == str(run['id']), '缺少同提交、同运行签发的全量主干证书')
    p.require(type(issuer.get('attempt')) is int and issuer['attempt'] == actual_attempt(aone, run['id']),
              '主干证书 attempt 与平台记录不匹配')
    statuses = job_statuses(run)
    p.require(statuses.get('admission-gate') == statuses.get('certification') == 'SUCCESS',
              '主干准入或认证任务未通过')
    p.project.verify_certificate(cert, root=root, commit=source, tree=p.git(root, 'rev-parse', source + '^{tree}'),
                                 statuses=statuses, now=p.now())
    for task in cert['tasks']:
        p.require(statuses.get(task['task']) == ('SUCCESS' if task['status'] == 'passed' else 'SKIPPED'),
                  '平台必需任务与主干证书状态不一致')
    return cert, p.digest(raw)


def reuse_certification(aone, context, root):
    source = context['internalCommit']
    pipeline_id = configured_pipeline(aone, MASTER_CERTIFICATION_PATH)
    aone.pipeline(pipeline_id, MASTER_CERTIFICATION_PATH)
    rows = aone.call('run', 'list', '--pipeline', pipeline_id, '--commit', source,
                     '--status', 'SUCCESS', '--per-page', 20, '--page', 1)
    if isinstance(rows, dict):
        rows = rows['list']
    ids = [row.get('id') for row in rows]
    p.require(len(ids) <= 20 and all(type(i) is int and i > 0 for i in ids) and len(set(ids)) == len(ids),
              'Aone 主干认证列表身份异常')
    for run_id in sorted(ids, reverse=True):
        run = aone.get(run_id)
        try:
            cert, sha256 = verify_master_certification(aone, run, pipeline_id, source, root)
        except (ValueError, KeyError, OSError, TypeError, zipfile.BadZipFile):
            continue
        return {'schemaVersion': 1, 'valid': True, 'sha256': sha256, 'certification': cert,
                'promotionRunId': context['run']['id'], 'requestRunId': context['certification']['id'],
                'certificationRunId': run_id}
    raise p.RecoveryError('没有可复用的同提交全量认证；请核对只读权限，或在 367038 对当前 master 补跑全量认证后重新申请')


def certification(aone, context, root):
    parent = context['certification']
    if parent['pipelineId'] != MASTER_CERTIFICATION_ID and 'certification' not in job_statuses(parent):
        # Retries and recovery use only the pinned evidence uploaded by the original child.
        with tempfile.TemporaryDirectory(prefix='promotion-plan-') as directory:
            archive = Path(directory) / 'plan.zip'
            aone.download(context['run']['id'], PROMOTION_PLAN_ARTIFACT, archive)
            proof = json.loads(zip_member(archive, PROMOTION_PROOF_NAME))
        run_id = proof['certificationRunId']
        p.require(proof.get('schemaVersion') == 1 and proof.get('valid') is True
                  and proof.get('promotionRunId') == context['run']['id'] and proof.get('requestRunId') == parent['id']
                  and type(run_id) is int and run_id > 0, '复用证据未绑定原晋级申请')
        pipeline_id = configured_pipeline(aone, MASTER_CERTIFICATION_PATH)
        aone.pipeline(pipeline_id, MASTER_CERTIFICATION_PATH)
        cert, digest = verify_master_certification(aone, aone.get(run_id), pipeline_id, context['internalCommit'], root)
        p.require(proof.get('certification') == cert and proof.get('sha256') == digest, '原晋级使用的证书已变化')
        return cert, digest
    # Compatibility for in-flight and historical requests from before certificate reuse.
    raw = certification_bytes(aone, parent["id"])
    cert = json.loads(raw)
    source = context["internalCommit"]
    tree = p.git(root, "rev-parse", source + "^{tree}")
    p.require(cert["repository"] == p.INTERNAL_REPOSITORY, "证书未绑定本仓父认证 run")
    if parent['pipelineId'] == MASTER_CERTIFICATION_ID:
        import cicd_v2 as ci

        ci.require_manual_promotion(cert, parent['id'])
    else:
        p.require(cert['pipeline']['name'] == 'request-github-promotion' and cert.get('scope') == 'full',
                  '恢复仅接受显式晋级申请的全量认证')
    # Aone's retry-failed-jobs copies the successful certification into a new parent run.
    # Follow platform links only; a certificate must never select an arbitrary run to trust.
    issuer = parent
    seen = set()
    while str(cert["pipeline"]["runId"]) != str(issuer["id"]):
        seen.add(issuer["id"])
        prior = (issuer.get("rerunInfo") or {}).get("rerunFrom")
        p.require(type(prior) is int and prior > 0 and prior not in seen and len(seen) <= 10,
                  "证书未绑定本仓父认证 run 或其原始运行")
        issuer = aone.get(prior)
        p.require(issuer["pipelineId"] == parent["pipelineId"] and issuer["revision"] == source
                  and issuer.get("ref") == "refs/heads/master", "父认证重跑链的仓库入口、提交或分支不一致")
    statuses = job_statuses(parent)
    if issuer is not parent:
        p.require(certification_bytes(aone, issuer["id"]) == raw, "继承的认证制品与签发运行不一致")
        original = job_statuses(issuer)
        p.require({k: v for k, v in original.items() if k != "promote-github"} ==
                  {k: v for k, v in statuses.items() if k != "promote-github"}, "签发运行与父运行的认证任务状态不一致")
    p.require(type(cert["pipeline"]["attempt"]) is int and cert["pipeline"]["attempt"] == actual_attempt(aone, issuer["id"]),
              "证书 attempt 与平台记录不匹配")
    p.require(statuses.get("admission-gate") == statuses.get("certification") == "SUCCESS",
              "父运行准入或认证任务未通过")
    p.project.verify_certificate(cert, root=root, commit=source, tree=tree, statuses=statuses, now=p.now())
    for task in cert["tasks"]:
        expected = "SUCCESS" if task["status"] == "passed" else "SKIPPED"
        p.require(statuses.get(task["task"]) == expected, "平台必需任务与证书状态不一致")
    return cert, p.digest(raw)


def check_origin(root):
    p.validate_project()
    remote = p.git(root, "remote", "get-url", "origin")
    parsed = urlsplit(remote)
    hosts = ("code.alibaba-inc.com", "gitlab.alibaba-inc.com")
    paths = (p.INTERNAL_REPOSITORY, p.INTERNAL_REPOSITORY + ".git")
    valid_url = (parsed.scheme in {"https", "ssh"} and parsed.hostname in hosts
                 and parsed.path in ["/" + path for path in paths] and not parsed.query and not parsed.fragment)
    p.require(valid_url or any(remote == f"git@{host}:{path}" for host in hosts for path in paths),
              "本地 origin 不是目标内网仓库")


def fetch_internal(root):
    check_origin(root)
    args = ["fetch", "--quiet", "--no-tags"]
    if p.git(root, "rev-parse", "--is-shallow-repository") == "true":
        args += ["--unshallow"]
    # Preserve the user's existing internal Git credential provider/proxy. No candidate code is executed.
    p.run(["git", "-c", "core.hooksPath=/dev/null", "-C", root, *args,
           "origin", "refs/heads/master:refs/remotes/origin/master"],
          env={**os.environ, "GIT_TERMINAL_PROMPT": "0"})
    return p.git(root, "rev-parse", "origin/master")


def failed_transport(aone, run):
    jobs = job_statuses(run)
    failed = [name for name, status in jobs.items() if status == "FAILED"]
    p.require(run.get("isFinished") is True and run.get("status") == "FAILED"
              and jobs.get("promotion-plan") == "SUCCESS" and (failed == ["promotion-preflight"]
              or (failed == ["promote-github"] and jobs.get("promotion-preflight") == "SUCCESS")),
              "只恢复计划通过后、预检或正式传输失败的晋级运行")
    # Logs classify a connectivity failure only. Never take identities, SHAs or URLs from logs.
    result = aone.call("run", "log", run["id"], "--failed")
    job_id = next(job["id"] for job in run["jobs"] if job["name"] == failed[0])
    p.require(result["run"]["id"] == run["id"] and any(
        job["id"] == job_id and job["name"] == failed[0]
        and any(p.github_network_error(step["log"]) for step in job["steps"])
        for job in result["jobs"]), "没有确认 GitHub 连接故障，请先核对失败任务；不自动重试")


def ci_actor():
    p.require(os.environ.get("AONE_SOURCE_REPOSITORY") == p.INTERNAL_REPOSITORY
              and os.environ.get("PROMOTION_BACKEND") == "github", "Aone 仓库或晋级后端不匹配")
    return p.validate_actor(os.environ.get("PROMOTION_ACTOR"))


def local_actor(aone, api):
    def variable(name):
        try:
            return aone.call("variable", "get", name)["value"]
        except (p.RecoveryError, KeyError):
            raise p.RecoveryError("请维护者核对 Aone 变量及读取权限：" + name) from None

    p.require(variable("PROMOTION_BACKEND") == "github" and
              api.repo("GET", "/actions/variables/PROMOTION_BACKEND").get("value") == "github",
              "Aone 和 GitHub 尚未同时启用统一晋级入口")
    actor = p.validate_actor(variable(p.project.ACTOR_VARIABLE))
    p.require(api.repo("GET", "/actions/variables/" + p.project.ACTOR_VARIABLE).get("value") == actor,
              "Aone 与 GitHub 晋级身份不一致，停止写入")
    return actor


def admit(aone, url, public_base, previous, admission_run_id, root=p.ROOT):
    actor = ci_actor()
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
    run = context["run"]
    if run.get("isFinished"):
        failed_transport(aone, run)
    else:
        jobs = job_statuses(run)
        p.require(jobs.get("promotion-plan") == jobs.get("promotion-preflight") == "SUCCESS"
                  and jobs.get("promote-github") == "RUNNING", "自动准入必须来自正在传输的已预检晋级任务")
    cert, cert_hash = certification(aone, context, root)
    p.require(p.SHA.fullmatch(public_base or "") and p.SHA.fullmatch(previous or ""), "公开基线输入非法")
    p.git(root, "merge-base", "--is-ancestor", previous, source)
    p.check_release_window(root, previous, source)
    projection = public_projection.project(root, source, source)
    old_projection = public_projection.project(root, previous, previous)
    # The signed receipt binds both public trees. The trusted writer derives its own scope.
    public_key = root / "ci/promotion-recovery-public.pem"
    p.check_public_key(public_key)
    issued = p.now()
    receipt = {"schemaVersion": 2, "purpose": p.project.DISPATCH_EVENT, "promotionActor": actor,
               "keyId": p.digest(public_key.read_bytes()), "targetRepository": p.REPOSITORY,
               "targetBranch": "main", "promotionRunUrl": context["promotionRunUrl"],
               "certificationRunId": int(cert["pipeline"]["runId"]),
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


def transport_token(*, workflows_changed):
    from bootstrap_github import BootstrapError, installation_token
    permissions = {"contents": "write", "pull_requests": "read"}
    if workflows_changed:
        permissions["workflows"] = "write"
    try:
        return installation_token(os.environ, permissions=permissions)
    except BootstrapError as error:
        raise p.RecoveryError(str(error)) from None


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
    pipeline_id = configured_pipeline(aone, ".aoneci/promotion-admission.yml")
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
            response = aone.call("pipeline", "run", pipeline_id, "--branch", "master",
                                 *[arg for key, value in params.items() for arg in ("--param", key + "=" + value)])
            if isinstance(response, dict) and type(response.get("id")) is int:
                state["admissionRunId"] = response["id"]
                save()
        except p.RecoveryError:
            pass
    if not state.get("admissionRunId"):
        matches = []
        for page in range(1, 21):
            rows = aone.call("run", "list", "--pipeline", pipeline_id, "--commit", context["internalCommit"],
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
        p.require(admission["pipelineId"] == pipeline_id and admission["revision"] == context["internalCommit"]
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
        api.repo("POST", "/dispatches", {"event_type": p.project.DISPATCH_EVENT, "client_payload": payload})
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
                   "internalCommit": source, "parentRunId": context["certification"]["id"]})
    save = lambda: write_report(root, requested_id, state)
    state.pop("message", None)
    state.pop("failedChecks", None)
    pulls = api.pulls()
    pr = p.find_pr(pulls, context, state.get("publicBranch"))
    with tempfile.TemporaryDirectory(prefix="wuying-promotion-recovery-") as temporary:
        directory = Path(temporary)
        base = github_checkout(directory)
        previous = p.previous_internal(directory, base)
        # Read-only verification uses the original parent even if main has advanced.
        if pr:
            candidate = pr["head"]["sha"]
            p.require(p.SHA.fullmatch(candidate), "历史候选 SHA 非法")
            actor = p.validate_actor(pr["user"]["login"])
            p.git(directory, "fetch", "--quiet", "origin", candidate)
            expected_base = p.git(directory, "show", "-s", "--format=%P", candidate)
            p.require(p.SHA.fullmatch(expected_base), "历史候选父提交非法")
            projection = public_projection.project(root, source, source)
            receipt = {**projection, "promotionRunUrl": context["promotionRunUrl"], "publicBase": expected_base,
                       "promotionActor": actor, "sourceEpoch": int(p.git(root, "show", "-s", "--format=%ct", source))}
            p.validate_candidate(directory, receipt, candidate)
            p.require(p.exact_pr(pulls, receipt, candidate), "历史 PR 未匹配")
            state.update(promotionActor=actor, publicCommit=candidate, publicBase=expected_base,
                         workflowsChanged=p.workflows_changed(directory, expected_base, candidate),
                         publicBranch=pr["head"]["ref"], pullRequestUrl=pr["html_url"])
            if pr.get("merged_at"):
                state.update(p.confirm_merged(api, pr, receipt, candidate))
                save()
                return state
            p.require(pr.get("state") == "open", "原 PR 已关闭且未合并，需要维护者处理")
            p.require(base == expected_base == pr["base"]["sha"], "原 PR 的公开基线已变化")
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
            state["status"] = "awaiting-checks" if pr else "not-submitted"
            if not pr and (state.get("dispatchRequestedAt") or state.get("githubWorkflowRunId")):
                runs = workflow_runs(api, context)
                state["status"] = "needs-attention"
                if runs:
                    state.update(githubWorkflowRunId=runs[0]["id"], githubWorkflowUrl=runs[0]["html_url"])
                    if runs[0]["status"] != "completed":
                        state["status"] = "dispatch-requested"
            save()
            return state
        p.require(not any(item.get("state") == "open" and item != pr
                          and (item["head"].get("repo") or {}).get("full_name") == p.REPOSITORY
                          and item["head"]["ref"].startswith("promote/") for item in pulls), "另一个晋级 PR 尚未完成")
        p.require(source == fetch_internal(root), "来源已不再是当前 master；需要当前提交认证")
        cert, cert_hash = certification(aone, context, root)
        state["certificationRunId"] = int(cert["pipeline"]["runId"])
        projection = public_projection.project(root, source, source)
        p.git(root, "merge-base", "--is-ancestor", previous, source)
        old = public_projection.project(root, previous, previous)
        p.require(p.git(directory, "rev-parse", base + "^{tree}") == old["publicTree"], "公开 main 存在投影之外的额外变更")
        if projection["publicTree"] == old["publicTree"]:
            state.update(status="no-op", publicBase=base, publicCommit=base, publicBranch="main", workflowsChanged=False)
            save()
            return state
        if mode == "local":
            failed_transport(aone, context["run"])
        key = root / "ci/promotion-recovery-public.pem"
        p.check_public_key(key)
        actor = ci_actor() if mode == "ci" else local_actor(aone, api)
        p.require(state.get("promotionActor", actor) == actor, "原晋级 Bot 已变化，请先核对在途操作")
        changed = p.workflows_changed(root, old["publicTree"], projection["publicTree"])
        state.update(projection, status="eligible", certificationSha256=cert_hash, promotionActor=actor,
                     certificationAttempt=cert["pipeline"]["attempt"], publicBase=base, workflowsChanged=changed)
        save()
        if command == "inspect":
            return state
        receipt, signature = request_admission(aone, context, base, previous, state, save)
        p.verify_receipt(receipt, signature, key)
        p.require(receipt["internalCommit"] == source and receipt["promotionRunUrl"] == context["promotionRunUrl"]
                  and receipt["publicBase"] == base and receipt["certificationSha256"] == cert_hash
                  and receipt["certificationRunId"] == state["certificationRunId"]
                  and receipt["certificationAttempt"] == cert["pipeline"]["attempt"]
                  and receipt["previousInternalCommit"] == previous and receipt["previousPublicTree"] == old["publicTree"]
                  and receipt["promotionActor"] == actor and receipt["sourceEpoch"] == int(p.git(root, "show", "-s", "--format=%ct", source)),
                  "准入凭证未绑定本次恢复")
        candidate = prepare_candidate(root, directory, receipt)
        branch = p.promotion_branch(receipt, candidate)
        p.require(p.exact_pr(pulls, receipt, candidate) == pr, "原晋级 PR 与候选不一致")
        p.require(api.branch_sha(branch) in {None, candidate}, "原晋级分支内容冲突")
        state.update(publicCommit=candidate, publicBranch=branch)
        staging = p.staging_branch(receipt)
        remote = api.branch_sha(staging)
        p.require(remote in {None, candidate}, "暂存分支冲突")
        p.require(fetch_internal(root) == source and api.branch_sha("main") == base, "写入前内外基线已变化")
        if remote is None:
            # Only this upload needs the extra scope; subsequent API calls retain the basic token.
            upload_env = {}
            if mode == "ci" and changed:
                upload_env["GH_TOKEN"] = transport_token(workflows_changed=True)
            try:
                p.git(directory, "push", "--quiet", "--no-force", "origin", candidate + ":refs/heads/" + staging,
                      env=upload_env)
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
        sub.add_argument("--run-url", required=name != "inspect")
    sub = commands.add_parser('reuse-certification')
    sub.add_argument('--run-url', required=True)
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
        if args.command == 'reuse-certification':
            aone = Aone()
            context = resolve(aone, args.run_url)
            p.require(os.environ.get('AONE_TRIGGER_MODE') == 'USED'
                      and os.environ.get('AONE_PIPELINE_RUN_ID') == str(context['run']['id'])
                      and os.environ.get('AONE_PARENT_RUN_ID') == str(context['certification']['id'])
                      and os.environ.get('AONE_SOURCE_REPOSITORY') == p.INTERNAL_REPOSITORY
                      and os.environ.get('SOURCE_BRANCH') == 'master'
                      and os.environ.get('SOURCE_SHA') == context['internalCommit'] == p.git(p.ROOT, 'rev-parse', 'HEAD'),
                      '只允许显式晋级申请调起的固定 master USED 运行复用认证')
            proof = reuse_certification(aone, context, p.ROOT)
            output = p.ROOT / '.ci-results/promotion-v2' / PROMOTION_PROOF_NAME
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_bytes(p.canonical(proof))
            print(json.dumps({'status': 'verified', 'certificationRunId': proof['certificationRunId'],
                              'source': context['internalCommit']}))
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
            if args.run_url is None:
                urls = discover(Aone(), p.ROOT)
                if len(urls) != 1:
                    print(json.dumps({"status": "needs-attention", "candidateRunUrls": urls,
                                      "message": "当前 master 有多个独立失败运行，请选定一个晋级链接"}, ensure_ascii=False))
                    raise SystemExit(1)
                args.run_url = urls[0]
            else:
                check_origin(p.ROOT)
            if mode == "ci":
                _, run_id = p.parse_run_url(args.run_url)
                ci_actor()
                p.require(os.environ.get("AONE_TRIGGER_MODE") == "USED"
                          and os.environ.get("AONE_PIPELINE_RUN_ID") == str(run_id)
                          and os.environ.get("SOURCE_BRANCH") == "master"
                          and os.environ.get("GITHUB_REPOSITORY") == p.REPOSITORY,
                          "自动传输入口仅接受固定 master USED 上下文")
                p.require(os.environ.get("SOURCE_SHA") == os.environ.get("EXPECTED_SOURCE_SHA")
                          == p.git(p.ROOT, "rev-parse", "HEAD"), "自动传输源码与检出不匹配")
                os.environ["GH_TOKEN"] = transport_token(workflows_changed=False)
            value = recover("resume" if mode == "ci" else args.command, args.run_url, mode=mode)
        if args.command == "transport-ci":
            mapping = p.ROOT / ".ci-results/promotion/mapping.json"
            mapping.parent.mkdir(parents=True, exist_ok=True)
            mapping.write_bytes(p.canonical({**value, "schemaVersion": 2, "dryRun": False,
                "pipelineUrl": value["promotionRunUrl"], "runId": value["promotionRunUrl"].rsplit("/", 1)[1],
                "triggerMode": "USED", "agentTaskApproved": False, "expectedSourceSha": value["internalCommit"]}))
        print(json.dumps(value, ensure_ascii=False))
        if value["status"] in {"needs-attention", "failed-checks"}:
            raise SystemExit(1)
    except (ValueError, KeyError, zipfile.BadZipFile, TypeError, OSError) as error:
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
