#!/usr/bin/env python3
import argparse
import importlib.util
import json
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

    def fixture(self):
        temporary = tempfile.TemporaryDirectory()
        root = Path(temporary.name)
        self.git(root, 'init', '-q')
        self.git(root, 'config', 'user.name', 'Release Test')
        self.git(root, 'config', 'user.email', 'release@example.invalid')
        (root / '.changes').mkdir()
        (root / 'releases').mkdir()
        fragment = root / '.changes/business.md'
        fragment.write_text('release change\n')
        self.git(root, 'add', '.')
        self.git(root, 'commit', '-qm', 'base')
        self.git(root, 'switch', '-qc', 'release/prepare')
        plan = {'schemaVersion': 1, 'status': 'planned', 'batchId': '20261214.1',
                'fragments': [{'path': '.changes/business.md'}],
                'packages': [{'unit': 'js-sdk', 'version': '2.0.0', 'publishRequired': True,
                              'requiredChannels': ['npm', 'githubRelease']}]}
        (root / 'releases/20261214.1.json').write_text(json.dumps(plan) + '\n')
        self.git(root, 'add', '.')
        self.git(root, 'commit', '-qm', 'release plan')
        head = self.git(root, 'rev-parse', 'HEAD')
        self.git(root, 'switch', '-q', 'master')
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


if __name__ == '__main__':
    unittest.main()
