#!/usr/bin/env python3
"""Privileged entry run exclusively from the protected GitHub main workflow."""
import base64
import json
import os
from pathlib import Path
import tempfile

import promotion_recovery as p


def write_from_event(event, env, *, api=None, public_key=p.PUBLIC_KEY):
    p.require(env.get("GITHUB_ACTIONS") == "true" and env.get("GITHUB_REF") == "refs/heads/main"
              and env.get("GITHUB_REPOSITORY") == p.REPOSITORY
              and env.get("PROMOTION_BACKEND") == "github", "统一 Bot 写入口尚未启用或运行来源非法")
    event_name = env.get("GITHUB_EVENT_NAME")
    p.require(event_name in {"workflow_dispatch", "repository_dispatch"}, "晋级事件类型非法")
    if event_name == "repository_dispatch":
        p.require(event.get("action") == p.project.DISPATCH_EVENT, "晋级 dispatch 用途非法")
    inputs = event.get("inputs" if event_name == "workflow_dispatch" else "client_payload")
    p.require(isinstance(inputs, dict) and set(inputs) == {"candidate_sha", "candidate_ref", "receipt", "signature"},
              "晋级事件字段非法")
    p.require(all(isinstance(value, str) and len(value) <= 50_000 for value in inputs.values()), "晋级事件过大或格式非法")
    try:
        receipt = json.loads(base64.b64decode(inputs["receipt"], validate=True))
        signature = base64.b64decode(inputs["signature"], validate=True)
    except (ValueError, TypeError):
        raise p.RecoveryError("晋级事件编码非法") from None
    p.verify_receipt(receipt, signature, public_key)
    actor = p.validate_actor(env.get("PROMOTION_ACTOR"))
    p.require(actor == receipt["promotionActor"], "受保护的 GitHub 晋级身份与签名凭证不一致")
    p.require(env.get("GITHUB_SHA") == receipt["publicBase"], "工作流使用的受信版本与公开基线不同")
    p.require(inputs["candidate_ref"] == p.staging_branch(receipt)
              and p.SHA.fullmatch(inputs["candidate_sha"]), "候选分支或 SHA 非法")
    api = api or p.GitHub()
    with tempfile.TemporaryDirectory(prefix="github-promotion-data-") as directory:
        directory = Path(directory)
        p.git(directory, "init", "--quiet")
        p.git(directory, "remote", "add", "origin", "https://github.com/" + p.REPOSITORY + ".git")
        p.git(directory, "fetch", "--quiet", "--no-tags", "origin", "refs/heads/main:refs/remotes/origin/main",
              "refs/heads/" + inputs["candidate_ref"] + ":refs/remotes/origin/candidate")
        p.require(p.git(directory, "rev-parse", "origin/candidate") == inputs["candidate_sha"], "候选上传后已改变")
        p.require(p.git(directory, "rev-parse", "origin/main") == receipt["publicBase"], "公开 main 基线已变化")
        p.require(p.previous_internal(directory, receipt["publicBase"]) == receipt["previousInternalCommit"]
                  and p.git(directory, "rev-parse", "origin/main^{tree}") == receipt["previousPublicTree"],
                  "公开基线存在投影之外的变更")
        p.validate_candidate(directory, receipt, inputs["candidate_sha"])
        changed = p.workflows_changed(directory, receipt["previousPublicTree"], receipt["publicTree"])
        p.validate_receipt(receipt)
        # Candidate objects are only read via Git plumbing; no checkout, imports, build or hooks.
        p.require(env.get("GITHUB_APP_PRIVATE_KEY"), "尚未配置受保护的 Promotion Bot 凭据")
        from bootstrap_github import BootstrapError, installation_token
        try:
            os.environ["GH_TOKEN"] = installation_token(env, promotion_actor=actor, workflows_changed=changed)
        except BootstrapError as error:
            raise p.RecoveryError(str(error)) from None
        result = p.write_promotion(api, receipt, inputs["candidate_sha"])
    return {**receipt, **result, "schemaVersion": 2, "publicCommit": inputs["candidate_sha"], "workflowsChanged": changed,
            "publicBranch": p.promotion_branch(receipt, inputs["candidate_sha"]), "pipelineUrl": receipt["promotionRunUrl"],
            "runId": str(p.parse_run_url(receipt["promotionRunUrl"])[1]), "triggerMode": "USED",
            "agentTaskApproved": False, "expectedSourceSha": receipt["internalCommit"],
            "receiptSha256": p.digest(p.canonical(receipt)), "githubEvent": event_name,
            "githubWorkflowUrl": "https://github.com/" + p.REPOSITORY + "/actions/runs/" + env["GITHUB_RUN_ID"],
            "actor": env.get("GITHUB_ACTOR", ""), "dryRun": False}


def main():
    result = {"status": "failed"}
    output = p.ROOT / ".ci-results/promotion/mapping.json"
    output.parent.mkdir(parents=True, exist_ok=True)
    try:
        event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_bytes())
        result = write_from_event(event, os.environ)
    except (p.RecoveryError, ValueError, KeyError) as error:
        result["message"] = str(error) if isinstance(error, p.RecoveryError) else "晋级输入不完整"
    finally:
        output.write_bytes(p.canonical(result))
    print(json.dumps(result, ensure_ascii=False))
    if result["status"] not in {"awaiting-checks", "merged"}:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
