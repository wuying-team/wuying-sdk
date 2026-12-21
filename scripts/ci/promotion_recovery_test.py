#!/usr/bin/env python3
"""Offline recovery integration: real RSA signatures/Git objects, simulated Aone/GitHub."""
import base64
import copy
from datetime import timedelta
import json
import os
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import cicd_v2 as ci
import github_promotion_writer as writer
import promotion_recovery as p
import public_projection
import recover_github_promotion as local


class FakeGitHub:
    def __init__(self, receipt, candidate):
        self.receipt, self.candidate = receipt, candidate
        self.refs = {"main": receipt["publicBase"]}
        self.prs, self.writes, self.executions = [], [], []
        self.lose = set()
        self.failed = []
        self.on_dispatch = None

    def branch_sha(self, branch):
        return self.refs.get(branch)

    def pulls(self):
        return copy.deepcopy(self.prs)

    def request(self, method, path, payload=None):
        assert method == "POST" and path == "graphql"
        self.writes.append("auto-merge")
        self.prs[0]["auto_merge"] = {"merge_method": "merge"}
        if "auto-merge" in self.lose:
            raise p.RecoveryError("模拟响应丢失")
        return {"data": {}}

    def repo(self, method, path, payload=None):
        if method == "GET":
            if path == "/actions/variables/PROMOTION_BACKEND":
                return {"value": "github"}
            if path.startswith("/actions/workflows/promote.yml/runs"):
                return {"workflow_runs": self.executions}
            if "/check-runs" in path:
                return {"total_count": len(self.failed), "check_runs": [
                    {"name": name, "conclusion": "failure"} for name in self.failed]}
            if path.startswith("/git/commits/"):
                return {"parents": [{"sha": self.receipt["publicBase"]}, {"sha": self.candidate}],
                        "tree": {"sha": self.receipt["publicTree"]}}
            if path.startswith("/compare/"):
                return {"status": "identical"}
            raise AssertionError(path)
        if path == "/git/refs":
            self.writes.append("branch")
            self.refs[payload["ref"].removeprefix("refs/heads/")] = payload["sha"]
            if "branch" in self.lose:
                raise p.RecoveryError("模拟响应丢失")
            return {}
        if path == "/pulls":
            self.writes.append("pr")
            self.prs.append({"number": 1, "node_id": "PR_1", "state": "open", "merged_at": None,
                             "html_url": "https://github.com/" + p.REPOSITORY + "/pull/1",
                             "head": {"sha": self.candidate, "ref": payload["head"],
                                      "repo": {"full_name": p.REPOSITORY}},
                             "base": {"sha": self.receipt["publicBase"], "ref": "main",
                                      "repo": {"full_name": p.REPOSITORY}},
                             "body": payload["body"], "auto_merge": None,
                             "user": {"login": "wuying-sdk-promotion[bot]", "type": "Bot"}})
            if "pr" in self.lose:
                raise p.RecoveryError("模拟响应丢失")
            return self.prs[-1]
        if path.endswith("/dispatches") or path == "/dispatches":
            self.writes.append("dispatch")
            if self.on_dispatch:
                self.on_dispatch(payload)
            if "dispatch" in self.lose:
                raise p.RecoveryError("模拟响应丢失")
            return None
        raise AssertionError(path)


