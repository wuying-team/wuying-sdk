#!/usr/bin/env python3
"""迁移契约离线测试：仅临时本地 Git 仓库和模拟 API，不访问 GitHub。"""
import contextlib
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import call, patch

import bootstrap_github as boot


class FakeAPI:
    def __init__(self, remote, base):
        self.remote = remote
        self.base = base
        self.open = False
        self.created = []
        self.preflights = 0
        self.before_check = None
        self.fail_create = False

    def open_promotions(self):
        self.preflights += 1
        if self.before_check:
            self.before_check(self.preflights)
        return self.open

    def create_pr(self, branch, source, tree, pipeline):
        self.created.append(branch)
        if self.fail_create:
            raise ValueError("模拟 PR 请求超时")
        candidate = boot.git(self.remote, "rev-parse", "refs/heads/" + branch)
        self.open = True
        return {"state": "open", "head": {"sha": candidate}, "base": {"sha": self.base},
                "user": {"type": "Bot"}, "auto_merge": None,
                "html_url": "https://github.com/wuying-team/wuying-sdk/pull/1"}


class BootstrapTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="wuying-bootstrap-test-")
        self.work = Path(self.temp.name)
        self.root = self.work / "internal"
        self.root.mkdir()
        boot.git(self.root, "init", "--quiet", "--initial-branch=master")
        (self.root / ".gitignore").write_text(".ci-results/\n*.lock\n")
        (self.root / "sdk.lock").write_text("必须保留的锁文件\n")
        (self.root / "README.md").write_text("新 SDK 根目录\n")
        (self.root / "docs-site").mkdir()
        (self.root / "docs-site/README.md").write_text("迁入的文档\n")
        self.commit(self.root, "内网基线")
        (self.root / "sdk.mjs").write_text("export const sdk = 1;\n")
        self.source = self.commit(self.root, "内网源码")
        self.tree = boot.git(self.root, "rev-parse", "HEAD^{tree}")
        self.internal_remote = self.work / "internal.git"
        boot.git(self.work, "clone", "--quiet", "--bare", self.root, self.internal_remote)
        boot.git(self.root, "remote", "add", "origin", self.internal_remote)

        self.seed = self.work / "docs"
        self.seed.mkdir()
        boot.git(self.seed, "init", "--quiet", "--initial-branch=main")
        (self.seed / "old-doc.mdx").write_text("公开旧文档\n")
        self.commit(self.seed, "旧公开文档")
        (self.seed / "README.md").write_text("旧文档仓\n")
        self.base = self.commit(self.seed, "文档说明")
        self.public = self.work / "public.git"
        boot.git(self.work, "clone", "--quiet", "--bare", self.seed, self.public)
        self.api = FakeAPI(self.public, self.base)
        self.env = {"SOURCE_SHA": self.source, "EXPECTED_SOURCE_SHA": self.source,
                    "EXPECTED_PUBLIC_SHA": self.base, "SOURCE_BRANCH": "master",
                    "AONE_TRIGGER_MODE": "MANUAL", "PROMOTION_DRY_RUN": "true",
                    "AONE_PIPELINE_RUN_ID": "100", "GITHUB_REPOSITORY": boot.REPOSITORY,
                    "AONE_PIPELINE_URL": "https://code.alibaba-inc.com/ytz/wuying-sdk/ci/pipelines/1/runs/100",
                    "PUBLICATION_APPROVED": "true", "DOCS_SITE_READY": "true"}

    def tearDown(self):
        self.temp.cleanup()

    def commit(self, repo, message):
        boot.git(repo, "add", "--force", "--all")
        boot.git(repo, "-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid",
                 "commit", "--quiet", "-m", message)
        return boot.git(repo, "rev-parse", "HEAD")

    def run_bootstrap(self):
        return boot.bootstrap(self.root, self.env, self.api, str(self.public), dict(os.environ))

    def refs(self):
        return boot.git(self.public, "show-ref")

    def test_dry_run_exact_tree_without_remote_writes_or_token(self):
        before = self.refs()
        with patch.object(boot, "installation_token", side_effect=AssertionError("预演不应取密钥")):
            mapping = self.run_bootstrap()
        self.assertEqual(mapping["status"], "dry-run-passed")
        self.assertEqual(mapping["internalTree"], self.tree)
        self.assertEqual(mapping["publicBase"], self.base)
        self.assertEqual(mapping["triggerMode"], "MANUAL")
        self.assertFalse(mapping["agentBootstrapApproved"])
        self.assertEqual(self.refs(), before)
        self.assertEqual(self.api.created, [])
        self.assertIn("dry-run-passed", (self.root / ".ci-results/bootstrap/mapping.json").read_text())

    def test_write_one_snapshot_preserves_public_history_not_internal_history(self):
        self.env["PROMOTION_DRY_RUN"] = "false"
        mapping = self.run_bootstrap()
        candidate = mapping["publicCommit"]
        self.assertEqual(mapping["status"], "pr-created-awaiting-review")
        self.assertEqual(boot.git(self.public, "rev-parse", "main"), self.base)
        self.assertEqual(boot.git(self.public, "rev-parse", candidate + "^@"), self.base)
        self.assertEqual(boot.git(self.public, "rev-parse", candidate + "^{tree}"), self.tree)
        self.assertEqual(boot.git(self.public, "rev-list", "--count", self.base + ".." + candidate), "1")
        message = boot.git(self.public, "log", "-1", "--format=%B", candidate)
        self.assertIn("Internal-Commit: " + self.source, message)
        files = boot.git(self.public, "ls-tree", "-r", "--name-only", candidate).splitlines()
        self.assertNotIn("old-doc.mdx", files)
        self.assertIn("docs-site/README.md", files)
        self.assertIn("sdk.lock", files)
        ancestors = boot.git(self.public, "rev-list", candidate).splitlines()
        self.assertNotIn(self.source, ancestors)
        self.assertEqual(len(self.api.created), 1)
        self.assertEqual(self.api.preflights, 2)

    def test_invalid_inputs_and_missing_approval_fail_before_api(self):
        for key, value in (("EXPECTED_SOURCE_SHA", "a" * 40), ("EXPECTED_PUBLIC_SHA", ""),
                           ("SOURCE_SHA", "0" * 40), ("SOURCE_BRANCH", "feature/test"),
                           ("AONE_TRIGGER_MODE", "PUSH"), ("GITHUB_REPOSITORY", "other/repo"),
                           ("PROMOTION_DRY_RUN", "yes"), ("AONE_PIPELINE_RUN_ID", "../100"),
                           ("AONE_PIPELINE_URL", "https://example.invalid")):
            with self.subTest(key=key), patch.dict(self.env, {key: value}), self.assertRaises(ValueError):
                self.run_bootstrap()
        for key in ("PUBLICATION_APPROVED", "DOCS_SITE_READY"):
            with self.subTest(key=key), patch.dict(self.env, {"PROMOTION_DRY_RUN": "false", key: "false"}), \
                    self.assertRaises(ValueError):
                self.run_bootstrap()
        self.assertEqual(self.api.preflights, 0)
        self.assertEqual(self.api.created, [])

    def test_agent_requires_explicit_approval_even_for_dry_run(self):
        before = self.refs()
        for dry in ("true", "false"):
            for approval in (None, "false", "TRUE", "1", "", "yes"):
                env = dict(self.env, AONE_TRIGGER_MODE="AGENT", PROMOTION_DRY_RUN=dry)
                if approval is not None:
                    env["AGENT_BOOTSTRAP_APPROVED"] = approval
                with self.subTest(dry=dry, approval=approval), \
                        patch.object(boot, "installation_token") as auth, self.assertRaises(ValueError):
                    boot.bootstrap(self.root, env, self.api, str(self.public), dict(os.environ))
                auth.assert_not_called()
        self.assertEqual(self.refs(), before)
        self.assertEqual(self.api.preflights, 0)
        self.assertEqual(self.api.created, [])

    def test_authorized_agent_preserves_dry_run_and_exact_snapshot_contract(self):
        self.env.update(AONE_TRIGGER_MODE="AGENT", AGENT_BOOTSTRAP_APPROVED="true")
        before = self.refs()
        with patch.object(boot, "installation_token", side_effect=AssertionError("预演不应取密钥")):
            preview = self.run_bootstrap()
        self.assertEqual(preview["status"], "dry-run-passed")
        self.assertEqual(preview["triggerMode"], "AGENT")
        self.assertTrue(preview["agentBootstrapApproved"])
        self.assertEqual(self.refs(), before)
        self.assertEqual(self.api.created, [])
        self.env["PROMOTION_DRY_RUN"] = "false"
        mapping = self.run_bootstrap()
        self.assertEqual(mapping["status"], "pr-created-awaiting-review")
        self.assertEqual(mapping["triggerMode"], "AGENT")
        self.assertTrue(mapping["agentBootstrapApproved"])
        candidate = mapping["publicCommit"]
        self.assertEqual(boot.git(self.public, "rev-parse", candidate + "^{tree}"), self.tree)
        self.assertEqual(boot.git(self.public, "rev-parse", candidate + "^@"), self.base)
        self.assertEqual(boot.git(self.public, "rev-parse", "main"), self.base)
        self.assertEqual(len(self.api.created), 1)
        audit = json.loads((self.root / ".ci-results/bootstrap/mapping.json").read_text())
        self.assertEqual(audit, mapping)
        self.assertNotIn('GITHUB_APP_PRIVATE_KEY', json.dumps(audit))
        self.assertNotIn('GITHUB_READ_TOKEN', json.dumps(audit))

    def test_task_approval_cannot_replace_one_time_bootstrap_authority(self):
        before = self.refs()
        self.env.update(AONE_TRIGGER_MODE='AGENT', AGENT_TASK_APPROVED='true')
        with patch.object(boot, 'installation_token') as token, self.assertRaises(ValueError):
            self.run_bootstrap()
        token.assert_not_called()
        self.assertEqual(self.refs(), before)
        self.assertEqual(self.api.created, [])

    def test_agent_approval_never_allows_automatic_events_or_replaces_other_gates(self):
        before = self.refs()
        self.env.update(AGENT_BOOTSTRAP_APPROVED="true", PROMOTION_DRY_RUN="false")
        for trigger in ("PUSH", "MR", "MERGE_REQUEST", "SCHEDULE", "PIPELINE_RUN", "", "manual", "agent"):
            with self.subTest(trigger=trigger), patch.dict(self.env, AONE_TRIGGER_MODE=trigger), \
                    self.assertRaises(ValueError):
                self.run_bootstrap()
        self.env["AONE_TRIGGER_MODE"] = "AGENT"
        for key, value in (("EXPECTED_SOURCE_SHA", "a" * 40), ("EXPECTED_PUBLIC_SHA", ""),
                           ("SOURCE_BRANCH", "feature/test"), ("PUBLICATION_APPROVED", "false"),
                           ("DOCS_SITE_READY", "false")):
            with self.subTest(key=key), patch.dict(self.env, {key: value}), self.assertRaises(ValueError):
                self.run_bootstrap()
        self.assertEqual(self.refs(), before)
        self.assertEqual(self.api.preflights, 0)
        self.assertEqual(self.api.created, [])

    def test_agent_approval_is_default_denied_and_actual_trigger_is_forwarded(self):
        root = Path(__file__).resolve().parents[2]
        entry = (root / "docs/archive/cicd/legacy-aoneci/bootstrap-github.yml").read_text()
        param = entry.split("  agent_bootstrap_approved:\n", 1)[1].split("  publication_approved:", 1)[0]
        self.assertIn("    type: boolean\n    default: false\n", param)
        self.assertNotIn("\ntriggers:", entry)
        text = (root / ".aoneci/include/jobs/bootstrap-github.yaml").read_text()
        self.assertIn('AONE_TRIGGER_MODE: "${{pipeline.inst.triggerMode}}"', text)
        self.assertIn('AGENT_BOOTSTRAP_APPROVED: "${{params.agent_bootstrap_approved}}"', text)
        self.assertNotIn('AONE_TRIGGER_MODE=MANUAL', text)
        self.assertNotIn('AGENT_BOOTSTRAP_APPROVED=true', text)
        self.assertIn("needs: [admission-gate]", entry)

    def test_public_head_changed(self):
        self.env["EXPECTED_PUBLIC_SHA"] = "a" * 40
        with self.assertRaisesRegex(ValueError, "main 已变化"):
            self.run_bootstrap()
        self.assertEqual(self.api.created, [])

    def test_existing_promotion_record(self):
        (self.seed / "README.md").write_text("已晋级的公开仓\n")
        self.base = self.commit(self.seed, "晋级记录\n\nInternal-Commit: " + "a" * 40)
        boot.git(self.seed, "push", "--quiet", self.public, "main")
        self.env["EXPECTED_PUBLIC_SHA"] = self.base
        with self.assertRaisesRegex(ValueError, "已有晋级记录"):
            self.run_bootstrap()

    def test_open_promotion_and_orphan_branch_prevent_duplicate_write(self):
        self.api.open = True
        with self.assertRaisesRegex(ValueError, "开放"):
            self.run_bootstrap()
        self.api.open = False
        branch = "promote/bootstrap-" + self.source[:12] + "-100"
        boot.git(self.public, "update-ref", "refs/heads/" + branch, self.base)
        with self.assertRaisesRegex(ValueError, "分支已存在"):
            self.run_bootstrap()
        self.assertEqual(self.api.created, [])

    def test_dirty_source_and_checkout_mismatch(self):
        (self.root / "README.md").write_text("未提交变化\n")
        with self.assertRaisesRegex(ValueError, "未提交"):
            self.run_bootstrap()
        self.env["SOURCE_SHA"] = self.env["EXPECTED_SOURCE_SHA"] = "a" * 40
        with self.assertRaisesRegex(ValueError, "检出提交"):
            self.run_bootstrap()

    def test_source_not_in_master(self):
        boot.git(self.root, "switch", "--quiet", "-c", "feature/unmerged")
        (self.root / "unmerged.mjs").write_text("未合入\n")
        source = self.commit(self.root, "未合入源码")
        self.env.update(SOURCE_SHA=source, EXPECTED_SOURCE_SHA=source)
        with self.assertRaises(ValueError):
            self.run_bootstrap()
        self.assertEqual(self.api.preflights, 0)

    def test_snapshot_tree_mismatch_blocks_all_writes(self):
        original = boot.snapshot

        def corrupt(*args):
            public = original(*args)
            (public / "extra.mjs").write_text("意外生成内容\n")
            boot.git(public, "add", "--force", "--all")
            return public

        with patch.object(boot, "snapshot", side_effect=corrupt), \
                self.assertRaisesRegex(ValueError, "tree 不一致"):
            self.run_bootstrap()
        with patch.object(boot, "validate_source", return_value="a" * 40), \
                self.assertRaisesRegex(ValueError, "tree 不一致"):
            self.run_bootstrap()
        self.assertEqual(self.api.created, [])

    def test_import_whitespace_rejects_historical_lines_before_push(self):
        self.env['PROMOTION_DRY_RUN'] = 'false'
        (self.root / 'sdk.mjs').write_text('export const sdk = 1; \n')
        bad = self.commit(self.root, '历史空白')
        (self.root / 'clean.txt').write_text('clean\n')
        source = self.commit(self.root, '后续干净变更')
        boot.git(self.root, 'push', '--quiet', self.internal_remote, 'master')
        self.env.update(SOURCE_SHA=source, EXPECTED_SOURCE_SHA=source)
        boot.check_whitespace(self.root, bad, source)
        before = self.refs()
        with self.assertRaisesRegex(ValueError, '空白错误'):
            self.run_bootstrap()
        self.assertEqual(self.refs(), before)
        self.assertEqual(self.api.created, [])
        audit = json.loads((self.root / '.ci-results/bootstrap/mapping.json').read_text())
        self.assertEqual(audit['phase'], 'import-whitespace')
        self.assertEqual(audit['status'], 'failed-preflight')

    def test_candidate_parent_mismatch_blocks_all_writes(self):
        original = boot.git

        def wrong_parent(root, *args, **kwargs):
            if args[0] == "rev-parse" and str(args[-1]).endswith("^@"):
                return self.source
            return original(root, *args, **kwargs)

        with patch.object(boot, "git", side_effect=wrong_parent), \
                self.assertRaisesRegex(ValueError, "公开父提交"):
            self.run_bootstrap()
        self.assertEqual(self.api.created, [])

    def test_second_preflight_catches_concurrent_promotion(self):
        self.env["PROMOTION_DRY_RUN"] = "false"
        self.api.before_check = lambda count: setattr(self.api, "open", count == 2)
        before = self.refs()
        with self.assertRaisesRegex(ValueError, "开放"):
            self.run_bootstrap()
        self.assertEqual(self.refs(), before)
        self.assertEqual(self.api.created, [])

    def test_partial_success_is_audited_without_retry(self):
        self.env["PROMOTION_DRY_RUN"] = "false"
        self.api.fail_create = True
        with self.assertRaisesRegex(ValueError, "超时"):
            self.run_bootstrap()
        audit = json.loads((self.root / ".ci-results/bootstrap/mapping.json").read_text())
        self.assertEqual(audit["status"], "failed-pr-requested")
        self.assertIsNotNone(audit["publicCommit"])
        self.assertEqual(len(self.api.created), 1)
        with self.assertRaisesRegex(ValueError, "分支已存在"):
            self.run_bootstrap()
        self.assertEqual(len(self.api.created), 1)
        self.env["AONE_PIPELINE_RUN_ID"] = "101"
        self.env["AONE_PIPELINE_URL"] = self.env["AONE_PIPELINE_URL"].replace("/100", "/101")
        with self.assertRaisesRegex(ValueError, "残留"):
            self.run_bootstrap()
        self.assertEqual(len(self.api.created), 1)

    def test_merged_bootstrap_prevents_reinitialization(self):
        self.env["PROMOTION_DRY_RUN"] = "false"
        mapping = self.run_bootstrap()
        boot.git(self.public, "update-ref", "refs/heads/main", mapping["publicCommit"])
        self.env["EXPECTED_PUBLIC_SHA"] = mapping["publicCommit"]
        self.env["PROMOTION_DRY_RUN"] = "true"
        self.api.open = False
        with self.assertRaisesRegex(ValueError, "已有晋级记录"):
            self.run_bootstrap()
        self.assertEqual(len(self.api.created), 1)

    def test_main_moves_after_push_preserves_branch_without_creating_pr(self):
        self.env["PROMOTION_DRY_RUN"] = "false"
        original = boot.git

        def advance(root, *args, **kwargs):
            result = original(root, *args, **kwargs)
            if args[0] == "push":
                (self.seed / "README.md").write_text("并发更新公开 main\n")
                self.commit(self.seed, "并发公开更新")
                original(self.seed, "push", "--quiet", self.public, "main")
            return result

        with patch.object(boot, "git", side_effect=advance), self.assertRaisesRegex(ValueError, "main 已前进"):
            self.run_bootstrap()
        mapping = json.loads((self.root / ".ci-results/bootstrap/mapping.json").read_text())
        self.assertEqual(mapping["status"], "failed-branch-pushed")
        self.assertEqual(self.api.created, [])
        self.assertEqual(boot.git(self.public, "rev-parse", "refs/heads/" + mapping["publicBranch"]), mapping["publicCommit"])

    def test_no_main_is_not_treated_as_empty_import(self):
        boot.git(self.public, "update-ref", "-d", "refs/heads/main")
        with self.assertRaises(ValueError):
            self.run_bootstrap()
        self.assertEqual(self.api.created, [])

    def test_pr_pagination_checks_beyond_first_page(self):
        api = boot.GitHubAPI()
        first = [{"head": {"ref": "feature/test"}}] * 100
        second = [{"head": {"ref": "promote/other"}}]
        with patch.object(api, "request", side_effect=[first, second]) as request:
            self.assertTrue(api.open_promotions())
            self.assertEqual(request.call_count, 2)
            self.assertIn("page=2", request.call_args.args[1])
            self.assertNotIn("base=", request.call_args.args[1])

    def test_git_errors_and_timeouts_use_only_fixed_diagnostics(self):
        marker = "FAKE_SECRET_MUST_NOT_LEAK"
        cases = (("Could not resolve host", "dns"),
                 ("SSL certificate problem", "tls"),
                 ("Authentication failed", "authentication"),
                 ("requested URL returned error: 403", "permission"),
                 ("repository not found", "repository-unavailable"),
                 ("Operation timed out", "timeout"),
                 ("Failed to connect", "connection"),
                 ("couldn't find remote ref", "ref"),
                 ("unexpected remote error", "unclassified"))
        for message, category in cases:
            stderr = (message + " https://user:" + marker + "@example.invalid").encode()
            result = subprocess.CompletedProcess([], 128, b"", stderr)
            with self.subTest(category=category), patch.object(boot.subprocess, "run", return_value=result):
                with self.assertRaises(boot.BootstrapError) as caught:
                    boot.git(self.root, "fetch", "https://example.invalid", env={"TOKEN": marker})
                self.assertEqual(caught.exception.diagnostic,
                                 {"operation": "fetch", "category": category, "exitCode": 128})
                self.assertNotIn(marker, str(caught.exception))
                self.assertNotIn("example.invalid", str(caught.exception))
        timeout = subprocess.TimeoutExpired(["git", marker], 300, output=marker.encode(), stderr=marker.encode())
        with patch.object(boot.subprocess, "run", side_effect=timeout):
            with self.assertRaises(boot.BootstrapError) as caught:
                boot.git(self.root, "fetch", "origin")
        self.assertEqual(caught.exception.diagnostic,
                         {"operation": "fetch", "category": "timeout", "exitCode": None})
        self.assertNotIn(marker, str(caught.exception))

    def test_source_failure_replaces_successful_dry_run_audit_before_auth(self):
        self.run_bootstrap()
        self.env["PROMOTION_DRY_RUN"] = "false"
        diagnostic = {"operation": "fetch", "category": "authentication", "exitCode": 128}
        original = boot.git

        def fail_source(root, *args, **kwargs):
            if root == self.root and args[0] == "fetch":
                raise boot.BootstrapError("Git 操作失败：fetch", diagnostic)
            return original(root, *args, **kwargs)

        before = self.refs()
        output = io.StringIO()
        with patch.object(boot, "git", side_effect=fail_source), \
                patch.object(boot, "installation_token") as auth, contextlib.redirect_stdout(output):
            with self.assertRaises(boot.BootstrapError):
                boot.bootstrap(self.root, self.env)
        auth.assert_not_called()
        audit = json.loads((self.root / ".ci-results/bootstrap/mapping.json").read_text())
        self.assertFalse(audit["dryRun"])
        self.assertEqual(audit["status"], "failed-preflight")
        self.assertEqual(audit["phase"], "source-validation")
        self.assertEqual(audit["failure"], diagnostic)
        self.assertIsNone(audit["internalTree"])
        self.assertIsNone(audit["publicCommit"])
        self.assertIn("source-validation", output.getvalue())
        self.assertEqual(self.refs(), before)

    def test_app_failure_is_audited_without_exception_or_credentials(self):
        self.run_bootstrap()
        self.env["PROMOTION_DRY_RUN"] = "false"
        marker = "FAKE_SECRET_MUST_NOT_LEAK"
        self.env["GITHUB_APP_PRIVATE_KEY"] = marker
        before = self.refs()
        output = io.StringIO()
        with patch.object(boot, "installation_token", side_effect=ValueError(marker)), \
                contextlib.redirect_stdout(output), self.assertRaises(ValueError):
            boot.bootstrap(self.root, self.env)
        raw = (self.root / ".ci-results/bootstrap/mapping.json").read_text()
        audit = json.loads(raw)
        self.assertEqual(audit["status"], "failed-preflight")
        self.assertEqual(audit["phase"], "app-token")
        self.assertEqual(audit["failure"], {"category": "operation-failed"})
        self.assertIsNone(audit["publicCommit"])
        self.assertNotIn(marker, raw + output.getvalue())
        self.assertEqual(self.refs(), before)

    def test_fetch_phases_are_distinct_and_stop_before_remote_writes(self):
        self.env["PROMOTION_DRY_RUN"] = "false"
        original = boot.git
        cases = (("source-revalidation", True, 2),
                 ("public-preflight", False, 1),
                 ("public-revalidation", False, 2))
        for phase, internal, fail_at in cases:
            count = 0
            before = self.refs()

            def fail_fetch(root, *args, **kwargs):
                nonlocal count
                if args[0] == "fetch" and (root == self.root) == internal:
                    count += 1
                    if count == fail_at:
                        raise boot.BootstrapError("Git 操作失败：fetch",
                                                 {"operation": "fetch", "category": "connection", "exitCode": 128})
                return original(root, *args, **kwargs)

            with self.subTest(phase=phase), patch.object(boot, "git", side_effect=fail_fetch), \
                    self.assertRaises(boot.BootstrapError):
                self.run_bootstrap()
            audit = json.loads((self.root / ".ci-results/bootstrap/mapping.json").read_text())
            self.assertEqual(audit["status"], "failed-preflight")
            self.assertEqual(audit["phase"], phase)
            self.assertEqual(audit["failure"]["category"], "connection")
            self.assertEqual(self.refs(), before)
            self.assertEqual(self.api.created, [])

    def test_push_response_uncertain_preserves_audit_and_blocks_new_run(self):
        self.env["PROMOTION_DRY_RUN"] = "false"
        original = boot.git

        def uncertain_push(root, *args, **kwargs):
            result = original(root, *args, **kwargs)
            if args[0] == "push":
                raise boot.BootstrapError("Git 操作失败：push",
                                         {"operation": "push", "category": "timeout", "exitCode": None})
            return result

        with patch.object(boot, "git", side_effect=uncertain_push), self.assertRaises(boot.BootstrapError):
            self.run_bootstrap()
        audit = json.loads((self.root / ".ci-results/bootstrap/mapping.json").read_text())
        self.assertEqual(audit["status"], "failed-push-requested")
        self.assertEqual(audit["phase"], "branch-push")
        self.assertEqual(boot.git(self.public, "rev-parse", "refs/heads/" + audit["publicBranch"]),
                         audit["publicCommit"])
        self.assertEqual(self.api.created, [])
        self.env["AONE_PIPELINE_RUN_ID"] = "101"
        self.env["AONE_PIPELINE_URL"] = self.env["AONE_PIPELINE_URL"].replace("/100", "/101")
        with self.assertRaisesRegex(boot.BootstrapError, "残留"):
            self.run_bootstrap()
        self.assertEqual(self.api.created, [])

    def test_official_proxy_is_pinned_before_preflight_without_app_credentials(self):
        job = Path(__file__).resolve().parents[2] / ".aoneci/include/jobs/bootstrap-github.yaml"
        text = job.read_text()
        proxy = "uses: setup-github-proxy@1.0.3"
        self.assertEqual(text.count(proxy), 1)
        self.assertLess(text.index("yum -y install git openssl tar python3"), text.index(proxy))
        self.assertLess(text.index(proxy), text.index("PROMOTION_DRY_RUN=true"))
        before_auth, auth = text.split('  - name: "经授权创建迁移分支与 PR"', 1)
        self.assertNotIn("secrets.", before_auth)
        self.assertNotIn("GITHUB_APP_PRIVATE_KEY", before_auth)
        for name in ("ID", "INSTALLATION_ID", "PRIVATE_KEY"):
            self.assertIn("${{secrets.WUYING_GITHUB_APP_" + name + "}}", auth)
        self.assertIn('if [ "$EXECUTE_BOOTSTRAP" = "true" ]; then', auth)
        self.assertIn("PROMOTION_DRY_RUN=false", auth)
        self.assertEqual(boot.PUBLIC_REMOTE, "https://github.com/wuying-team/wuying-sdk.git")

    def test_bootstrap_artifact_retention_matches_component_limit(self):
        job = Path(__file__).resolve().parents[2] / ".aoneci/include/jobs/bootstrap-github.yaml"
        text = job.read_text()
        self.assertIn("retention-days: 90", text)
        self.assertNotIn("retention-days: 365", text)
        self.assertIn("when: ${{always()}}", text)
        self.assertIn("if-no-files-found: error", text)


    def test_app_key_is_signed_in_memory_with_restricted_token_permissions(self):
        # 测试密钥由 OpenSSL 临时生成，与用户身份和真实凭据无关，也不写文件。
        generated = subprocess.run(["openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048"],
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True).stdout.decode()
        env = {"GITHUB_APP_ID": "1", "GITHUB_APP_INSTALLATION_ID": "2", "GITHUB_APP_PRIVATE_KEY": generated}
        with patch.object(boot.GitHubAPI, "request", return_value={"token": "fake-test-token"}) as request:
            self.assertEqual(boot.installation_token(env), "fake-test-token")
        payload = request.call_args.args[2]
        self.assertEqual(payload["repositories"], ["wuying-sdk"])
        self.assertEqual(payload["permissions"], {"contents": "write", "pull_requests": "write", "workflows": "write"})


