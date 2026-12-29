import copy
from datetime import timedelta
import json
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import cicd_v2 as ci
import select_ci


class SelectionTests(unittest.TestCase):
    def test_documentation_and_functional_markdown(self):
        for path in ('README.md', 'packages/js-sdk/README.md', 'packages/go-sdk/docs/install.md',
                     'packages/java-sdk/CHANGELOG.md', 'docs-site/docs/index.mdx', 'docs-site/package.json'):
            with self.subTest(path=path):
                result = ci.impact([path])
                self.assertTrue(result['documentationOnly'])
                self.assertFalse(any(result['aoneParams'][name] for name in ('run_node', 'run_go', 'run_java', 'run_cli', 'run_android', 'run_contracts')))
        for path in ('AGENTS.md', '.aoneci/agentic/release-prep.md', 'packages/cli/skills/tool/SKILL.md'):
            self.assertFalse(ci.impact([path])['documentationOnly'])
        self.assertTrue(ci.impact(['docs-site/scripts/check.cjs'])['security']['javascript-typescript'])
        self.assertTrue(ci.impact(['docs-site/scripts/snapshot.go'])['security']['go'])
        self.assertTrue(ci.impact(['docs-site/scripts/Snapshot.java'])['security']['java-kotlin'])

    def test_js_does_not_pull_full_go_and_unknown_fails_safe(self):
        selected = ci.impact(['packages/js-sdk/src/client.ts'])['aoneParams']
        self.assertTrue(selected['run_node'] and selected['run_cli'] and selected['run_contracts'])
        self.assertFalse(selected['run_go'] or selected['run_java'] or selected['run_android'])
        self.assertTrue(all(ci.impact(['new-generator/input.proto'])['aoneParams'].values()))

    def test_missing_selection_or_security_cannot_pass(self):
        with self.assertRaisesRegex(ci.ContractError, '影响分析'):
            ci.change_gate_from_environment({})
        with self.assertRaisesRegex(ci.ContractError, '安全扫描'):
            ci.change_gate_from_environment({'CHANGE_SELECTION_STATUS': 'SUCCESS'})


class GitSelectionTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.root_patch = patch.object(ci, 'ROOT', self.root)
        self.root_patch.start()
        self.run_git('init', '-q')
        self.run_git('config', 'user.name', 'Fixture')
        self.run_git('config', 'user.email', 'fixture@example.invalid')
        self.run_git('config', 'core.hooksPath', '/dev/null')
        self.write('packages/js-sdk/src/client.ts', 'export const value = 1;\n')
        self.write('README.md', 'public docs\n')
        self.base = self.commit()

    def tearDown(self):
        self.root_patch.stop()
        self.temporary.cleanup()

    def run_git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.root, text=True).strip()

    def write(self, name, content):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)

    def commit(self):
        self.run_git('add', '.')
        self.run_git('commit', '-qm', 'fixture')
        return self.run_git('rev-parse', 'HEAD')

    def test_rename_keeps_deleted_source_and_cumulative_code(self):
        self.run_git('mv', 'packages/js-sdk/src/client.ts', 'retired.md')
        moved = self.commit()
        self.write('README.md', 'updated docs\n')
        head = self.commit()
        self.assertIn('packages/js-sdk/src/client.ts', ci.git_paths(self.base, moved))
        result = select_ci.select(self.base, head)
        self.assertTrue(result['github']['node'])
        self.assertEqual(result['range'], {'base': self.base, 'head': head})

    def test_plan_selects_unchanged_java_without_node(self):
        self.write('releases/20261216.1.json', json.dumps({'status': 'planned', 'packages': [
            {'unit': 'java-sdk', 'publishRequired': True}]}))
        result = select_ci.select(self.base, self.commit())
        self.assertTrue(result['github']['java'])
        self.assertFalse(result['github']['node'])

    def test_cli_reauthorization_selects_real_packages_and_fixed_source_security(self):
        self.write('releases/20261224.1.json', json.dumps({'status': 'planned', 'packages': [
            {'unit': 'cli', 'publishRequired': True}]}))
        base = self.commit()
        self.write('releases/reauthorizations/20261224.1/' + base + '.json', '{}')
        result = select_ci.select(base, self.commit())
        self.assertTrue(result['github']['cli'] and result['github']['node'] and result['github']['release'])
        self.assertTrue(all(result['security'].values()))
        self.assertFalse(result['github']['go'] or result['github']['java'])

    def test_mixed_reauthorization_alone_selects_all_release_targets_and_security(self):
        batch = '20261224.1'
        plan = json.dumps({'schemaVersion': 1, 'batchId': batch, 'status': 'planned', 'packages': [
            {'unit': unit, 'publishRequired': True} for unit in ('js-sdk', 'cli', 'go-mobile')]})
        self.write(f'releases/{batch}.json', plan)
        base = self.commit()
        path = f'releases/reauthorizations/{batch}/{base}.json'
        self.write(path, json.dumps({
            'schemaVersion': 1, 'purpose': 'reauthorize-unpublished-js-cli-go-mobile', 'batchId': batch,
            'preparation': {'sourceCommit': base}, 'planSha256': ci.digest(plan.encode())}))
        result = select_ci.select(base, self.commit())
        self.assertEqual(result['changedPaths'], [path])
        for area in ('node', 'cli', 'go', 'android', 'ios', 'release'):
            self.assertTrue(result['github'][area], area)
        self.assertFalse(result['github']['java'])
        self.assertTrue(result['security'] and all(result['security'].values()))

    def test_documentation_certification_report_matches_executed_tasks(self):
        self.write('README.md', 'docs change\n')
        result = select_ci.select(self.base, self.commit(), certification=True)
        self.assertEqual({item['task'] for item in result['selected']}, {'docs-check', 'docs-site-check', 'changelog-check'})
        self.assertFalse(result['aoneParams']['run_node'])

    def test_missing_or_unreadable_diff_is_not_an_empty_selection(self):
        with self.assertRaisesRegex(ci.ContractError, '比较基线'):
            select_ci.resolve_range({'CI_MODE': 'certification', 'CI_BASE': '0' * 40})
        with self.assertRaisesRegex(ci.ContractError, '无法读取'):
            ci.git_paths('f' * 40, self.base)

    def test_aone_mr_and_api_use_the_documented_trigger_values(self):
        self.write('README.md', 'MR docs change\n')
        head = self.commit()
        self.assertEqual(select_ci.resolve_range({'CI_MODE': 'change', 'CI_TRIGGER_MODE': 'MR', 'CI_MR_BASE': self.base}), (self.base, head))
        self.assertEqual(select_ci.resolve_range({'CI_MODE': 'change', 'CI_TRIGGER_MODE': 'API', 'CI_BASE': self.base}), (self.base, head))

    def test_promotion_is_explicit_full_and_pinned_to_current_master(self):
        self.write('README.md', 'docs change\n')
        head = self.commit()
        self.run_git('remote', 'add', 'origin', str(self.root))
        self.run_git('update-ref', 'refs/heads/master', head)
        env = {'CI_MODE': 'certification', 'CI_CERTIFICATION_ISSUER': 'request-github-promotion',
               'CI_FORCE_FULL': 'true', 'CI_PROMOTION_BRANCH': 'master', 'CI_PROMOTION_REPO': 'ytz/wuying-sdk',
               'CI_TRIGGER_MODE': 'MANUAL', 'CI_EXPECTED_HEAD': head, 'CI_PROMOTION_EXPECTED_SHA': head,
               'CI_AGENT_TASK_APPROVED': 'false'}
        for trigger, approved in [('MANUAL', 'false'), ('AGENT', 'true')]:
            resolved = select_ci.resolve_range(dict(env, CI_TRIGGER_MODE=trigger, CI_AGENT_TASK_APPROVED=approved))
            self.assertEqual(resolved, (self.base, head))
            self.assertTrue(all(select_ci.select(*resolved, full=True, certification=True)['aoneParams'].values()))
        for invalid in ([{'CI_TRIGGER_MODE': mode} for mode in ('PUSH', 'API', 'USED', 'SCHEDULE', 'AGENT', 'MR')]
                        + [{'CI_PROMOTION_EXPECTED_SHA': value} for value in ('', head[:12], self.base)]
                        + [{'CI_AGENT_TASK_APPROVED': 'true'}, {'CI_PROMOTION_BRANCH': 'dev'},
                           {'CI_PROMOTION_REPO': 'other/repo'}, {'CI_FORCE_FULL': 'false'}]):
            with self.subTest(invalid=invalid), self.assertRaises(ci.ContractError):
                select_ci.resolve_range({**env, **invalid})
        with patch('select_ci.git', side_effect=[head, self.base + '\trefs/heads/master']):
            with self.assertRaisesRegex(ci.ContractError, 'master 已变化'):
                select_ci.resolve_range(env)

    def test_native_manual_promotion_uses_fixed_master_without_user_baseline(self):
        self.write('README.md', 'docs change\n')
        head = self.commit()
        self.run_git('remote', 'add', 'origin', str(self.root))
        self.run_git('update-ref', 'refs/heads/master', head)
        env = {'CI_MODE': 'certification', 'CI_CERTIFICATION_ISSUER': 'ci-certify', 'CI_MANUAL_PROMOTION': 'true',
               'CI_TRIGGER_MODE': 'MANUAL', 'CI_EXPECTED_HEAD': head, 'CI_FORCE_FULL': 'true',
               'CI_PROMOTION_EXPECTED_SHA': head}
        self.assertEqual(select_ci.resolve_range(env), (self.base, head))
        for invalid in ({'CI_TRIGGER_MODE': 'PUSH'}, {'CI_TRIGGER_MODE': 'API'}, {'CI_TRIGGER_MODE': 'AGENT'},
                        {'CI_FORCE_FULL': 'false'}, {'CI_PROMOTION_EXPECTED_SHA': ''},
                        {'CI_PROMOTION_EXPECTED_SHA': head[:12]}, {'CI_PROMOTION_EXPECTED_SHA': self.base}):
            with self.subTest(invalid=invalid), self.assertRaisesRegex(ci.ContractError, '手动晋级需要'):
                select_ci.resolve_range({**env, **invalid})
        self.run_git('switch', '--detach', head)
        self.run_git('update-ref', 'refs/heads/master', self.base)
        with self.assertRaisesRegex(ci.ContractError, 'master 已变化'):
            select_ci.resolve_range(env)

    def full_certificate(self):
        config = ci.load_tasks()
        now = ci.utc_now()
        return {'schemaVersion': 3, 'scope': 'full', 'repository': 'fixture',
                'source': {'commit': self.base, 'tree': self.run_git('rev-parse', self.base + '^{tree}'), 'branch': 'master'},
                'pipeline': {'name': 'ci-certify', 'runId': '100', 'attempt': 1},
                'tasks': [{'task': task, 'status': 'passed', 'owner': item['owner']} for task, item in config['tasks'].items() if item['certification']],
                'artifacts': [{'slot': slot, 'sha256': 'a' * 64, 'manifestSha256': 'b' * 64} for slot in sorted({slot for item in config['tasks'].values() for slot in item['artifactSlots']})],
                'buildInputsSha256': ci.build_inputs_digest(self.base), 'toolchain': {}, 'releaseAuthorization': None,
                'createdAt': ci.timestamp(now - timedelta(minutes=1)), 'expiresAt': ci.timestamp(now + timedelta(days=1)), 'eligibleForPromotion': True}

    def document_certificate(self, anchor, head):
        directory = self.root / 'evidence'
        directory.mkdir(exist_ok=True)
        baseline = directory / 'baseline.json'
        baseline.write_bytes(ci.canonical(anchor))
        statuses = {item['task']: ('passed' if item['task'] in {'docs-check', 'docs-site-check', 'changelog-check', 'yy-sensitive-scan'} else 'skipped') for item in anchor['tasks']}
        status_file = directory / 'statuses.json'
        status_file.write_text(json.dumps(statuses))
        args = SimpleNamespace(scope='documentation', source_commit=head, source_tree=self.run_git('rev-parse', head + '^{tree}'),
                               repository='fixture', run_id='101', attempt=1, statuses=str(status_file), artifacts='', created_at=None,
                               expires_at=None, valid_days=30, baseline=str(baseline), baseline_sha256=ci.digest(ci.canonical(anchor)), baseline_run_id='100')
        with patch.object(ci, 'collect_toolchain', return_value={}):
            return ci.create_certification(args)

    def test_document_certificate_proves_baseline_and_records_real_skips(self):
        anchor = self.full_certificate()
        self.write('README.md', 'updated public docs\n')
        document = self.document_certificate(anchor, self.commit())
        self.assertEqual(document['artifacts'], [])
        self.assertEqual(document['scope'], 'documentation')
        self.assertEqual(next(item['status'] for item in document['tasks'] if item['task'] == 'node-sdk-check'), 'skipped')
        self.assertEqual(document['expiresAt'], anchor['expiresAt'])
        legacy = copy.deepcopy(anchor)
        legacy['schemaVersion'] = 2
        legacy.pop('scope'); legacy.pop('buildInputsSha256')
        self.document_certificate(legacy, self.run_git('rev-parse', 'HEAD'))

    def test_code_failure_cannot_be_hidden_by_a_later_readme_commit(self):
        anchor = self.full_certificate()
        self.write('packages/js-sdk/src/client.ts', 'export const value = 2;\n')
        code = self.commit()
        self.write('README.md', 'updated docs\n')
        head = self.commit()
        self.assertTrue(select_ci.select(code, head)['documentationOnly'])
        with self.assertRaisesRegex(ci.ContractError, '未认证'):
            self.document_certificate(anchor, head)


if __name__ == '__main__':
    unittest.main()