class FakeAone:
    def __init__(self, source, cert):
        self.source, self.cert = source, cert
        tasks = {row["task"]: "SUCCESS" if row["status"] == "passed" else "SKIPPED" for row in cert["tasks"]}
        tasks.update({"admission-gate": "SUCCESS", "certification": "SUCCESS", "java-sdk-check-11": "SUCCESS"})
        self.rows = {
            200: {"id": 200, "pipelineId": 20, "revision": source, "parent": 100,
                  "ref": "refs/heads/master", "parentType": "CI", "triggerMode": "USED",
                  "status": "FAILED", "isFinished": True, "isFailure": True},
            201: {"id": 201, "pipelineId": 20, "revision": source, "parent": 100,
                  "ref": "refs/heads/master", "parentType": "CI", "triggerMode": "MANUAL",
                  "rerunInfo": {"rerunFrom": 200}, "status": "FAILED"},
            100: {"id": 100, "pipelineId": 10, "revision": source, "ref": "refs/heads/master",
                  "status": "FAILED", "jobs": [{"name": name, "status": status, "pipelineRunId": 100}
                                               for name, status in tasks.items()]}}
        self.rows[300] = {"id": 300, "pipelineId": 30, "revision": source, "ref": "refs/heads/master"}

    def get(self, run_id):
        return copy.deepcopy(self.rows[int(run_id)])

    def pipeline(self, pipeline_id, path):
        assert {10: ".aoneci/ci-certify.yml", 20: ".aoneci/promote-github.yml", 30: ".aoneci/promotion-admission.yml"}[pipeline_id] == path

    def call(self, *args):
        assert args == ("run", "attempts", 100)
        return []

    def download(self, run_id, name, destination):
        assert run_id == 100 and name == "wuying-sdk-certification"
        with zipfile.ZipFile(destination, "w") as archive:
            archive.writestr("certification.json", p.canonical(self.cert))


class RecoveryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.keys = tempfile.TemporaryDirectory(prefix="synthetic-promotion-key-")
        path = Path(cls.keys.name)
        p.run(["openssl", "genrsa", "-out", path / "private.pem", "3072"])
        cls.private = (path / "private.pem").read_text()
        p.run(["openssl", "rsa", "-in", path / "private.pem", "-pubout", "-out", path / "public.pem"])
        cls.public = (path / "public.pem").read_bytes()

    @classmethod
    def tearDownClass(cls):
        cls.keys.cleanup()

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="promotion-recovery-test-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.internal, self.public_work, self.bare = self.root / "internal", self.root / "public", self.root / "public.git"
        self.internal.mkdir()
        p.git(self.internal, "init", "--quiet", "--initial-branch=master")
        (self.internal / "config").mkdir()
        (self.internal / "config/github-public-excludes.txt").write_text(".aoneci/\ndocs/\nllms-full.txt\n")
        for filename in (".aoneci/private", "docs/internal.md", "llms-full.txt"):
            target = self.internal / filename
            target.parent.mkdir(exist_ok=True)
            target.write_text("private-only")
        (self.internal / "sample.txt").write_text("base")
        target = self.internal / ".ci/toolchains/toolchain-lock.json"
        target.parent.mkdir(parents=True)
        shutil.copyfile(p.ROOT / ".ci/toolchains/toolchain-lock.json", target)
        (self.internal / "ci").mkdir()
        self.key = self.internal / "ci/promotion-recovery-public.pem"
        self.key.write_bytes(self.public)
        self.commit(self.internal, "Internal base")
        self.old = p.git(self.internal, "rev-parse", "HEAD")
        old_projection = public_projection.project(self.internal, self.old, self.old, self.public_work)
        p.git(self.public_work, "init", "--quiet", "--initial-branch=main")
        self.commit(self.public_work, "Public snapshot\n\nInternal-Commit: " + self.old)
        self.base = p.git(self.public_work, "rev-parse", "HEAD")
        p.run(["git", "clone", "--quiet", "--bare", self.public_work, self.bare])
        (self.internal / "sample.txt").write_text("new source")
        (self.internal / "scripts/ci").mkdir(parents=True)
        (self.internal / "scripts/ci/promotion_recovery.py").write_text(
            "from pathlib import Path\nPath(" + repr(str(self.root / "candidate-code-executed")) + ").touch()\n")
        self.commit(self.internal, "Approved update")
        self.source = p.git(self.internal, "rev-parse", "HEAD")
        projection = public_projection.project(self.internal, self.source, self.source)
        issued = p.now()
        self.receipt = {"schemaVersion": 1, "purpose": "wuying-sdk-promotion", "keyId": p.digest(self.public),
                        "targetRepository": p.REPOSITORY, "targetBranch": "main", "promotionRunUrl": self.url(200),
                        "certificationRunId": 100, "certificationAttempt": 1, "certificationSha256": "a" * 64,
                        **{key: projection[key] for key in projection if key != "schemaVersion"},
                        "publicBase": self.base, "previousInternalCommit": self.old,
                        "previousPublicTree": old_projection["publicTree"], "sourceEpoch": int(p.git(self.internal, "show", "-s", "--format=%ct")),
                        "issuedAt": p.stamp(issued), "expiresAt": p.stamp(issued + timedelta(minutes=30)),
                        "certificationExpiresAt": p.stamp(issued + timedelta(days=1)), "admissionRunId": 300}
        tasks = ci.load_tasks()["tasks"]
        self.cert = {"schemaVersion": 3, "repository": p.INTERNAL_REPOSITORY, "scope": "full",
                     "source": {"commit": self.source, "tree": projection["internalTree"], "branch": "master"},
                     "pipeline": {"name": "ci-certify", "runId": "100", "attempt": 1}, "buildInputsSha256": "d" * 64,
                     "tasks": [{"task": name, "status": "passed"} for name, task in tasks.items() if task["certification"]],
                     "artifacts": [{"slot": slot, "sha256": "b" * 64, "manifestSha256": "c" * 64}
                                   for slot in sorted({slot for task in tasks.values() if task["certification"] for slot in task["artifactSlots"]})],
                     "toolchain": ci.collect_toolchain(p.ROOT / ".ci/toolchains/toolchain-lock.json"),
                     "createdAt": p.stamp(issued - timedelta(minutes=1)), "expiresAt": self.receipt["certificationExpiresAt"],
                     "eligibleForPromotion": True, "releaseAuthorization": None}
        self.aone = FakeAone(self.source, self.cert)
        self.receipt["certificationSha256"] = p.digest(p.canonical(self.cert))
        self.signature = p.sign_receipt(self.receipt, self.private, self.key)
        self.candidate_dir = self.root / "candidate"
        self.candidate_dir.mkdir()
        self.checkout(self.candidate_dir)
        self.candidate = local.prepare_candidate(self.internal, self.candidate_dir, self.receipt)
        self.api = FakeGitHub(self.receipt, self.candidate)

    @staticmethod
    def url(run_id):
        return "https://code.alibaba-inc.com/ytz/wuying-sdk/ci/pipelines/20/runs/" + str(run_id)

    @staticmethod
    def commit(directory, message):
        p.git(directory, "add", "--force", "--all")
        p.git(directory, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--quiet", "-m", message)

    def checkout(self, directory):
        p.git(directory, "init", "--quiet")
        p.git(directory, "remote", "add", "origin", self.bare)
        p.git(directory, "fetch", "--quiet", "origin", "refs/heads/main:refs/remotes/origin/main")
        return self.base

    def local_run(self, command="resume", **extra):
        with patch.object(local, "github_checkout", self.checkout), \
             patch.object(local, "fetch_internal", return_value=self.source), \
             patch.object(local, "request_admission", return_value=(self.receipt, self.signature)):
            return local.recover(command, self.url(201), root=self.internal, aone=self.aone,
                                 api=self.api, wait_seconds=0, **extra)

    def test_real_signature_and_tampered_receipt(self):
        p.verify_receipt(self.receipt, self.signature, self.key)
        value = {**self.receipt, "publicTree": "f" * 40}
        with self.assertRaisesRegex(p.RecoveryError, "签名验证失败"):
            p.verify_receipt(value, self.signature, self.key)
        with self.assertRaises(p.RecoveryError):
            p.verify_receipt(self.receipt, self.signature[:-1] + bytes([self.signature[-1] ^ 1]), self.key)

    def test_receipt_scope_expiry_and_extra_fields_rejected(self):
        mutations = ({"purpose": "other"}, {"targetRepository": "other/repo"}, {"targetBranch": "other"},
                     {"keyId": "0" * 64}, {"secret": "must not be exported"}, {"certificationAttempt": True},
                     {"issuedAt": p.stamp(p.now() - timedelta(hours=1)), "expiresAt": p.stamp(p.now() - timedelta(minutes=1))},
                     {"expiresAt": p.stamp(p.now() + timedelta(hours=1))})
        for mutation in mutations:
            with self.subTest(mutation=mutation), self.assertRaises(p.RecoveryError):
                p.verify_receipt({**self.receipt, **mutation}, self.signature, self.key)

    def test_no_key_is_fail_closed(self):
        with self.assertRaisesRegex(p.RecoveryError, "尚未配置"):
            p.verify_receipt(self.receipt, self.signature, self.root / "absent.pem")

    def test_transport_identity_requests_read_only_pr_permission(self):
        import bootstrap_github
        calls = []
        class TokenAPI:
            def __init__(self, token):
                pass
            def request(self, method, path, payload=None):
                if method == "GET" and path == "/app":
                    return {"slug": "wuying-sdk-transport", "permissions": {
                        "contents": "write", "pull_requests": "read", "workflows": "write", "metadata": "read"}}
                calls.append(payload)
                return {"token": "synthetic-only"}
        with patch.object(bootstrap_github, "GitHubAPI", TokenAPI):
            bootstrap_github.installation_token({"GITHUB_APP_ID": "1", "GITHUB_APP_INSTALLATION_ID": "2",
                "GITHUB_APP_PRIVATE_KEY": self.private}, permissions={"contents": "write", "pull_requests": "read", "workflows": "write"})
        self.assertEqual(calls[0]["permissions"]["pull_requests"], "read")
        self.assertNotIn("administration", calls[0]["permissions"])

    def test_transport_rejects_reusing_the_promotion_bot_key(self):
        import bootstrap_github
        class WrongApp:
            def __init__(self, token):
                pass
            def request(self, method, path, payload=None):
                self_outer.assertEqual((method, path), ("GET", "/app"))
                return {"slug": "wuying-sdk-promotion", "permissions": {"contents": "write", "pull_requests": "write", "workflows": "write"}}
        self_outer = self
        with patch.object(bootstrap_github, "GitHubAPI", WrongApp):
            with self.assertRaisesRegex(bootstrap_github.BootstrapError, "传输 App 必须独立"):
                bootstrap_github.installation_token({"GITHUB_APP_ID": "1", "GITHUB_APP_INSTALLATION_ID": "2",
                    "GITHUB_APP_PRIVATE_KEY": self.private}, permissions={"contents": "write", "pull_requests": "read", "workflows": "write"})

    def test_only_exact_internal_run_links(self):
        for url in (self.url(200) + "?x=1", self.url(200).replace("ytz/wuying-sdk", "other/repo"),
                    self.url(200).replace("https:", "http:"), self.url(200) + "/", "$(echo bad)"):
            with self.subTest(url=url), self.assertRaises(p.RecoveryError):
                p.parse_run_url(url)

    def test_manual_rerun_resolves_original_used_identity(self):
        context = local.resolve(self.aone, self.url(201))
        self.assertEqual(context["promotionRunUrl"], self.url(200))
        self.assertEqual(context["certification"]["status"], "FAILED")
        local.certification(self.aone, context, self.internal)

    def test_changed_rerun_source_rejected(self):
        self.aone.rows[201]["revision"] = "f" * 40
        with self.assertRaises(p.RecoveryError):
            local.resolve(self.aone, self.url(201))

    def test_failed_actual_task_cannot_be_hidden_by_certificate(self):
        for task in self.aone.rows[100]["jobs"]:
            if task["name"] == "node-sdk-check":
                task["status"] = "FAILED"
        context = local.resolve(self.aone, self.url(200))
        with self.assertRaisesRegex(p.RecoveryError, "平台必需任务"):
            local.certification(self.aone, context, self.internal)

    def test_attempt_mismatch_rejected(self):
        context = local.resolve(self.aone, self.url(200))
        with patch.object(self.aone, "call", return_value=[{"id": 99}, {"id": 100}]):
            with self.assertRaisesRegex(p.RecoveryError, "attempt"):
                local.certification(self.aone, context, self.internal)

    def test_expired_certification_is_rejected_before_admission(self):
        self.cert["expiresAt"] = p.stamp(p.now() - timedelta(seconds=1))
        self.cert["createdAt"] = p.stamp(p.now() - timedelta(days=1))
        with self.assertRaisesRegex(ci.ContractError, "过期"):
            self.local_run("inspect")
        self.assertEqual(self.api.writes, [])

    def test_candidate_is_exact_public_projection_and_preserves_history(self):
        p.validate_candidate(self.candidate_dir, self.receipt, self.candidate)
        names = p.git(self.candidate_dir, "ls-tree", "-r", "--name-only", self.candidate).splitlines()
        self.assertIn("sample.txt", names)
        self.assertNotIn(".aoneci/private", names)
        self.assertNotIn("docs/internal.md", names)
        self.assertNotIn("config/github-public-excludes.txt", names)
        self.assertEqual(p.git(self.candidate_dir, "show", "-s", "--format=%P", self.candidate), self.base)
        self.assertEqual(p.candidate_commit(self.candidate_dir, self.receipt), self.candidate)
        self.assertNotEqual(p.run(["git", "-C", self.candidate_dir, "cat-file", "-e", self.source + "^{commit}"],
                                  allow_failure=True).returncode, 0)

    def test_parent_and_candidate_content_mismatch_rejected(self):
        for receipt in ({**self.receipt, "publicBase": self.old}, {**self.receipt, "publicTree": "f" * 40},
                        {**self.receipt, "sourceEpoch": self.receipt["sourceEpoch"] + 1}):
            with self.assertRaises(p.RecoveryError):
                p.validate_candidate(self.candidate_dir, receipt, self.candidate)

    def test_lost_responses_reuse_exact_branch_pr_and_auto_merge(self):
        self.api.lose = {"branch", "pr", "auto-merge"}
        value = p.write_promotion(self.api, self.receipt, self.candidate)
        self.assertEqual(value["status"], "awaiting-checks")
        self.assertEqual(self.api.writes, ["branch", "pr", "auto-merge"])
        p.write_promotion(self.api, self.receipt, self.candidate)
        self.assertEqual(self.api.writes, ["branch", "pr", "auto-merge"])

    def test_another_open_promotion_blocks_before_any_mutation(self):
        self.api.prs = [{"number": 8, "state": "open", "head": {"ref": "promote/other", "repo": {"full_name": p.REPOSITORY}}}]
        with self.assertRaisesRegex(p.RecoveryError, "另一个"):
            p.write_promotion(self.api, self.receipt, self.candidate)
        self.assertEqual(self.api.writes, [])

    def test_public_main_advance_and_branch_conflict_block(self):
        for refs in ({"main": "f" * 40}, {p.promotion_branch(self.receipt): "f" * 40}):
            self.api.refs = {"main": self.base, **refs}
            with self.assertRaises(p.RecoveryError):
                p.write_promotion(self.api, self.receipt, self.candidate)
            self.assertEqual(self.api.writes, [])

    def test_wrong_pr_author_or_body_rejected(self):
        p.write_promotion(self.api, self.receipt, self.candidate)
        for field, value in (("user", {"type": "User", "login": "human"}), ("body", "changed")):
            saved = copy.deepcopy(self.api.prs[0])
            self.api.prs[0][field] = value
            with self.assertRaises(p.RecoveryError):
                p.write_promotion(self.api, self.receipt, self.candidate)
            self.api.prs[0] = saved

    def test_single_url_inspection_has_no_remote_mutations(self):
        (self.internal / "untracked-work.txt").write_text("keep")
        value = self.local_run("inspect")
        self.assertEqual(value["status"], "eligible")
        self.assertEqual(value["promotionRunUrl"], self.url(200))
        self.assertEqual(self.api.writes, [])
        self.assertEqual((self.internal / "untracked-work.txt").read_text(), "keep")

    def test_stale_master_does_not_start_admission_or_write(self):
        with patch.object(local, "github_checkout", self.checkout), patch.object(local, "fetch_internal", return_value="f" * 40):
            with self.assertRaisesRegex(p.RecoveryError, "当前 master"):
                local.recover("resume", self.url(201), root=self.internal, aone=self.aone, api=self.api, wait_seconds=0)
        self.assertEqual(self.api.writes, [])

    def test_unknown_dispatch_is_not_blindly_replayed(self):
        # Pretend the immutable candidate upload has been confirmed; no real external push.
        self.api.refs[p.staging_branch(self.receipt)] = self.candidate
        self.api.lose = {"dispatch"}
        value = self.local_run()
        self.assertEqual(value["status"], "needs-attention")
        with self.assertRaisesRegex(p.RecoveryError, "dispatch 状态无法确认"):
            self.local_run()
        self.assertEqual(self.api.writes, ["dispatch"])

    def test_one_url_resume_dispatches_then_reuses_bot_pr(self):
        self.api.refs[p.staging_branch(self.receipt)] = self.candidate
        p.git(self.candidate_dir, "push", "--quiet", self.bare, self.candidate + ":refs/heads/" + p.staging_branch(self.receipt))
        self.api.on_dispatch = lambda payload: p.write_promotion(self.api, self.receipt, self.candidate)
        value = self.local_run()
        self.assertEqual(value["status"], "awaiting-checks")
        self.assertEqual(self.api.writes, ["dispatch", "branch", "pr", "auto-merge"])
        value = self.local_run()
        self.assertEqual(value["status"], "awaiting-checks")
        self.assertEqual(self.api.writes, ["dispatch", "branch", "pr", "auto-merge"])

    def test_no_public_change_returns_no_op_without_admission(self):
        (self.internal / "sample.txt").write_text("base")
        shutil.rmtree(self.internal / "scripts")
        self.commit(self.internal, "Internal only")
        self.source = p.git(self.internal, "rev-parse", "HEAD")
        self.cert["source"] = {"commit": self.source, "tree": p.git(self.internal, "rev-parse", "HEAD^{tree}"), "branch": "master"}
        self.aone = FakeAone(self.source, self.cert)
        value = self.local_run()
        self.assertEqual(value["status"], "no-op")
        self.assertEqual(self.api.writes, [])

    def test_merged_pr_is_verified_even_when_certification_is_now_expired(self):
        p.write_promotion(self.api, self.receipt, self.candidate)
        p.git(self.candidate_dir, "push", "--quiet", self.bare, self.candidate + ":refs/heads/" + p.promotion_branch(self.receipt))
        self.api.prs[0].update(state="closed", merged_at=p.stamp(p.now()), merge_commit_sha="e" * 40)
        self.cert["expiresAt"] = p.stamp(p.now() - timedelta(seconds=1))
        before = self.api.writes[:]
        value = self.local_run()
        self.assertEqual(value["status"], "merged")
        self.assertEqual(value["mergeCommit"], "e" * 40)
        self.assertEqual(self.api.writes, before)

    def test_admission_lost_response_is_resolved_without_duplicate_trigger(self):
        params = {"promotion_run_url": self.url(200), "expected_public_base": self.base,
                  "previous_internal_commit": self.old}
        requests = []
        def call(*args):
            if args[:2] == ("pipeline", "list"):
                return [{"id": 30, "repo": p.INTERNAL_REPOSITORY, "path": ".aoneci/promotion-admission.yml", "status": "NORMAL"}]
            if args[:2] == ("pipeline", "run"):
                requests.append(args)
                raise p.RecoveryError("模拟准入响应丢失")
            if args[:2] == ("run", "list"):
                return [{"id": 300, "params": params, "startedAt": p.stamp(p.now())}]
            raise AssertionError(args)
        def download(run_id, name, destination):
            self.assertEqual((run_id, name), (300, "github-promotion-admission"))
            with zipfile.ZipFile(destination, "w") as archive:
                archive.writestr("receipt.json", p.canonical(self.receipt))
                archive.writestr("receipt.sig", self.signature)
        self.aone.rows[300].update(params=params, isFinished=True, isFailure=False)
        context = local.resolve(self.aone, self.url(200))
        state = {}
        with patch.object(self.aone, "call", side_effect=call), patch.object(self.aone, "download", side_effect=download):
            receipt, signature = local.request_admission(self.aone, context, self.base, self.old, state, lambda: None)
            local.request_admission(self.aone, context, self.base, self.old, state, lambda: None)
        self.assertEqual(receipt, self.receipt)
        self.assertEqual(signature, self.signature)
        self.assertEqual(len(requests), 1)

    def test_unknown_fields_in_local_report_are_not_exported(self):
        path = self.root / "report.json"
        path.write_text(json.dumps({"status": "eligible", "GH_TOKEN": "synthetic-sensitive"}))
        self.assertEqual(local.read_report(path), {"status": "eligible"})

    def test_existing_open_pr_resumes_observation_without_new_admission(self):
        p.write_promotion(self.api, self.receipt, self.candidate)
        p.git(self.candidate_dir, "push", "--quiet", self.bare, self.candidate + ":refs/heads/" + p.promotion_branch(self.receipt))
        before = self.api.writes[:]
        with patch.object(local, "github_checkout", self.checkout), patch.object(local, "fetch_internal", side_effect=AssertionError("must not fetch")):
            value = local.recover("resume", self.url(201), root=self.internal, aone=self.aone, api=self.api, wait_seconds=0)
        self.assertEqual(value["status"], "awaiting-checks")
        self.assertEqual(self.api.writes, before)

    def test_failed_github_checks_are_reported_without_new_writes(self):
        p.write_promotion(self.api, self.receipt, self.candidate)
        p.git(self.candidate_dir, "push", "--quiet", self.bare, self.candidate + ":refs/heads/" + p.promotion_branch(self.receipt))
        self.api.failed = ["Node SDK"]
        before = self.api.writes[:]
        value = self.local_run("status")
        self.assertEqual(value["status"], "failed-checks")
        self.assertEqual(self.api.writes, before)

    def test_admission_signs_verified_platform_certification_without_github(self):
        self.aone.rows[300]["params"] = {"promotion_run_url": self.url(201), "expected_public_base": self.base,
                                         "previous_internal_commit": self.old}
        with patch.object(local, "fetch_internal", return_value=self.source), \
             patch.dict(os.environ, {"AONE_SOURCE_BRANCH": "master", "WUYING_PROMOTION_SIGNING_PRIVATE_KEY": self.private}):
            # admit also checks the freshly fetched ref; create that local ref explicitly.
            p.git(self.internal, "update-ref", "refs/remotes/origin/master", self.source)
            receipt, signature = local.admit(self.aone, self.url(201), self.base, self.old, 300, self.internal)
        p.verify_receipt(receipt, signature, self.key)
        self.assertEqual(receipt["promotionRunUrl"], self.url(200))
        self.assertEqual(set(receipt), p.RECEIPT_FIELDS)
        self.assertNotIn("releaseAuthorization", receipt)

    def test_privileged_workflow_rejects_wrong_ref_before_token_or_network(self):
        with self.assertRaises(p.RecoveryError):
            writer.write_from_event({}, {"GITHUB_ACTIONS": "true", "GITHUB_REF": "refs/heads/candidate"},
                                    api=self.api, public_key=self.key)

    def test_trusted_workflow_verifies_real_objects_before_bot_identity(self):
        staging = p.staging_branch(self.receipt)
        p.git(self.candidate_dir, "push", "--quiet", self.bare, self.candidate + ":refs/heads/" + staging)
        payload = {"candidate_ref": staging, "candidate_sha": self.candidate,
                   "receipt": base64.b64encode(p.canonical(self.receipt)).decode(),
                   "signature": base64.b64encode(self.signature).decode()}
        env = {"GITHUB_ACTIONS": "true", "GITHUB_REF": "refs/heads/main", "GITHUB_REPOSITORY": p.REPOSITORY,
               "PROMOTION_BACKEND": "github", "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_RUN_ID": "500",
               "GITHUB_APP_PRIVATE_KEY": "synthetic-only"}
        real_git = p.git
        def offline_git(directory, *args, **kwargs):
            if args[:3] == ("remote", "add", "origin"):
                args = (*args[:3], self.bare)
            return real_git(directory, *args, **kwargs)
        with patch.object(p, "git", side_effect=offline_git), patch("bootstrap_github.installation_token", return_value="synthetic-only"), \
             patch.dict(os.environ, {}, clear=False):
            result = writer.write_from_event({"inputs": payload}, env, api=self.api, public_key=self.key)
        self.assertEqual(result["status"], "awaiting-checks")
        self.assertEqual(self.api.writes, ["branch", "pr", "auto-merge"])
        self.assertFalse((self.root / "candidate-code-executed").exists())


if __name__ == "__main__":
    unittest.main()