class InstallationTokenTests(unittest.TestCase):
    def setUp(self):
        self.env = {"GITHUB_APP_ID": "1", "GITHUB_APP_INSTALLATION_ID": "2",
                    "GITHUB_APP_PRIVATE_KEY": "fixture-only", "GITHUB_REPOSITORY": "other/ignored",
                    "GITHUB_APP_PERMISSIONS": '{"administration":"write"}', "WORKFLOWS_CHANGED": "true",
                    "SHARED_ACTOR": "other[bot]", "MAINTENANCE_ACTOR": "other[bot]"}
        self.p = SimpleNamespace(REPOSITORY="wuying-team/Fixture.sdk-2",
                                 SHARED_ACTOR="wuying-team-publisher[bot]",
                                 MAINTENANCE_ACTOR="wuying-sdk-promotion[bot]")
        self.transport_basic = {"contents": "write", "pull_requests": "read"}
        self.transport = {**self.transport_basic, "workflows": "write"}
        self.installation = {"id": 2, "account": {"login": "wuying-team", "type": "Organization"}}
        self.approved = {**self.installation, "permissions": {"workflows": "write"}}
        self.checks = [call("GET", "/app"), call("GET", "/repos/wuying-team/Fixture.sdk-2/installation")]

    def issue(self, *responses, **kwargs):
        def sign(command, *, pass_fds, **options):
            fd, = pass_fds
            self.assertEqual(command, ["openssl", "dgst", "-sha256", "-sign", "/dev/fd/" + str(fd)])
            self.assertEqual(os.read(fd, 8192), b"fixture-only")
            return subprocess.CompletedProcess(command, 0, b"fixture-signature")

        with patch.dict("sys.modules", promotion_recovery=self.p), \
                patch.object(boot.subprocess, "run", side_effect=sign), \
                patch.object(boot, "GitHubAPI", autospec=True) as api:
            self.request = api.return_value.request
            self.request.side_effect = [*responses, {"token": "fixture-token"}]
            return boot.installation_token(self.env, **kwargs)

    def assert_scoped(self, app, expected, **kwargs):
        targets = (self.approved,) if "workflows" in expected else (self.installation, self.approved)
        for target in targets:
            with self.subTest(target=target):
                self.assertEqual(self.issue(app, target, **kwargs), "fixture-token")
                self.assertEqual(self.request.call_args_list, self.checks + [
                    call("POST", "/app/installations/2/access_tokens", {
                        "repositories": ["Fixture.sdk-2"], "permissions": expected})])

    def assert_denied(self, *responses, **kwargs):
        with self.assertRaises(boot.BootstrapError) as caught:
            self.issue(*responses, **kwargs)
        self.assertEqual(self.request.call_args_list, self.checks[:len(responses)])
        return str(caught.exception)

    def test_bootstrap_keeps_original_scope_without_recovery_checks(self):
        self.assertEqual(self.issue(), "fixture-token")
        self.request.assert_called_once_with("POST", "/app/installations/2/access_tokens", {
            "repositories": ["wuying-sdk"],
            "permissions": {"contents": "write", "pull_requests": "write", "workflows": "write"}})

    def test_promotion_permissions_follow_workflow_changes(self):
        ordinary = {"contents": "write", "pull_requests": "write"}
        changed = {**ordinary, "workflows": "write"}
        self.assert_scoped({"slug": "wuying-sdk-promotion"}, ordinary, promotion_actor=self.p.MAINTENANCE_ACTOR)
        self.assert_scoped({"slug": "wuying-sdk-promotion"}, changed,
                           promotion_actor=self.p.MAINTENANCE_ACTOR, workflows_changed=True)
        for maintenance in (self.p.MAINTENANCE_ACTOR, None, self.p.SHARED_ACTOR):
            with self.subTest(maintenance=maintenance):
                self.p.MAINTENANCE_ACTOR = maintenance
                self.assert_scoped({"slug": "wuying-team-publisher"}, ordinary,
                                   promotion_actor=self.p.SHARED_ACTOR, workflows_changed=False)
                self.assert_scoped({"slug": "wuying-team-publisher"}, changed,
                                   promotion_actor=self.p.SHARED_ACTOR, workflows_changed=True)

    def test_workflows_changed_requires_boolean_and_promotion_actor(self):
        for value in (None, 0, 1, "false", "true", [], {}):
            with self.subTest(value=value):
                self.assert_denied(promotion_actor=self.p.SHARED_ACTOR, workflows_changed=value)
        self.assert_denied(workflows_changed=True)
        self.assert_denied(permissions=self.transport, workflows_changed=True)

    def test_workflows_require_installation_approval_not_app_declaration(self):
        promotion = {"contents": "write", "pull_requests": "write", "workflows": "write"}
        for app, kwargs in (
                ({"slug": "wuying-team-publisher", "permissions": promotion},
                 {"promotion_actor": self.p.SHARED_ACTOR, "workflows_changed": True}),
                ({"slug": "wuying-sdk-promotion", "permissions": promotion},
                 {"promotion_actor": self.p.MAINTENANCE_ACTOR, "workflows_changed": True}),
                ({"slug": "fixture-transport", "permissions": self.transport}, {"permissions": self.transport})):
            for fields in ({}, {"permissions": None}, {"permissions": {}}, {"permissions": "fixture-only"},
                           {"permissions": {"workflows": "read"}}):
                with self.subTest(slug=app["slug"], fields=fields):
                    error = self.assert_denied(app, {**self.installation, **fields}, **kwargs)
                    self.assertIn("Workflows", error)
                    self.assertIn("批准", error)
                    self.assertNotIn("fixture-only", error)

    def test_roles_are_exclusive_and_only_configured_actors_are_accepted(self):
        self.assert_denied(permissions=self.transport, promotion_actor=self.p.SHARED_ACTOR)
        self.assert_denied(permissions={}, promotion_actor=self.p.SHARED_ACTOR)
        self.p.MAINTENANCE_ACTOR = None
        for actor in ("", False, "other[bot]", "wuying-sdk-promotion[bot]", "wuying-team-publisher",
                      "Wuying-team-publisher[bot]", "wuying-team-publisher[bot] "):
            with self.subTest(actor=actor):
                self.assert_denied(promotion_actor=actor)

    def test_promotion_requires_exact_app_slug(self):
        for app in (None, {}, {"slug": ""}, {"slug": "wuying-sdk-promotion"}, {"slug": "wuying-team-publisher[bot]"}):
            with self.subTest(app=app):
                self.assert_denied(app, promotion_actor=self.p.SHARED_ACTOR)

    def test_transport_requests_only_fixed_permissions(self):
        self.p.MAINTENANCE_ACTOR = None
        for actual in (self.transport, {**self.transport, "metadata": "read"}):
            for requested in (self.transport_basic, self.transport):
                with self.subTest(actual=actual, requested=requested):
                    self.assert_scoped({"slug": "fixture-transport", "permissions": actual}, requested,
                                       permissions=dict(requested))
        self.assert_denied(permissions={**self.transport, "metadata": "read"})
        self.assert_denied({"slug": "fixture-transport", "permissions": self.transport_basic},
                           permissions=self.transport_basic)

    def test_transport_excludes_legacy_shared_and_configured_maintenance_apps(self):
        self.p.MAINTENANCE_ACTOR = "fixture-maintenance[bot]"
        for slug in (None, "", "wuying-sdk-promotion", "wuying-team-publisher", "fixture-maintenance"):
            with self.subTest(slug=slug):
                self.assert_denied({"slug": slug, "permissions": self.transport}, permissions=self.transport)

    def test_transport_checks_both_requested_and_actual_permissions(self):
        for invalid in ({}, {**self.transport, "pull_requests": "write"}, {**self.transport, "metadata": "write"},
                        {**self.transport, "administration": "read"}, {**self.transport, "workflows": "read"}):
            with self.subTest(invalid=invalid):
                self.assert_denied(permissions=invalid)
                self.assert_denied({"slug": "fixture-transport", "permissions": invalid}, permissions=self.transport)

    def test_both_roles_require_a_single_team_repository(self):
        for repository in (None, "other/Fixture.sdk-2", "wuying-team-extra/repo", "wuying-team/",
                           "wuying-team/..", "wuying-team/a/b", "wuying-team/repo?other"):
            with self.subTest(repository=repository):
                self.p.REPOSITORY = repository
                self.assert_denied(permissions=self.transport)
                self.assert_denied(promotion_actor=self.p.SHARED_ACTOR)

    def test_both_roles_require_active_matching_organization_installation(self):
        for target in (None, {}, {**self.approved, "id": 3}, {**self.approved, "id": "2"},
                       {**self.approved, "suspended_at": "2026-01-01T00:00:00Z"},
                       {**self.approved, "suspended_by": {"login": "fixture"}},
                       {**self.approved, "account": {"login": "other", "type": "Organization"}},
                       {**self.approved, "account": {"login": "wuying-team", "type": "User"}}):
            with self.subTest(target=target):
                self.assert_denied({"slug": "fixture-transport", "permissions": self.transport}, target,
                                   permissions=self.transport)
                self.assert_denied({"slug": "wuying-team-publisher"}, target, promotion_actor=self.p.SHARED_ACTOR)


if __name__ == "__main__":
    unittest.main()
