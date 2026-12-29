#!/usr/bin/env python3
"""Internal-only Release CR contracts excluded from the GitHub projection."""

import json
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


class InternalReleaseCrContracts(unittest.TestCase):
    def test_recovery_skill_is_internal_and_routes_only_explicit_recovery(self):
        skill_path = ".aoneci/skills/wuying-sdk-promotion-recovery/SKILL.md"
        skill = (ROOT / skill_path).read_text()
        agents = (ROOT / "AGENTS.md").read_text()
        self.assertIn(skill_path, agents)
        self.assertIn("完整内网检出", agents)
        for command in ("inspect --run-url", "resume --run-url", "status --run-url"):
            self.assertIn(command, skill)
        entry = "python3 scripts/ci/recover_github_promotion.py "
        commands = {part.removeprefix(entry) for part in skill.split("`") if part.startswith(entry)}
        self.assertEqual(commands, {
            "inspect", "inspect --run-url '<URL>'", "resume --run-url '<URL>'", "status --run-url '<URL>'",
        })
        self.assertIn("Pin `requestedRunUrl` from `inspect` verbatim as `<URL>`", skill)
        self.assertIn("use only `inspect` or `status`", skill)
        self.assertIn("Only `eligible` with explicit authorization permits new remote writes", skill)
        self.assertIn("`awaiting-checks`: read-only", skill)
        self.assertIn("stop writes and read back", skill)
        self.assertIn("does not authorize changing source", skill)
        self.assertIn("No additional routine confirmation", skill)
        self.assertIn("delete the journal", skill)
        self.assertIn(".aoneci/", (ROOT / "config/github-public-excludes.txt").read_text().splitlines())
        admission = (ROOT / ".aoneci/promotion-admission.yml").read_text()
        self.assertIn('runs-on: ["self-hosted", "wuying-promotion-signing"]', admission)
        self.assertNotIn("secrets.", admission)
        self.assertNotIn("GITHUB_APP_PRIVATE_KEY", admission)
        self.assertIn("retention-days: 30", admission)

    def test_agentic_pipeline_and_skill_remain_internal_and_fail_closed(self):
        agentic = (ROOT / ".aoneci/agentic/release-prep.md").read_text(encoding="utf-8")
        skill_directory = ".aoneci/skills/wuying-sdk-release"
        skill_path = skill_directory + "/SKILL.md"
        skill = (ROOT / skill_path).read_text(encoding="utf-8")
        frontmatter, body = agentic.removeprefix("---\n").split("\n---\n", 1)
        includes, excludes = frontmatter.split("  includes:\n", 1)[1].split("  excludes:\n", 1)
        package = json.loads(
            (ROOT / ".aoneci/skills/wuying-sdk-release/package.json").read_text(encoding="utf-8")
        )

        self.assertIn("triggers:", agentic)
        self.assertIn("type: cr", agentic)
        self.assertIn("optional: true", agentic)
        self.assertNotRegex(frontmatter, r"(?m)^skills:")
        self.assertIn(f"    - {skill_directory}\n", includes)
        self.assertNotIn(f"    - {skill_directory}\n", excludes)
        self.assertNotIn("    - .aoneci\n", includes)
        self.assertLess(body.index(f"cat {skill_path}"), body.index("`discover`"))
        self.assertIn("当前触发提交", body)
        self.assertIn("若文件缺失、不可读或未能完整加载，立即停止", body)
        self.assertIn("不产生 CR 或其他写操作", body)
        for excluded in ("demos/agentshell-web-demo", "integrations/deepseek-harness", "node_modules", ".git"):
            self.assertIn(f"    - {excluded}\n", excludes)
        public_excludes = (ROOT / "config/github-public-excludes.txt").read_text(encoding="utf-8").splitlines()
        self.assertIn(".aoneci/", public_excludes)
        self.assertNotIn("github.com", agentic.split("network:", 1)[0])
        self.assertNotIn("secrets.", agentic)
        self.assertIn("release-plan.mjs discover", skill)
        self.assertIn("at most one `cr` side effect", skill)
        self.assertIn('  push:\n    branches:\n      - master', frontmatter)
        self.assertIn('只有 `create`', body)
        for name in ('rolling-cr.mjs', '--preview', 'refresh-required', 'refreshed', 'unchanged', 'blocked', 'no-release'):
            self.assertIn(name, body)
            self.assertIn(name, skill)
        self.assertIn('Do not create, push, force-push, close, approve or merge', skill)
        self.assertIn('rolling-cr.test.mjs', (ROOT / 'Makefile').read_text())
        self.assertIn('Agentic 禁止设置开关', body)
        self.assertIn('新 head 必须重新人工评审', body)
        self.assertIn('不重试、不回滚', body)
        self.assertEqual(frontmatter.count('- type: cr'), 1)
        self.assertNotIn('WUYING_RELEASE_CR_REFRESH', agentic)
        self.assertNotRegex(body, r'git push|a1 repo mr edit')
        runner = (ROOT / skill_directory / 'rolling-cr.mjs').read_text(encoding='utf-8')
        for gate in ('WUYING_RELEASE_CR_REFRESH', 'identityConfirmed', 'branchRulesConfirmed',
                     'reviewResetConfirmed', 'exclusiveWritesConfirmed', 'botStaffId', 'botEmail'):
            self.assertIn(gate, skill)
            self.assertIn(gate, runner)
        self.assertIn('not one transaction', skill)
        self.assertIn('fresh human review', skill)
        self.assertEqual(package['version'], skill.split('version: ', 1)[1].splitlines()[0])
        self.assertIn("expected blocker/no-op", skill)
        self.assertIn("不要写入 FAILED 状态", agentic)
        self.assertEqual(package["name"], "wuying-sdk-release")
        self.assertNotIn("platform", package)
        self.assertNotIn("WUYING_ARCHIVE_GH_READ_TOKEN", agentic + skill)

    def test_active_pipelines_do_not_require_optional_release_runners(self):
        from runpy import run_path

        root = ROOT / '.aoneci'
        preview = (root / 'agentic/release-prep.md').read_text()
        expand = run_path(str(ROOT / 'scripts/ci/expand-aone-includes.py'))['expand']
        certify = expand(root / 'ci-certify.yml')
        promotion = expand(root / 'request-github-promotion.yml')
        self.assertIn('rolling-cr.mjs "$S0" --preview', preview)
        for forbidden in ('wuying-release-refresh', 'wuying-release-archive', 'refresh-release-cr:',
                          'release-archive:', '--refresh-only', '--open-cr'):
            self.assertNotIn(forbidden, preview + certify + promotion)
        self.assertIn('  certification:', certify)
        self.assertNotIn('uses: use-pipeline', preview)
        self.assertIn('path: .aoneci/promote-github.yml', certify)
        self.assertIn('path: .aoneci/promote-github.yml', promotion)
        self.assertTrue((root / 'scripts/archive-cr.mjs').is_file())

    def test_archive_evidence_recheck_only_runs_in_certification(self):
        job = (ROOT / '.aoneci/include/jobs/changelog-check.yaml').read_text(encoding='utf-8')
        self.assertIn('validation_args+=(--offline-evidence)', job)
        self.assertIn('[[ "$CI_MODE" == "change" ]]', job)
        for line in job.splitlines():
            if 'WUYING_ARCHIVE_' in line or 'GH_TOKEN:' in line:
                self.assertIn("envs.CI_MODE == 'certification'", line)
        validator = (ROOT / 'scripts/release/validate-changes.mjs').read_text(encoding='utf-8')
        self.assertIn("'offline-evidence'", validator)
        self.assertIn("verifyEvidence: values['offline-evidence']", validator)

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

    def test_reauthorization_certificate_installs_its_node_validator(self):
        certificate = (ROOT / '.aoneci/include/jobs/certification.yaml').read_text()
        authorization = (ROOT / 'scripts/release/release-authorization.py').read_text()
        self.assertIn('node-version: "22.22.2"', certificate)
        self.assertIn('python-version: "3.11"', certificate)
        self.assertIn("'validate-request', '--base', parents[0]", authorization)
        self.assertIn('release-authorization.py detect --commit', certificate)

    def test_whitespace_uses_the_resolved_affected_range(self):
        docs_job = (ROOT / ".aoneci/include/jobs/docs-check.yaml").read_text(encoding="utf-8")
        base_line = next(line for line in docs_job.splitlines() if "WHITESPACE_BASE_SHA:" in line)
        self.assertIn("? jobs.impact-selection?.outputs?.base_sha :", base_line)
        self.assertIn("envs.CI_MODE == 'change'", base_line)
        self.assertIn("envs.CI_MODE == 'certification'", base_line)
        self.assertIn("params.whitespace_base_sha", base_line)
        for entry in ("ci-change.yml", "include/certification-jobs.yaml"):
            text = (ROOT / ".aoneci" / entry).read_text(encoding="utf-8")
            if entry.startswith('include/'):
                text = '\n'.join('  ' + line for line in text.splitlines())
            self.assertIn("needs: [impact-selection]", text.split("  docs-check:\n", 1)[1].split("  docs-site-check:\n", 1)[0])


if __name__ == "__main__":
    unittest.main()
