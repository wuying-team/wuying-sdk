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
        assert payload["variables"] == {"id": "PR_1", "head": self.candidate}
        assert "expectedHeadOid:$head" in payload["query"]
        self.prs[0]["auto_merge"] = {"merge_method": "merge"}
        if "auto-merge" in self.lose:
            raise p.RecoveryError("模拟响应丢失")
        return {"data": {}}

    def repo(self, method, path, payload=None):
        if method == "GET":
            if path == "/actions/variables/PROMOTION_BACKEND":
                return {"value": "github"}
            if path == "/actions/variables/" + p.project.ACTOR_VARIABLE:
                return {"value": self.receipt["promotionActor"]}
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
                              "user": {"login": self.receipt["promotionActor"], "type": "Bot"}})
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
        self.actor = p.MAINTENANCE_ACTOR
        self.backend = "github"
        self.network_error = "Failed to connect to github.com port 443: Connection timed out"
        self.rows = {
            200: {"id": 200, "pipelineId": 20, "revision": source, "parent": 100,
                  "jobs": [{"name": name, "id": i, "pipelineRunId": 200, "status": outcome} for i, (name, outcome)
                           in enumerate((("promotion-plan", "SUCCESS"), ("promotion-preflight", "SUCCESS"),
                                         ("promote-github", "FAILED")), 1)],
                  "ref": "refs/heads/master", "parentType": "CI", "triggerMode": "USED",
                  "status": "FAILED", "isFinished": True, "isFailure": True},
            201: {"id": 201, "pipelineId": 20, "revision": source, "parent": 100,
                  "ref": "refs/heads/master", "parentType": "CI", "triggerMode": "MANUAL",
                  "rerunInfo": {"rerunFrom": 200}, "status": "FAILED", "isFinished": True},
            100: {"id": 100, "pipelineId": 10, "revision": source, "ref": "refs/heads/master",
                  "triggerMode": "MANUAL", "params": {"expected_source_sha": source},
                  "status": "FAILED", "jobs": [{"name": name, "status": status, "pipelineRunId": 100}
                                               for name, status in tasks.items()]}}
        self.rows[300] = {"id": 300, "pipelineId": 30, "revision": source, "ref": "refs/heads/master"}

    def get(self, run_id):
        return copy.deepcopy(self.rows[int(run_id)])

    def pipeline(self, pipeline_id, path):
        assert {10: '.aoneci/request-github-promotion.yml', 20: '.aoneci/promote-github.yml',
                30: '.aoneci/promotion-admission.yml', 367038: '.aoneci/ci-certify.yml'}[pipeline_id] == path

    def call(self, *args):
        if args[:2] == ("variable", "get"):
            return {"value": {p.project.ACTOR_VARIABLE: self.actor, "PROMOTION_BACKEND": self.backend}[args[2]]}
        if args == ("run", "log", 200, "--failed"):
            return {"run": {"id": 200}, "jobs": [{"name": "promote-github", "id": 3,
                    "steps": [{"log": self.network_error}]}]}
        if args[:2] == ("pipeline", "list"):
            return [{"id": 20, "repo": p.INTERNAL_REPOSITORY, "status": "NORMAL", "path": ".aoneci/promote-github.yml"}]
        if args[:2] == ("run", "list"):
            assert args[2:6] == ("--pipeline", 20, "--commit", self.source)
            return [row for row in self.rows.values() if row["pipelineId"] == 20]
        assert args == ("run", "attempts", 100)
        return []

    def download(self, run_id, name, destination):
        assert run_id == 100 and name == p.project.CERTIFICATION_ARTIFACT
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
        self.receipt = {"schemaVersion": 2, "purpose": p.project.DISPATCH_EVENT, "keyId": p.digest(self.public),
                        "promotionActor": p.MAINTENANCE_ACTOR,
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
                     "pipeline": {"name": "request-github-promotion", "runId": "100", "attempt": 1}, "buildInputsSha256": "d" * 64,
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

    def shared_candidate(self, *, workflow=False):
        self.receipt["promotionActor"] = p.SHARED_ACTOR
        if workflow:
            path = self.internal / ".github/workflows/fixture.yml"
            path.parent.mkdir(parents=True)
            path.write_text("name: Workflow fixture\n")
            self.commit(self.internal, "Include workflow in approved snapshot")
            self.source = p.git(self.internal, "rev-parse", "HEAD")
            projection = public_projection.project(self.internal, self.source, self.source)
            self.cert["source"].update(commit=self.source, tree=projection["internalTree"])
            self.aone = FakeAone(self.source, self.cert)
            self.receipt.update({k: v for k, v in projection.items() if k != "schemaVersion"})
            self.receipt.update(certificationSha256=p.digest(p.canonical(self.cert)),
                                sourceEpoch=int(p.git(self.internal, "show", "-s", "--format=%ct")))
            self.candidate_dir = self.root / "workflow-candidate"
            self.candidate_dir.mkdir()
            self.checkout(self.candidate_dir)
            self.candidate = local.prepare_candidate(self.internal, self.candidate_dir, self.receipt)
        else:
            self.candidate = p.candidate_commit(self.candidate_dir, self.receipt)
        self.aone.actor = p.SHARED_ACTOR
        self.signature = p.sign_receipt(self.receipt, self.private, self.key)
        self.api = FakeGitHub(self.receipt, self.candidate)
        self.api.refs[p.staging_branch(self.receipt)] = self.candidate
        p.git(self.candidate_dir, "push", "--quiet", self.bare,
              self.candidate + ":refs/heads/" + p.staging_branch(self.receipt))

    def test_discovery_coalesces_reruns_but_never_guesses_a_different_parent(self):
        with patch.object(local, "fetch_internal", return_value=self.source):
            self.assertEqual(local.discover(self.aone, self.internal), [self.url(200)])
            self.aone.rows[202] = dict(self.aone.rows[200], id=202, parent=101)
            self.aone.rows[101] = dict(self.aone.rows[100], id=101)
            self.assertEqual(local.discover(self.aone, self.internal), [self.url(202), self.url(200)])
            self.aone.rows[202]["status"] = "RUNNING"
            with self.assertRaisesRegex(p.RecoveryError, "进行中"):
                local.discover(self.aone, self.internal)
            self.aone.rows[202].update(status="FAILED", revision="f" * 40)
            with self.assertRaisesRegex(p.RecoveryError, "master"):
                local.discover(self.aone, self.internal)
        self.assertEqual(self.api.writes, [])

    def test_network_failure_required_and_both_backends_must_be_enabled(self):
        self.aone.network_error = "GitHub refused: HTTP 403, permission denied"
        with self.assertRaisesRegex(p.RecoveryError, "连接故障"):
            self.local_run("inspect")
        self.aone.network_error = "Failed to connect to github.com port 443: Connection timed out"
        self.aone.backend = "legacy"
        with self.assertRaisesRegex(p.RecoveryError, "统一晋级入口"):
            self.local_run("inspect")
        self.aone.backend = "github"
        self.aone.actor = p.SHARED_ACTOR
        with self.assertRaisesRegex(p.RecoveryError, "身份不一致"):
            self.local_run()
        self.aone.actor = "other[bot]"
        with self.assertRaisesRegex(p.RecoveryError, "允许名单"):
            self.local_run()
        self.assertEqual(self.api.writes, [])

    def test_shared_bot_reuses_exact_snapshot_even_after_master_advances(self):
        self.shared_candidate()
        self.api.on_dispatch = lambda payload: p.write_promotion(self.api, self.receipt, self.candidate)
        self.assertEqual(self.local_run("inspect")["status"], "eligible")
        self.assertEqual(self.api.writes, [])
        result = self.local_run()
        self.assertEqual(result["publicBranch"], "promote/" + self.candidate)
        self.assertEqual(result["status"], "awaiting-checks")
        self.assertEqual(self.local_run()["status"], "awaiting-checks")
        self.api.prs[0].update(state="closed", merged_at=p.stamp(p.now()), merge_commit_sha="e" * 40)
        self.cert["expiresAt"] = p.stamp(p.now() - timedelta(seconds=1))
        self.assertEqual(self.local_run("status")["status"], "merged")
        self.assertEqual(self.api.writes, ["dispatch", "branch", "pr", "auto-merge"])

    def test_shared_bot_rejects_changed_login_branch_and_duplicate(self):
        self.shared_candidate()
        p.write_promotion(self.api, self.receipt, self.candidate)
        pr = self.api.prs[0]
        for obj, key, value in ((pr["user"], "login", p.MAINTENANCE_ACTOR), (pr["head"], "ref", "promote/short")):
            with patch.dict(obj, {key: value}), self.assertRaises(p.RecoveryError):
                self.local_run("status")
        self.api.prs.append(copy.deepcopy(pr))
        with self.assertRaisesRegex(p.RecoveryError, "多个 PR"):
            self.local_run()
        self.assertEqual(self.api.writes, ["branch", "pr", "auto-merge"])

    def test_workflow_scope_is_derived_from_public_git_trees_in_both_directions(self):
        original = self.receipt["publicTree"]
        self.assertFalse(p.workflows_changed(self.internal, self.receipt["previousPublicTree"], original))
        path = self.internal / ".github/workflows/check.yml"
        path.parent.mkdir(parents=True)
        path.write_text("name: changed")
        self.commit(self.internal, "Change workflow")
        added = public_projection.project(self.internal, "HEAD", "HEAD")["publicTree"]
        path.write_text("name: updated")
        self.commit(self.internal, "Modify workflow")
        updated = public_projection.project(self.internal, "HEAD", "HEAD")["publicTree"]
        path.rename(self.internal / "template.yml")
        self.commit(self.internal, "Move workflow outside")
        moved = public_projection.project(self.internal, "HEAD", "HEAD")["publicTree"]
        for before, after in ((original, added), (added, updated), (updated, moved)):
            self.assertTrue(p.workflows_changed(self.internal, before, after))
            self.assertTrue(p.workflows_changed(self.internal, after, before))
        self.assertFalse(p.workflows_changed(self.internal, original, moved))
        with self.assertRaises(p.RecoveryError):
            p.workflows_changed(self.internal, original, "f" * 40)

    def test_receipt_actor_and_repository_are_not_caller_choices(self):
        for updates in ({"promotionActor": p.SHARED_ACTOR}, {"promotionActor": "attacker[bot]"},
                        {"targetRepository": "wuying-team/other"}, {"schemaVersion": 1}):
            with self.assertRaises(p.RecoveryError):
                p.verify_receipt({**self.receipt, **updates}, self.signature, self.key)
        self.cert["repository"] = "other/same-commit"
        with self.assertRaisesRegex(p.RecoveryError, "本仓父认证"):
            self.local_run()
        self.assertEqual(self.api.writes, [])

    def test_same_engine_second_team_repository_with_its_own_certification(self):
        import importlib.util
        from types import SimpleNamespace

        def verify(cert, *, root, commit, tree, statuses, now):
            self.assertEqual(cert["source"], {"commit": commit, "tree": tree, "branch": "master"})
            self.assertEqual(cert["tasks"], [{"task": "fixture-check", "status": "passed"}])
            self.assertLess(now, p.parse_time(cert["expiresAt"]))

        project = SimpleNamespace(INTERNAL_REPOSITORY="fixture/tools", REPOSITORY="wuying-team/fixture-tools",
                                  MAINTENANCE_ACTOR=None, ACTOR_VARIABLE="FIXTURE_ACTOR", DISPATCH_EVENT="fixture-promotion",
                                  CERTIFICATION_ARTIFACT="fixture-certification", verify_certificate=verify,
                                  authorized_request=p.project.authorized_request)
        spec = importlib.util.spec_from_file_location("team_fixture", p.__file__)
        other = importlib.util.module_from_spec(spec)
        with patch.dict("sys.modules", promotion_project=project):
            spec.loader.exec_module(other)
        with self.assertRaises(p.RecoveryError):
            p.parse_run_url(other.RUN_PREFIX + "20/runs/200")
        with self.assertRaises(other.RecoveryError):
            other.parse_run_url(self.url(200))
        with self.assertRaises(other.RecoveryError):
            other.verify_receipt(self.receipt, self.signature, self.key)
        with patch.object(local, "p", other), patch(__name__ + ".p", other):
            self.cert.update(repository=project.INTERNAL_REPOSITORY, tasks=[{"task": "fixture-check", "status": "passed"}])
            self.aone = FakeAone(self.source, self.cert)
            self.receipt.update(purpose=project.DISPATCH_EVENT, targetRepository=project.REPOSITORY,
                                promotionRunUrl=other.RUN_PREFIX + "20/runs/200",
                                certificationSha256=other.digest(other.canonical(self.cert)))
            self.shared_candidate(workflow=True)
            self.api.on_dispatch = lambda payload: other.write_promotion(self.api, self.receipt, self.candidate)
            with patch.object(local, "fetch_internal", return_value=self.source), \
                 patch.object(local, "github_checkout", self.checkout), \
                 patch.object(local, "request_admission", return_value=(self.receipt, self.signature)):
                url, = local.discover(self.aone, self.internal)
                result = local.recover("resume", url, root=self.internal, aone=self.aone, api=self.api, wait_seconds=0)
            self.assertEqual(result["status"], "awaiting-checks")
            self.assertEqual(result["pullRequestUrl"], "https://github.com/wuying-team/fixture-tools/pull/1")
            self.assertIs(result["workflowsChanged"], True)
            self.assertEqual(self.api.writes, ["dispatch", "branch", "pr", "auto-merge"])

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

    def test_ci_transport_uses_workflow_permission_only_for_new_staging_push(self):
        self.shared_candidate(workflow=True)
        staging = p.staging_branch(self.receipt)
        self.api.refs.pop(staging)
        self.api.on_dispatch = lambda payload: p.write_promotion(self.api, self.receipt, self.candidate)
        real_git = p.git
        pushed = []

        def git(directory, *args, **kwargs):
            if args[0] == "push":
                self.assertEqual(args[-1], self.candidate + ":refs/heads/" + staging)
                pushed.append(kwargs["env"]["GH_TOKEN"])
                self.api.refs[staging] = self.candidate
                return ""
            return real_git(directory, *args, **kwargs)

        env = {"SOURCE_SHA": self.source, "EXPECTED_SOURCE_SHA": self.source, "PROMOTION_BACKEND": "github",
               "AONE_SOURCE_REPOSITORY": p.INTERNAL_REPOSITORY, "PROMOTION_ACTOR": p.SHARED_ACTOR}
        with patch.object(p, "git", side_effect=git), patch.object(local, "github_checkout", self.checkout), \
             patch.object(local, "fetch_internal", return_value=self.source), \
             patch.object(local, "request_admission", return_value=(self.receipt, self.signature)), \
             patch.dict(os.environ, env), patch("bootstrap_github.installation_token", side_effect=["basic", "upload"]) as issue:
            os.environ["GH_TOKEN"] = local.transport_token(workflows_changed=False)
            for _ in range(2):
                local.recover("resume", self.url(200), mode="ci", root=self.internal,
                              aone=self.aone, api=self.api, wait_seconds=0)
                self.assertEqual(os.environ["GH_TOKEN"], "basic")
            self.assertEqual(pushed, ["upload"])
            self.assertEqual([c.kwargs["permissions"] for c in issue.call_args_list], [
                {"contents": "write", "pull_requests": "read"},
                {"contents": "write", "pull_requests": "read", "workflows": "write"}])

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
                if method == "GET" and path == "/repos/" + p.REPOSITORY + "/installation":
                    return {"id": 2, "account": {"login": "wuying-team", "type": "Organization"},
                            "suspended_at": None, "permissions": {"workflows": "write"}}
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

    def test_recovery_requires_explicit_request_for_this_commit(self):
        parent = self.aone.rows[100]
        for mode, params in [('PUSH', {'expected_source_sha': self.source}), ('MANUAL', {}),
                             ('AGENT', {'expected_source_sha': self.source}),
                             ('AGENT', {'expected_source_sha': self.old, 'agent_task_approved': True})]:
            with patch.dict(parent, triggerMode=mode, params=params), self.assertRaisesRegex(p.RecoveryError, '显式晋级申请'):
                local.resolve(self.aone, self.url(200))
        with patch.dict(parent, triggerMode='AGENT', params={'expected_source_sha': self.source, 'agent_task_approved': True}):
            context = local.resolve(self.aone, self.url(200))
            local.certification(self.aone, context, self.internal)
            self.cert['pipeline']['name'] = 'ci-certify'
            with self.assertRaisesRegex(p.RecoveryError, '显式晋级申请'):
                local.certification(self.aone, context, self.internal)

    def test_native_parent_requires_explicit_manual_promotion_and_own_certificate(self):
        parent = self.aone.rows[100]
        parent['pipelineId'] = 367038
        params = {'expected_source_sha': self.source, 'promote_to_github': True}
        for mode, supplied in [('PUSH', params), ('API', params), ('AGENT', params), ('MANUAL', {}),
                               ('MANUAL', {**params, 'promote_to_github': False}),
                               ('MANUAL', {**params, 'expected_source_sha': self.old})]:
            with patch.dict(parent, triggerMode=mode, params=supplied), self.assertRaisesRegex(p.RecoveryError, '未明确授权'):
                local.resolve(self.aone, self.url(200))
        parent.update(triggerMode='MANUAL', params=params)
        context = local.resolve(self.aone, self.url(200))
        with self.assertRaisesRegex(ValueError, '手动晋级全量证书'):
            local.certification(self.aone, context, self.internal)
        self.cert['pipeline']['name'] = 'ci-certify'
        self.cert['manualPromotion'] = self.source
        cert, digest = local.certification(self.aone, context, self.internal)
        self.assertEqual(cert, self.cert)
        self.assertEqual(digest, p.digest(p.canonical(cert)))
        with patch.dict(self.cert['pipeline'], runId='101'), self.assertRaisesRegex(ValueError, '手动晋级全量证书'):
            local.certification(self.aone, context, self.internal)
        self.assertEqual(self.api.writes, [])

    def test_master_certificate_reuse_uses_only_pipeline_success_and_same_source(self):
        context = local.resolve(self.aone, self.url(200))
        run = copy.deepcopy(context['certification'])
        run.update(id=90, pipelineId=367038, triggerMode='PUSH', status='SUCCESS', isFinished=True, isFailure=False)
        for job in run['jobs']:
            job['pipelineRunId'] = 90
        cert = copy.deepcopy(self.cert)
        cert['pipeline'].update(name='ci-certify', runId='90')
        raw = p.canonical(cert)
        with patch.object(local, 'configured_pipeline', return_value=367038) as select, \
                patch.object(self.aone, 'pipeline') as pipeline, \
                patch.object(self.aone, 'call', return_value=[{'id': 90}]) as query, \
                patch.object(self.aone, 'get', return_value=run), \
                patch.object(local, 'actual_attempt', return_value=1), \
                patch.object(local, 'certification_bytes', return_value=raw) as read:
            proof = local.reuse_certification(self.aone, context, self.internal)
            self.assertEqual((proof['certificationRunId'], proof['requestRunId'], proof['promotionRunId']), (90, 100, 200))
            self.assertEqual(proof['sha256'], p.digest(raw))
            select.assert_called_once_with(self.aone, '.aoneci/ci-certify.yml')
            pipeline.assert_called_once_with(367038, '.aoneci/ci-certify.yml')
            query.assert_called_once_with('run', 'list', '--pipeline', 367038, '--commit', self.source,
                                          '--status', 'SUCCESS', '--per-page', 20, '--page', 1)
            read.assert_called_once_with(self.aone, 90)
            for invalid in ({'revision': self.old}, {'ref': 'refs/heads/feature'}, {'pipelineId': 999},
                            {'status': 'FAILED'}, {'isFinished': False}, {'triggerMode': 'MR'}):
                with patch.dict(run, invalid), self.assertRaisesRegex(p.RecoveryError, '补跑全量认证'):
                    local.reuse_certification(self.aone, context, self.internal)
            for invalid in ({'scope': 'documentation'}, {'schemaVersion': 2}, {'repository': 'other/repo'},
                            {'expiresAt': p.stamp(p.now() - timedelta(seconds=1))},
                            {'pipeline': {**cert['pipeline'], 'runId': '92'}},
                            {'pipeline': {**cert['pipeline'], 'attempt': 2}}):
                with patch.object(local, 'certification_bytes', return_value=p.canonical({**cert, **invalid})), \
                        self.assertRaisesRegex(p.RecoveryError, '补跑全量认证'):
                    local.reuse_certification(self.aone, context, self.internal)
            query.return_value = []
            with self.assertRaisesRegex(p.RecoveryError, '补跑全量认证'):
                local.reuse_certification(self.aone, context, self.internal)

    def test_reused_certificate_recovery_keeps_original_evidence(self):
        context = local.resolve(self.aone, self.url(200))
        context['certification']['jobs'] = []
        proof = {'schemaVersion': 1, 'valid': True, 'promotionRunId': 200, 'requestRunId': 100,
                 'certificationRunId': 90, 'certification': self.cert, 'sha256': 'c' * 64}
        self.aone.rows[90] = {'id': 90}

        def download(run_id, name, destination):
            self.assertEqual((run_id, name), (200, 'github-promotion-plan'))
            with zipfile.ZipFile(destination, 'w') as archive:
                archive.writestr('certification-verification.json', p.canonical(proof))

        with patch.object(self.aone, 'download', side_effect=download), patch.object(self.aone, 'pipeline'), \
                patch.object(local, 'configured_pipeline', return_value=367038), \
                patch.object(local, 'verify_master_certification', return_value=(self.cert, 'c' * 64)) as verify:
            self.assertEqual(local.certification(self.aone, context, self.internal), (self.cert, 'c' * 64))
            verify.assert_called_once_with(self.aone, {'id': 90}, 367038, self.source, self.internal)
            with patch.dict(proof, requestRunId=101), self.assertRaisesRegex(p.RecoveryError, '未绑定原晋级申请'):
                local.certification(self.aone, context, self.internal)
            with patch.dict(proof, sha256='0' * 64), self.assertRaisesRegex(p.RecoveryError, '证书已变化'):
                local.certification(self.aone, context, self.internal)

    def test_manual_rerun_resolves_original_used_identity(self):
        context = local.resolve(self.aone, self.url(201))
        self.assertEqual(context["promotionRunUrl"], self.url(200))
        self.assertEqual(context["certification"]["status"], "FAILED")
        local.certification(self.aone, context, self.internal)

    def test_retry_failed_jobs_proves_issuer_via_platform_chain_and_original_bytes(self):
        retry = copy.deepcopy(self.aone.rows[100])
        retry.update(id=101, rerunInfo={"rerunFrom": 100})
        for job in retry["jobs"]:
            job["pipelineRunId"] = 101
        self.aone.rows[101] = retry
        self.aone.rows[200]["parent"] = self.aone.rows[201]["parent"] = 101
        context = local.resolve(self.aone, self.url(201))
        raw = p.canonical(self.cert)
        with patch.object(local, "certification_bytes", return_value=raw) as read:
            result = self.local_run("inspect")
            self.assertEqual(result["certificationRunId"], 100)
            self.assertEqual(result["parentRunId"], 101)
            self.assertEqual([c.args[1] for c in read.call_args_list], [101, 100])
        with patch.object(local, "certification_bytes", side_effect=[raw, raw + b" "]):
            with self.assertRaisesRegex(p.RecoveryError, "认证制品"):
                local.certification(self.aone, context, self.internal)
        with patch.object(local, "certification_bytes", return_value=raw):
            for change in ({"pipelineId": 11}, {"revision": "f" * 40}, {"ref": "refs/heads/other"}):
                with patch.dict(self.aone.rows[100], change), self.assertRaisesRegex(p.RecoveryError, "重跑链"):
                    local.certification(self.aone, context, self.internal)
            with patch.dict(context["certification"], rerunInfo={"rerunFrom": 101}), self.assertRaisesRegex(p.RecoveryError, "原始运行"):
                local.certification(self.aone, context, self.internal)
            self.aone.rows[100]["jobs"][0]["status"] = "FAILED"
            with self.assertRaisesRegex(p.RecoveryError, "任务状态不一致"):
                local.certification(self.aone, context, self.internal)
        self.assertEqual(self.api.writes, [])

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
        for refs in ({"main": "f" * 40}, {p.promotion_branch(self.receipt, self.candidate): "f" * 40}):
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
        p.git(self.candidate_dir, "push", "--quiet", self.bare, self.candidate + ":refs/heads/" + p.promotion_branch(self.receipt, self.candidate))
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
        p.git(self.candidate_dir, "push", "--quiet", self.bare, self.candidate + ":refs/heads/" + p.promotion_branch(self.receipt, self.candidate))
        before = self.api.writes[:]
        with patch.object(local, "github_checkout", self.checkout), patch.object(local, "fetch_internal", side_effect=AssertionError("must not fetch")):
            value = local.recover("resume", self.url(201), root=self.internal, aone=self.aone, api=self.api, wait_seconds=0)
        self.assertEqual(value["status"], "awaiting-checks")
        self.assertEqual(self.api.writes, before)

    def test_failed_github_checks_are_reported_without_new_writes(self):
        p.write_promotion(self.api, self.receipt, self.candidate)
        p.git(self.candidate_dir, "push", "--quiet", self.bare, self.candidate + ":refs/heads/" + p.promotion_branch(self.receipt, self.candidate))
        self.api.failed = ["Node SDK"]
        before = self.api.writes[:]
        value = self.local_run("status")
        self.assertEqual(value["status"], "failed-checks")
        self.assertEqual(self.api.writes, before)

    def test_admission_signs_verified_platform_certification_without_github(self):
        self.aone.rows[300]["params"] = {"promotion_run_url": self.url(201), "expected_public_base": self.base,
                                         "previous_internal_commit": self.old}
        with patch.object(local, "fetch_internal", return_value=self.source), \
             patch.dict(os.environ, {"AONE_SOURCE_BRANCH": "master", "AONE_SOURCE_REPOSITORY": p.INTERNAL_REPOSITORY,
                                     "PROMOTION_BACKEND": "github", "PROMOTION_ACTOR": self.receipt["promotionActor"],
                                     "WUYING_PROMOTION_SIGNING_PRIVATE_KEY": self.private}):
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

    def trusted_writer(self, **extra_inputs):
        payload = {"candidate_ref": p.staging_branch(self.receipt), "candidate_sha": self.candidate,
                   "receipt": base64.b64encode(p.canonical(self.receipt)).decode(),
                   "signature": base64.b64encode(self.signature).decode(), **extra_inputs}
        env = {"GITHUB_ACTIONS": "true", "GITHUB_REF": "refs/heads/main", "GITHUB_REPOSITORY": p.REPOSITORY,
               "PROMOTION_BACKEND": "github", "GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_RUN_ID": "500",
               "PROMOTION_ACTOR": self.receipt["promotionActor"], "GITHUB_SHA": self.base,
               "GITHUB_APP_PRIVATE_KEY": "synthetic-only"}
        real_git = p.git
        def offline_git(directory, *args, **kwargs):
            if args[:3] == ("remote", "add", "origin"):
                args = (*args[:3], self.bare)
            return real_git(directory, *args, **kwargs)
        with patch.object(p, "git", side_effect=offline_git), patch.dict(os.environ, {}, clear=False):
            return writer.write_from_event({"inputs": payload}, env, api=self.api, public_key=self.key)

    def test_trusted_workflow_verifies_real_objects_before_bot_identity(self):
        staging = p.staging_branch(self.receipt)
        p.git(self.candidate_dir, "push", "--quiet", self.bare, self.candidate + ":refs/heads/" + staging)
        with patch("bootstrap_github.installation_token", return_value="synthetic-only") as issue:
            result = self.trusted_writer()
        self.assertIs(result["workflowsChanged"], False)
        self.assertEqual(issue.call_args.kwargs, {"promotion_actor": p.MAINTENANCE_ACTOR, "workflows_changed": False})
        self.assertEqual(result["status"], "awaiting-checks")
        self.assertEqual(self.api.writes, ["branch", "pr", "auto-merge"])
        self.assertFalse((self.root / "candidate-code-executed").exists())

    def test_shared_workflow_scope_cannot_be_overridden_or_granted_by_dispatch(self):
        from bootstrap_github import BootstrapError
        self.shared_candidate(workflow=True)
        self.assertIs(self.local_run("inspect")["workflowsChanged"], True)
        with patch("bootstrap_github.installation_token", return_value="synthetic-only") as issue:
            with self.assertRaisesRegex(p.RecoveryError, "字段"):
                self.trusted_writer(workflowsChanged="false")
            with self.assertRaisesRegex(p.RecoveryError, "候选上传后已改变"):
                self.trusted_writer(candidate_sha="f" * 40)
            issue.assert_not_called()
            issue.side_effect = BootstrapError("安装缺少 Workflows 写权限")
            with self.assertRaisesRegex(p.RecoveryError, "Workflows"):
                self.trusted_writer()
            self.assertEqual(self.api.writes, [])
            issue.side_effect = None
            result = self.trusted_writer()
            self.assertEqual(issue.call_count, 2)
            for args in issue.call_args_list:
                self.assertEqual(args.kwargs, {"promotion_actor": p.SHARED_ACTOR, "workflows_changed": True})
        self.assertIs(result["workflowsChanged"], True)
        self.assertEqual(result["publicBranch"], "promote/" + self.candidate)
        self.assertEqual(self.api.writes, ["branch", "pr", "auto-merge"])
        self.assertFalse((self.root / "candidate-code-executed").exists())


if __name__ == "__main__":
    unittest.main()
