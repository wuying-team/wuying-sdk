#!/usr/bin/env python3
import hashlib
import importlib.util
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).with_name("release-v2.py")
SPEC = importlib.util.spec_from_file_location("release_v2", SCRIPT)
v2 = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(v2)

COMMIT = "a" * 40


def legacy():
    return {"schemaVersion": 1, "batchId": "20261208.1", "status": "planned", "initialRelease": False,
            "packages": [{"unit": "js-sdk", "name": "@wuying-team/wuying-sdk", "version": "1.1.0",
                          "previousVersion": "1.0.0", "bump": "minor", "publishRequired": True,
                          "requiredChannels": ["npm", "githubRelease"],
                          "releaseNotes": "### Added\n\n新增稳定能力。"}],
            "fragments": [{"id": "feature", "path": ".changes/feature.md", "sha256": "b" * 64,
                           "includedUnits": ["js-sdk"]}], "deferredUnits": ["cli"]}


class ReleaseV2Tests(unittest.TestCase):
    def test_cli_requires_npm_and_release_in_plan_and_result(self):
        original = legacy()
        original['packages'][0].update(unit='cli', name='@wuying-team/wuying-cli')
        original['fragments'][0]['includedUnits'] = ['cli']
        plan = v2.migrate_legacy(original, COMMIT)
        self.assertEqual(plan['packages'][0]['requiredChannels'], ['npm', 'githubRelease'])
        plan['packages'][0]['requiredChannels'] = ['githubRelease']
        with self.assertRaisesRegex(v2.ReleaseError, '渠道非法'):
            v2.validate_plan(plan)

    def test_migration_creates_package_tag_and_non_self_referential_source(self):
        plan = v2.migrate_legacy(legacy(), COMMIT)
        self.assertEqual(plan["source"], {"preparationBaseCommit": COMMIT})
        self.assertEqual(plan["packages"][0]["tag"], "js/v1.1.0")
        self.assertEqual(plan["releaseTag"], "release/20261208.1")
        self.assertNotIn("internalCommit", plan["source"])
        self.assertIn("新增稳定能力", v2.notes(plan))

    def test_plan_rejects_batch_tag_as_package_tag(self):
        plan = v2.migrate_legacy(legacy(), COMMIT)
        plan["packages"][0]["tag"] = plan["releaseTag"]
        with self.assertRaisesRegex(v2.ReleaseError, "包级 tag"):
            v2.validate_plan(plan)

    def result(self, plan, plan_bytes, statuses):
        return {"schemaVersion": 2, "batchId": plan["batchId"], "planSha256": v2.sha256(plan_bytes),
                "status": statuses.pop("overall"),
                "source": {"internalCommit": "c" * 40, "promotionCommit": "d" * 40,
                           "publicCommit": "e" * 40, "tree": "f" * 40},
                "packages": [{"unit": "js-sdk", "version": "1.1.0", "tag": "js/v1.1.0",
                              "channels": {channel: {"status": status, "url": f"https://example.invalid/{channel}",
                                                     **({"sha256": hashlib.sha256(channel.encode()).hexdigest()} if status == "verified" else {})}
                                           for channel, status in statuses.items()}}],
                "completedAt": "2026-12-08T11:00:00Z"}

    def test_result_distinguishes_completed_partial_and_failed(self):
        plan = v2.migrate_legacy(legacy(), COMMIT); plan_bytes = v2.canonical(plan)
        cases = [
            ("completed", {"npm": "verified", "githubRelease": "verified"}),
            ("partial", {"npm": "failed", "githubRelease": "verified"}),
            ("failed", {"npm": "failed", "githubRelease": "failed"}),
        ]
        for overall, channels in cases:
            with self.subTest(overall=overall):
                result = self.result(plan, plan_bytes, {"overall": overall, **channels})
                self.assertEqual(v2.validate_result(result, plan, plan_bytes), result)

    def test_result_rejects_wrong_plan_digest_and_false_completed(self):
        plan = v2.migrate_legacy(legacy(), COMMIT); plan_bytes = v2.canonical(plan)
        result = self.result(plan, plan_bytes, {"overall": "completed", "npm": "failed", "githubRelease": "verified"})
        with self.assertRaisesRegex(v2.ReleaseError, "汇总状态"):
            v2.validate_result(result, plan, plan_bytes)
        result["status"] = "partial"; result["planSha256"] = "0" * 64
        with self.assertRaisesRegex(v2.ReleaseError, "Plan 摘要"):
            v2.validate_result(result, plan, plan_bytes)

    def test_result_archive_change_is_strictly_whitelisted(self):
        expected = "releases/20261208.1/result.json"
        self.assertEqual(v2.validate_result_change_paths([("A", expected)], "20261208.1"), expected)
        for changes in ([("M", expected)], [("A", expected), ("M", "README.md")],
                        [("A", "releases/20261208.2/result.json")]):
            with self.subTest(changes=changes), self.assertRaisesRegex(v2.ReleaseError, "只允许新增"):
                v2.validate_result_change_paths(changes, "20261208.1")


if __name__ == "__main__":
    unittest.main()
