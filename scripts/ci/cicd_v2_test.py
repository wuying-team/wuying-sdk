#!/usr/bin/env python3
import csv
import hashlib
import importlib.util
import json
import tempfile
import unittest
from unittest.mock import patch
from argparse import Namespace
from pathlib import Path


SCRIPT = Path(__file__).with_name("cicd_v2.py")
SPEC = importlib.util.spec_from_file_location("cicd_v2", SCRIPT)
v2 = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(v2)

COMMIT = "a" * 40
TREE = "b" * 40
NOW = "2026-12-08T10:00:00Z"
EXPIRES = "2099-01-07T10:00:00Z"


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(v2.canonical(value))


class CicdV2Tests(unittest.TestCase):
    def test_impact_selects_affected_tasks_and_dependencies(self):
        result = v2.impact(["packages/cli/src/main.ts"])
        selected = [item["task"] for item in result["selected"]]
        self.assertEqual(result["mode"], "affected")
        self.assertIn("cli-check", selected)
        self.assertIn("node-sdk-check", selected)
        self.assertIn("node-sdk-compatibility", selected)
        self.assertNotIn("go-sdk-check", selected)
        self.assertTrue(result["aoneParams"]["run_cli"])
        self.assertTrue(result["aoneParams"]["run_node"])
        self.assertFalse(result["aoneParams"]["run_go"])

    def test_common_change_selects_all_change_tasks(self):
        result = v2.impact(["scripts/ci/cicd_v2.py"])
        config = v2.load_tasks()
        expected = [task for task, value in config["tasks"].items() if value["change"]]
        self.assertEqual(result["mode"], "all")
        self.assertEqual([item["task"] for item in result["selected"]], expected)

    def test_markdown_at_root_and_nested_selects_docs(self):
        for path in ("README.md", "docs/guide.md"):
            with self.subTest(path=path):
                selected = [item["task"] for item in v2.impact([path])["selected"]]
                self.assertIn("docs-check", selected)

    def test_change_fragment_does_not_turn_every_change_into_full_ci(self):
        result = v2.impact([".changes/feature.md"])
        selected = [item["task"] for item in result["selected"]]
        self.assertEqual(result["mode"], "affected")
        self.assertIn("changelog-check", selected)
        self.assertIn("docs-check", selected)
        self.assertNotIn("node-sdk-check", selected)
        self.assertNotIn("go-sdk-check", selected)

    def test_path_traversal_is_rejected(self):
        with self.assertRaisesRegex(v2.ContractError, "越界"):
            v2.impact(["../secret"])

    def test_doctor_routes_first_failure_to_declared_owner(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            selection = v2.impact(["packages/cli/src/main.ts"])
            for item in selection["selected"]:
                status = "failed" if item["task"] == "cli-check" else "passed"
                write_json(root / f"{item['task']}.json", {"task": item["task"], "status": status,
                           "summary": "fixture", "reproduce": item["commands"][0] if item["commands"] else ""})
            report = v2.doctor(root, selection)
            self.assertEqual(report["status"], "needs_attention")
            self.assertEqual(report["nextOwner"], "sdk/cli")

    def test_change_gate_requires_selected_success_and_real_skip(self):
        config = v2.load_tasks()
        statuses = {task: "NOT_RUN" for task, value in config["tasks"].items() if value["change"]}
        parameters = {value["aoneParam"]: False for value in config["tasks"].values() if value["aoneParam"]}
        parameters["run_node"] = True
        statuses["node-sdk-check"] = "SUCCESS"
        statuses["node-sdk-compatibility"] = "SUCCESS"
        self.assertEqual(v2.change_gate(statuses, parameters)["status"], "passed")
        statuses["node-sdk-compatibility"] = "SKIPPED"
        with self.assertRaisesRegex(v2.ContractError, "影响选择不一致"):
            v2.change_gate(statuses, parameters)
        statuses["node-sdk-compatibility"] = "SUCCESS"
        statuses["go-sdk-check"] = "SUCCESS"
        with self.assertRaisesRegex(v2.ContractError, "影响选择不一致"):
            v2.change_gate(statuses, parameters)

    def test_change_gate_environment_normalizes_statuses_and_strict_booleans(self):
        config = v2.load_tasks()
        environment = {"CHANGE_SELECTION_STATUS": "SUCCESS", "CHANGE_SECURITY_STATUS": "SUCCESS"}
        for task_id, task in config["tasks"].items():
            if task["change"]:
                environment["CHANGE_STATUS_" + task_id.replace("-", "_").upper()] = "SUCCESS"
                environment["CHANGE_PARAM_" + task["aoneParam"].upper()] = "true"
        environment["CHANGE_STATUS_JAVA_SDK_CHECK_11"] = "SUCCESS"
        result = v2.change_gate_from_environment(environment)
        self.assertEqual(result["status"], "passed")
        self.assertEqual(result["tasks"]["java-sdk-check"], "SUCCESS")
        environment["CHANGE_STATUS_JAVA_SDK_CHECK_11"] = "FAILED"
        with self.assertRaisesRegex(v2.ContractError, "影响选择不一致"):
            v2.change_gate_from_environment(environment)
        environment["CHANGE_STATUS_JAVA_SDK_CHECK_11"] = "SUCCESS"
        observed = '["PENDING","RUNNING","COMPLETE","SUCCESS","RUNNING","COMPLETE","SUCCESS"]'
        self.assertEqual(v2.normalize_aone_status(observed, expected_successes=2), "SUCCESS")
        self.assertNotEqual(v2.normalize_aone_status('["RUNNING","COMPLETE","SUCCESS"]', expected_successes=2),
                            "SUCCESS")
        self.assertNotEqual(v2.normalize_aone_status('["SUCCESS","FAILED"]', expected_successes=2), "SUCCESS")
        with self.assertRaisesRegex(v2.ContractError, "布尔值"):
            v2.normalize_aone_bool("yes")

    def certification_fixture(self, root: Path, *, manual_promotion=False):
        config = v2.load_tasks()
        statuses = {task: "passed" for task, value in config["tasks"].items() if value["certification"]}
        write_json(root / "statuses.json", statuses)
        columns = ["schema", "unit", "runtime", "package", "version", "commit", "internal_commit",
                   "platform", "run_id", "os", "arch", "consumer", "file", "size", "sha256"]
        for slot, unit, runtime in (("node", "node", "-"), ("cli", "cli", "-"), ("go", "go", "-"),
                                    ("android", "android", "-"), ("ios", "ios", "-"),
                                    ("java-runtime-8", "java", "8"), ("java-runtime-11", "java", "11")):
            target = root / "artifacts" / slot
            target.mkdir(parents=True)
            data = f"artifact:{slot}".encode()
            filename = f"{slot}.tgz"
            (target / filename).write_bytes(data)
            row = ["1", unit, runtime, f"fixture-{slot}", "1.0.0", COMMIT, COMMIT,
                   "aone", "100", "linux", "x64", "passed", filename, str(len(data)), hashlib.sha256(data).hexdigest()]
            with (target / "manifest.tsv").open("w", encoding="utf-8", newline="") as stream:
                writer = csv.writer(stream, delimiter="\t", lineterminator="\n")
                writer.writerow(columns); writer.writerow(row)
        args = Namespace(source_commit=COMMIT, source_tree=TREE, repository="ytz/wuying-sdk", run_id="100",
                         attempt=1, statuses=str(root / "statuses.json"), artifacts=str(root / "artifacts"),
                         created_at=NOW, expires_at=EXPIRES, valid_days=30, manual_promotion=manual_promotion)
        with patch.object(v2, 'build_inputs_digest', return_value='c' * 64):
            return v2.create_certification(args)

    def test_certification_binds_all_tasks_artifacts_and_source(self):
        with tempfile.TemporaryDirectory() as directory:
            cert = self.certification_fixture(Path(directory))
            self.assertTrue(cert["eligibleForPromotion"])
            self.assertNotIn("manualPromotion", cert)
            self.assertEqual(cert["schemaVersion"], 3)
            self.assertEqual(cert["toolchain"]["state"], "active")
            self.assertEqual(cert["toolchain"]["artifactStorageMode"], "registry-only")
            self.assertEqual(cert["toolchain"]["jobs"]["docs-site-check"]["externalRuntimeDownloads"],
                             [])
            self.assertEqual(cert["toolchain"]["jobs"]["docs-site-check"]["imageDigest"],
                             "sha256:12290ab023a9826325772b154825dca479637137791520063e0e028f3b2e484d")
            self.assertEqual(cert["source"], {"commit": COMMIT, "tree": TREE, "branch": "master"})
            self.assertEqual(len(cert["artifacts"]), 7)
            self.assertEqual(v2.validate_certification(cert, source_commit=COMMIT, source_tree=TREE), cert)

    def test_cert_verify_requires_matching_repository(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            cert_path = root / "cert.json"
            write_json(cert_path, self.certification_fixture(root))
            for repo, expected in (("ytz/wuying-sdk", 0), ("other/repo", 2)):
                args = ["cert-verify", "--file", str(cert_path), "--now", NOW,
                        "--repository", repo, "--output", str(root / "proof.json")]
                with patch("sys.argv", ["cicd_v2.py", *args]), patch("sys.stderr"):
                    self.assertEqual(v2.main(), expected)

    def test_manual_promotion_certificate_requires_same_parent_and_exact_marker(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            cert = self.certification_fixture(root, manual_promotion=True)
            self.assertEqual(cert['manualPromotion'], COMMIT)
            ordinary = {key: value for key, value in cert.items() if key != 'manualPromotion'}
            with self.assertRaisesRegex(v2.ContractError, '手动晋级全量证书'):
                v2.require_manual_promotion(dict(cert, scope='documentation'), '100')
            cert_path = root / 'cert.json'
            for name, evidence, parent, expected in (
                    ('matching', cert, '100', 0),
                    ('ordinary', ordinary, None, 0),
                    ('missing-marker', ordinary, '100', 2),
                    ('wrong-marker', dict(cert, manualPromotion=TREE), '100', 2),
                    ('different-parent', cert, '101', 2),
                    ('invalid-parent', dict(cert, pipeline=dict(cert['pipeline'], runId='0')), '0', 2),
                    ('legacy-issuer', dict(cert, pipeline=dict(cert['pipeline'], name='request-github-promotion')), '100', 2),
                    ('schema-v2', dict(cert, schemaVersion=2), '100', 2),
                    ('other-repository', dict(cert, repository='other/repo'), '100', 2)):
                with self.subTest(case=name):
                    write_json(cert_path, evidence)
                    proof = root / f'{name}.json'
                    args = ['cicd_v2.py', 'cert-verify', '--file', str(cert_path), '--now', NOW,
                            '--source-commit', COMMIT, '--source-tree', TREE,
                            '--repository', evidence['repository'], '--output', str(proof)]
                    if parent is not None:
                        args += ['--manual-promotion-parent-run-id', parent]
                    with patch('sys.argv', args), patch('sys.stderr'):
                        self.assertEqual(v2.main(), expected)
                    if expected == 0:
                        result = json.loads(proof.read_text())
                        self.assertEqual(result['certification'], evidence)
                        self.assertEqual(result['sha256'], v2.digest(cert_path.read_bytes()))
                    else:
                        self.assertFalse(proof.exists())

    def test_historical_promotion_request_certificate_flag_still_checks_issuer(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            cert = self.certification_fixture(root)
            args = ['cicd_v2.py', 'cert-verify', '--file', str(root / 'cert.json'), '--now', NOW,
                    '--require-promotion-request', '--output', str(root / 'proof.json')]
            for issuer, expected in [('ci-certify', 2), ('request-github-promotion', 0), ('other', 2)]:
                cert['pipeline']['name'] = issuer
                write_json(root / 'cert.json', cert)
                with self.subTest(issuer=issuer), patch('sys.argv', args), patch('sys.stderr'):
                    self.assertEqual(v2.main(), expected)

    def test_certification_rejects_failed_task_and_tampered_artifact(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            cert = self.certification_fixture(root)
            cert["tasks"][0]["status"] = "failed"
            with self.assertRaisesRegex(v2.ContractError, "任务不完整"):
                v2.validate_certification(cert)
            (root / "artifacts/node/node.tgz").write_text("tampered", encoding="utf-8")
            args = Namespace(source_commit=COMMIT, source_tree=TREE, repository="ytz/wuying-sdk", run_id="100",
                             attempt=1, statuses=str(root / "statuses.json"), artifacts=str(root / "artifacts"),
                             created_at=NOW, expires_at=EXPIRES, valid_days=30)
            with self.assertRaisesRegex(v2.ContractError, "摘要不匹配"):
                v2.create_certification(args)

    def test_certification_rejects_toolchain_lock_drift(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            cert = self.certification_fixture(root)
            lock = json.loads((v2.ROOT / ".ci/toolchains/toolchain-lock.json").read_text(encoding="utf-8"))
            lock["profiles"]["docs"]["tools"]["node"] = "22.22.3"
            lock_path = root / "toolchain-lock.json"; write_json(lock_path, lock)
            with self.assertRaisesRegex(v2.ContractError, "Toolchain 与来源 lock 不一致"):
                v2.validate_certification(cert, toolchain_lock=lock_path)

    def operation_fixture(self):
        return v2.create_operation(Namespace(operation_id="op-release-0001", task_id="task-1",
            operation="publish-release", source_commit=COMMIT, source_tree=TREE,
            target_repository="wuying-team/wuying-sdk", target_branch="main",
            created_at=NOW, expires_at=EXPIRES))

    def test_operation_state_machine_rejects_skips(self):
        operation = self.operation_fixture()
        with self.assertRaisesRegex(v2.ContractError, "不能"):
            v2.transition_operation(operation, "approved", NOW)
        operation = v2.transition_operation(operation, "running", NOW)
        operation = v2.transition_operation(operation, "awaiting_approval", NOW)
        operation = v2.transition_operation(operation, "approved", NOW)
        self.assertEqual(operation["approval"]["status"], "approved")

    def test_release_plan_approval_requires_exact_plan(self):
        args = Namespace(operation_id="op-plan-0001", task_id="task-1", operation="approve-release-plan",
                         source_commit=COMMIT, source_tree=TREE, target_repository="ytz/wuying-sdk",
                         target_branch="master", created_at=NOW, expires_at=EXPIRES)
        operation = v2.create_operation(args)
        operation = v2.transition_operation(operation, "running", NOW)
        operation = v2.transition_operation(operation, "awaiting_approval", NOW)
        with self.assertRaisesRegex(v2.ContractError, "必须绑定 Release Plan"):
            v2.approval_card(operation, None, None)

    def test_publish_approval_card_binds_certification_and_plan_digests(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            cert = self.certification_fixture(root)
            cert_path = root / "certification.json"; write_json(cert_path, cert)
            plan = {"schemaVersion": 2, "batchId": "20261208.1", "status": "planned", "releaseTag": "release/20261208.1",
                    "packages": [{"unit": "js-sdk", "name": "@wuying-team/wuying-sdk", "version": "1.0.0",
                                  "requiredChannels": ["npm", "githubRelease"]}]}
            plan_path = root / "plan.json"; write_json(plan_path, plan)
            operation = self.operation_fixture()
            operation = v2.transition_operation(operation, "running", NOW)
            operation = v2.transition_operation(operation, "awaiting_approval", NOW)
            card = v2.approval_card(operation, str(cert_path), str(plan_path))
            self.assertEqual(card["immutable"]["sourceCommit"], COMMIT)
            self.assertEqual(card["immutable"]["certificationSha256"], v2.digest(cert_path.read_bytes()))
            self.assertEqual(card["immutable"]["planSha256"], v2.digest(plan_path.read_bytes()))
            self.assertEqual(card["actions"], ["approve_once", "reject", "request_changes"])

    def test_v2_aone_entries_keep_certification_and_write_identity_separate(self):
        certify = (v2.ROOT / ".aoneci/ci-certify.yml").read_text(encoding="utf-8")
        certificate_job = (v2.ROOT / ".aoneci/include/jobs/certification.yaml").read_text(encoding="utf-8")
        promotion = (v2.ROOT / ".aoneci/promote-github.yml").read_text(encoding="utf-8")
        promotion_plan = promotion.split("  promotion-plan:\n", 1)[1].split("  promotion-preflight:\n", 1)[0]
        change_ci = (v2.ROOT / ".aoneci/ci-change.yml").read_text(encoding="utf-8")
        change_gate = (v2.ROOT / ".aoneci/include/jobs/change-gate.yaml").read_text(encoding="utf-8")
        legacy_ci = (v2.ROOT / "docs/archive/cicd/legacy-aoneci/pipeline-ci.yml").read_text(encoding="utf-8")
        toolchain_sync = (v2.ROOT / ".aoneci/toolchain-sync.yml").read_text(encoding="utf-8")
        toolchain_acceptance = toolchain_sync.split("  accept-docs-image:\n", 1)[1]
        shared = (v2.ROOT / '.aoneci/include/certification-jobs.yaml').read_text()
        self.assertIn('  <<: !include certification-jobs.yaml', certify)
        for task, definition in v2.load_tasks()["tasks"].items():
            if definition["certification"]:
                self.assertIn(f"    - {task}", shared)
        for slot in ("node-sdk-package", "cli-package", "go-sdk-source", "android-sdk-source",
                     "ios-sdk-source", "java-sdk-jar-runtime-8", "java-sdk-jar-runtime-11"):
            self.assertIn(f"name: {slot}", certificate_job)
        self.assertNotIn("secrets.", certificate_job)
        self.assertIn("release-authorization.py create-from-merge", certificate_job)
        self.assertIn("--release-authorization", certificate_job)
        self.assertNotIn("secrets.", promotion_plan)
        self.assertNotIn("approval-card", promotion)
        self.assertNotRegex(promotion, r"(?m)^triggers:")
        self.assertIn('needs: [certification]', certify)
        self.assertNotIn('use-pipeline', shared)
        self.assertIn("<<: !include jobs/change-gate.yaml", change_ci)
        self.assertIn("<<: !include jobs/yy-sensitive-scan.yaml", change_ci)
        self.assertIn("default: true", change_ci)
        self.assertIn('group: "change-${{git.commitId}}"', change_ci)
        self.assertIn('group: "legacy-${{git.commitId}}"', legacy_ci)
        self.assertNotIn("when: ${{always()}}", change_gate)
        self.assertIn("uses: checkout@1.0.43", change_gate)
        self.assertIn("CHANGE_STATUS_JAVA_SDK_CHECK", change_gate)
        self.assertIn("change-gate --from-env", change_gate)
        self.assertNotIn("TASK_STATUSES", change_gate)
        self.assertIn("default: false", toolchain_sync)
        self.assertIn("check-image-exist-strategy: failfast", toolchain_sync)
        self.assertIn("TRUSTED_BASE_IMAGE", toolchain_sync)
        self.assertIn("@sha256:[0-9a-f]{64}", toolchain_sync)
        self.assertIn("python3 scripts/ci/toolchain.py verify-artifact", toolchain_sync)
        self.assertIn("--retry 2", toolchain_sync)
        self.assertNotIn("--retry-all-errors", toolchain_sync)
        self.assertNotIn("secrets.", toolchain_sync)
        self.assertIn("when: ${{params.operation == 'accept'}}", toolchain_acceptance)
        self.assertIn("wuying-ci-docs@sha256:12290ab023a9826325772b154825dca479637137791520063e0e028f3b2e484d", toolchain_acceptance)
        self.assertIn('options: ["4-16Gi", "8-32Gi"]', toolchain_sync)
        self.assertIn("WUYING_TOOLCHAIN_OFFLINE_REQUIRED", toolchain_acceptance)
        self.assertIn('npm_config_offline: "true"', toolchain_acceptance)
        self.assertIn('for check in check-api check-examples validate links; do', toolchain_acceptance)
        self.assertIn('when: ${{always()}}', toolchain_acceptance)
        self.assertNotIn("secrets.", toolchain_acceptance)


if __name__ == "__main__":
    unittest.main()
