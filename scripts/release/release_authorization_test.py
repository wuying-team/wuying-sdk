#!/usr/bin/env python3
import argparse
import importlib.util
import json
import base64
import shutil
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).with_name('release-authorization.py')
SPEC = importlib.util.spec_from_file_location('release_authorization', SCRIPT)
authorization = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(authorization)


class ReleaseAuthorizationTest(unittest.TestCase):
    def git(self, root, *args):
        return subprocess.check_output(['git', *args], cwd=root, text=True).strip()

    def fixture(self, advance_master=False):
        temporary = tempfile.TemporaryDirectory()
        root = Path(temporary.name)
        self.git(root, 'init', '-q')
        self.git(root, 'config', 'user.name', 'Release Test')
        self.git(root, 'config', 'user.email', 'release@example.invalid')
        self.git(root, 'config', 'core.hooksPath', '/dev/null')
        (root / '.changes').mkdir()
        (root / 'releases').mkdir()
        fragment = root / '.changes/business.md'
        fragment.write_text('release change\n')
        self.git(root, 'add', '.')
        self.git(root, 'commit', '-qm', 'base')
        self.git(root, 'switch', '-qc', 'release/prepare')
        plan = {'schemaVersion': 1, 'status': 'planned', 'batchId': '20261214.1',
                'preparation': {'sourceCommit': self.git(root, 'rev-parse', 'HEAD')},
                'fragments': [{'path': '.changes/business.md'}],
                'packages': [{'unit': 'js-sdk', 'version': '2.0.0', 'publishRequired': True,
                              'requiredChannels': ['npm', 'githubRelease']}]}
        (root / 'releases/20261214.1.json').write_text(json.dumps(plan) + '\n')
        self.git(root, 'add', '.')
        self.git(root, 'commit', '-qm', 'release plan')
        head = self.git(root, 'rev-parse', 'HEAD')
        self.git(root, 'switch', '-q', 'master')
        if advance_master:
            (root / 'later.txt').write_text('later business MR\n')
            self.git(root, 'add', 'later.txt')
            self.git(root, 'commit', '-qm', 'advance master during review')
        self.git(root, 'merge', '--no-ff', '-m', 'merge release plan',
                 '-m', 'Link: https://code.alibaba-inc.com/ytz/wuying-sdk/codereview/123', 'release/prepare')
        return temporary, root, head

    def test_create_and_verify_bind_merged_cr_plan_and_fragments(self):
        temporary, root, head = self.fixture()
        self.addCleanup(temporary.cleanup)
        old = authorization.ROOT
        authorization.ROOT = root
        self.addCleanup(setattr, authorization, 'ROOT', old)
        args = argparse.Namespace(plan='releases/20261214.1.json', cr_number=123,
            cr_url='https://code.alibaba-inc.com/ytz/wuying-sdk/merge_requests/123', reviewer='reviewer',
            approved_head=head, approved_at='2026-12-14T10:00:00+08:00', merged_at='2026-12-14T10:01:00+08:00')
        value = authorization.create(args)
        self.assertEqual(value['internalCommit'], self.git(root, 'rev-parse', 'HEAD'))
        self.assertEqual(value['releases'][0]['version'], '2.0.0')
        self.assertEqual(authorization.validate(value, root)['plan']['batchId'], '20261214.1')
        automatic = authorization.create_from_merge(argparse.Namespace())
        self.assertEqual(automatic['internalCR']['number'], 123)
        self.assertEqual(automatic['approvedHeadCommit'], head)
        self.assertIn('Release Test', automatic['internalCR']['reviewer'])
        (root / '.changes/business.md').write_text('tampered\n')
        with self.assertRaisesRegex(ValueError, '摘要改变'):
            authorization.validate(value, root)

    def test_stale_release_cr_never_authorizes_later_business_changes(self):
        temporary, root, _ = self.fixture(advance_master=True)
        self.addCleanup(temporary.cleanup)
        self.addCleanup(setattr, authorization, 'ROOT', authorization.ROOT)
        authorization.ROOT = root
        with self.assertRaisesRegex(ValueError, '来源已过期'):
            authorization.create_from_merge(argparse.Namespace())

    def test_merged_tree_must_match_the_reviewed_draft(self):
        temporary, root, _ = self.fixture()
        self.addCleanup(temporary.cleanup)
        self.addCleanup(setattr, authorization, 'ROOT', authorization.ROOT)
        authorization.ROOT = root
        (root / 'unexpected.txt').write_text('unreviewed edit')
        self.git(root, 'add', 'unexpected.txt')
        self.git(root, 'commit', '--amend', '--no-edit', '-q')
        with self.assertRaisesRegex(ValueError, '与已审核 Release CR 不一致'):
            authorization.create_from_merge(argparse.Namespace())

    def test_rejects_unrelated_approved_head(self):
        temporary, root, _ = self.fixture()
        self.addCleanup(temporary.cleanup)
        old = authorization.ROOT
        authorization.ROOT = root
        self.addCleanup(setattr, authorization, 'ROOT', old)
        args = argparse.Namespace(plan='releases/20261214.1.json', cr_number=123,
            cr_url='https://code.alibaba-inc.com/ytz/wuying-sdk/merge_requests/123', reviewer='reviewer',
            approved_head='a' * 40, approved_at='2026-12-14T10:00:00+08:00', merged_at='2026-12-14T10:01:00+08:00')
        with self.assertRaisesRegex(ValueError, '不是合并提交父节点'):
            authorization.create(args)

    def renewal_fixture(self, extra=False, mixed=False, record_changes=None):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name).resolve()
        self.git(root, 'init', '-q', '-b', 'master')
        for name, value in [('user.name', 'Release Test'), ('user.email', 'release@example.invalid'), ('core.hooksPath', '/dev/null')]:
            self.git(root, 'config', name, value)
        shutil.copytree(SCRIPT.parent, root / 'scripts/release', ignore=shutil.ignore_patterns('__pycache__'))
        (root / '.changes').mkdir()
        (root / '.changes/cli.md').write_text('---\nschema: 1\npackages:\n  cli: minor\ncategory: added\nbreaking: false\n---\n\n新增客户会话技能。\n')
        packages = {'cli': {'name': '@wuying-team/wuying-cli', 'version': '0.1.0'}}
        if mixed:
            (root / '.changes/sdk.md').write_text(
                '---\nschema: 1\npackages:\n  js-sdk: minor\n  go-mobile: minor\n'
                'category: added\nbreaking: false\n---\n\n新增会话状态查询接口。\n')
            packages['js-sdk'] = {'name': '@wuying-team/wuying-sdk', 'version': '1.0.0'}
            (root / 'packages/go-sdk').mkdir(parents=True)
            (root / 'packages/go-sdk/go.mod').write_text('module github.com/aliyun/wuying-sdk-go\n')
        for unit, package in packages.items():
            target = root / 'packages' / unit
            target.mkdir(parents=True)
            lock = {**package, 'packages': {'': package}}
            if mixed and unit == 'cli':
                lock['packages']['node_modules/@wuying-team/wuying-sdk'] = {
                    'version': packages['js-sdk']['version'], 'resolved': 'file:../js-sdk'}
            for name, value in [('package.json', package), ('package-lock.json', lock)]:
                (target / name).write_text(json.dumps(value, indent=2) + '\n')
        self.git(root, 'add', '.'); self.git(root, 'commit', '-qm', 'source')
        source = self.git(root, 'rev-parse', 'HEAD')
        self.git(root, 'update-ref', 'refs/remotes/origin/master', source)

        def prepare(mode):
            source = self.git(root, 'rev-parse', 'HEAD')
            self.git(root, 'update-ref', 'refs/remotes/origin/master', source)
            args = ['node', str(root / 'scripts/release/release-plan.mjs'), mode, '--source', source,
                    '--batch', '20261224.1', '--output', '_output/request']
            if mode == 'prepare':
                args += ['--units', 'js-sdk,cli,go-mobile' if mixed else 'cli']
                if mixed:
                    args += ['--initial', '{"go-mobile":"0.1.0"}']
            subprocess.run(args, cwd=root, check=True, capture_output=True)
            report = json.loads((root / '_output/request/report.json').read_bytes())
            for item in report['files']:
                path = root / item['path']; path.parent.mkdir(parents=True, exist_ok=True)
                data = base64.b64decode(item['contentBase64'])
                if record_changes and mode != 'prepare':
                    data = (json.dumps({**json.loads(data), **record_changes}, indent=2) + '\n').encode()
                path.write_bytes(data)
                self.git(root, 'add', item['path'])
            return report

        prepare('prepare'); self.git(root, 'commit', '-qm', 'existing plan')
        base = self.git(root, 'rev-parse', 'HEAD')
        self.git(root, 'switch', '-qc', 'release/renewal')
        report = prepare('reauthorize-mixed' if mixed else 'reauthorize')
        if extra:
            (root / 'unexpected.txt').write_text('extra change')
            self.git(root, 'add', 'unexpected.txt')
        self.git(root, 'commit', '-qm', 'renew mixed plan' if mixed else 'renew same CLI plan')
        self.git(root, 'switch', '-q', 'master')
        self.git(root, 'merge', '--no-ff', '-m', 'merge renewal', '-m',
                 'Link: https://code.alibaba-inc.com/ytz/wuying-sdk/codereview/234', 'release/renewal')
        old = authorization.ROOT; authorization.ROOT = root
        self.addCleanup(setattr, authorization, 'ROOT', old)
        return root, base, report

    def test_reauthorization_is_a_real_new_merge_with_unchanged_plan(self):
        root, base, report = self.renewal_fixture()
        value = authorization.create_from_merge(argparse.Namespace())
        self.assertEqual(value['internalCR']['number'], 234)
        self.assertEqual(value['internalCommit'], self.git(root, 'rev-parse', 'HEAD'))
        self.assertEqual(value['reauthorization']['path'], report['files'][0]['path'])
        self.assertEqual(value['plan']['sha256'], authorization.digest((root / 'releases/20261224.1.json').read_bytes()))
        self.assertEqual(authorization.detect_request()['sourceCommit'], base)
        path = root / value['reauthorization']['path']; path.write_bytes(path.read_bytes() + b' ')
        with self.assertRaisesRegex(ValueError, '重新授权证据摘要改变'):
            authorization.validate(value)

    def test_mixed_reauthorization_binds_reviewed_base_and_original_plan(self):
        root, base, report = self.renewal_fixture(mixed=True)
        value = authorization.create_from_merge(argparse.Namespace())
        self.assertEqual([item['unit'] for item in value['releases']], ['js-sdk', 'cli', 'go-mobile'])
        self.assertEqual(self.git(root, 'show', '-s', '--format=%P', value['internalCommit']).split(),
                         [base, value['approvedHeadCommit']])
        self.assertEqual(authorization.detect_request()['sourceCommit'], base)
        original = subprocess.check_output(['git', 'show', base + ':releases/20261224.1.json'], cwd=root)
        self.assertEqual(value['plan']['sha256'], authorization.digest(original))
        path = f'releases/reauthorizations/20261224.1/{base}.json'
        self.assertEqual(value['reauthorization'], {'path': path, 'sha256': report['files'][0]['afterSha256']})
        record = json.loads((root / path).read_bytes())
        self.assertEqual(record, {
            'schemaVersion': 1, 'purpose': 'reauthorize-unpublished-js-cli-go-mobile', 'batchId': '20261224.1',
            'preparation': {'sourceCommit': base}, 'planSha256': value['plan']['sha256']})
        other_batch = '20261224.2'
        with self.assertRaisesRegex(ValueError, '批次'):
            authorization.renewal_record(f'releases/reauthorizations/{other_batch}/{base}.json',
                                         json.dumps({**record, 'batchId': other_batch}), original)

    def test_reauthorization_rejects_swapped_purposes_and_mismatched_records(self):
        for mixed, change, error in [
            (True, {'purpose': 'reauthorize-unpublished-cli'}, '用途'),
            (False, {'purpose': 'reauthorize-unpublished-js-cli-go-mobile'}, '用途'),
            (True, {'planSha256': 'a' * 64}, '计划摘要'),
            (True, {'batchId': '20261224.2'}, '记录身份')]:
            with self.subTest(mixed=mixed, change=change):
                self.renewal_fixture(mixed=mixed, record_changes=change)
                with self.assertRaisesRegex(ValueError, error):
                    authorization.create_from_merge(argparse.Namespace())

    def test_reauthorization_cannot_smuggle_source_edits_in_the_approval(self):
        self.renewal_fixture(extra=True)
        with self.assertRaisesRegex(ValueError, '确定性生成内容不一致'):
            authorization.create_from_merge(argparse.Namespace())


if __name__ == '__main__':
    unittest.main()
