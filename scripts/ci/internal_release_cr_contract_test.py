#!/usr/bin/env python3
"""Internal-only Release CR contracts excluded from the GitHub projection."""

import json
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


class InternalReleaseCrContracts(unittest.TestCase):
    def test_agentic_pipeline_and_skill_remain_internal_and_fail_closed(self):
        agentic = (ROOT / ".aoneci/agentic/release-prep.md").read_text(encoding="utf-8")
        skill = (ROOT / ".aoneci/skills/wuying-sdk-release/SKILL.md").read_text(encoding="utf-8")
        package = json.loads(
            (ROOT / ".aoneci/skills/wuying-sdk-release/package.json").read_text(encoding="utf-8")
        )

        self.assertIn("triggers:", agentic)
        self.assertIn("type: cr", agentic)
        self.assertIn("optional: true", agentic)
        self.assertIn("liangxinyi-lxy-wuying-sdk-release", agentic)
        self.assertNotIn("github.com", agentic.split("network:", 1)[0])
        self.assertNotIn("secrets.", agentic)
        self.assertIn("release-plan.mjs discover", skill)
        self.assertIn("at most one `cr` side effect", skill)
        self.assertIn("expected blocker/no-op", skill)
        self.assertIn("不要写入 FAILED 状态", agentic)
        self.assertEqual(package["name"], "wuying-sdk-release")
        self.assertNotIn("platform", package)
        self.assertNotIn("WUYING_ARCHIVE_GH_READ_TOKEN", agentic + skill)

    def test_aone_runs_internal_and_materialized_public_contracts(self):
        docs_job = (ROOT / ".aoneci/include/jobs/docs-check.yaml").read_text(encoding="utf-8")
        makefile = (ROOT / "Makefile").read_text(encoding="utf-8")
        github = (ROOT / ".github/workflows/reusable-docs.yml").read_text(encoding="utf-8")

        self.assertIn("make check-ci", docs_job)
        self.assertIn("check-ci-public:", makefile)
        self.assertIn("check-ci-internal:", makefile)
        self.assertIn("bash scripts/ci/check-public-snapshot.sh", makefile)
        self.assertIn("make check-ci-public", github)
        self.assertNotIn("run: make check-ci\n", github)


if __name__ == "__main__":
    unittest.main()
