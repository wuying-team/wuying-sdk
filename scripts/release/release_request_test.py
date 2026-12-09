#!/usr/bin/env python3
"""内网申请离线替身测试：默认预演、身份隔离、超时回读与重复申请拒绝。"""
import base64
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import tempfile
import textwrap
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('release_request', Path(__file__).with_name('release-request.py'))
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
S, HEAD, TREE = [letter * 40 for letter in 'abc']


def report_fixture():
    content = '新版本\n'.encode()
    return {'schemaVersion': 1, 'operation': 'prepare', 'sourceCommit': S, 'batchId': '20261203.1',
            'files': [{'path': 'releases/20261203.1.json', 'beforeSha256': None,
                       'afterSha256': hashlib.sha256(content).hexdigest(), 'contentBase64': base64.b64encode(content).decode()}]}


def request_fixture(report=None):
    report = report or report_fixture()
    return {'id': 12, 'projectPath': r.REPO, 'sourceBranch': r.request_branch(report), 'targetBranch': 'master',
            'state': 'opened', 'title': '发布准备 ' + report['batchId'], 'description': r.request_description(report)}


class RequestTests(unittest.TestCase):
    def test_agent_task_authorization_and_preparation_evidence(self):
        self.assertEqual(r.task_authorization('MANUAL', 'false', '', S)['triggerMode'], 'MANUAL')
        auth = r.task_authorization('AGENT', 'true', S, S)
        for trigger, approved, expected in [('PUSH', 'true', S), ('AGENT', 'false', S), ('AGENT', '1', S),
                                            ('AGENT', 'true', ''), ('AGENT', 'true', HEAD), ('AGENT', 'true', '0' * 40)]:
            with self.subTest(trigger=trigger, approved=approved, expected=expected), self.assertRaises(ValueError):
                r.task_authorization(trigger, approved, expected, S)
        with tempfile.TemporaryDirectory() as temporary:
            filename = Path(temporary) / 'report.json'
            audit = filename.parent / 'task-authorization.json'
            run = {'triggerMode': 'AGENT', 'params': {'agent_task_approved': True, 'expected_source_sha': S,
                                                     'execute': True, 'approved': True}}
            with self.assertRaises(ValueError): r.preparation_authorization(run, S, filename)
            audit.write_text(json.dumps(auth))
            self.assertEqual(r.preparation_authorization(run, S, filename), auth)
            for key in ('execute', 'approved', 'agent_task_approved'):
                for value in (None, False, 1, 'TRUE'):
                    original = run['params'][key]; run['params'][key] = value
                    with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                        r.preparation_authorization(run, S, filename)
                    run['params'][key] = original
            audit.write_text(json.dumps({**auth, 'triggerMode': 'MANUAL'}))
            with self.assertRaises(ValueError): r.preparation_authorization(run, S, filename)
            audit.write_text(json.dumps(auth)); run['params']['expected_source_sha'] = HEAD
            with self.assertRaises(ValueError): r.preparation_authorization(run, S, filename)
            self.assertEqual(r.preparation_authorization({'triggerMode': 'MANUAL'}, S, filename)['triggerMode'], 'MANUAL')

    def test_agent_default_preparation_is_read_only_and_audited(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            filename = root / '_output/report.json'; filename.parent.mkdir()
            filename.write_text(json.dumps(report_fixture()))
            env = {'TRIGGER_MODE': 'AGENT', 'AGENT_TASK_APPROVED': 'true', 'EXPECTED_SOURCE_SHA': S}
            with patch.object(r, 'ROOT', root), patch.object(r, 'verify_report') as verify, \
                 patch.object(r, 'execute') as execute, patch.object(r, 'check_request') as check, \
                 patch.dict(os.environ, env, clear=True), patch.object(r.os.sys, 'argv', ['request', '--report', '_output/report.json']):
                r.main()
                execute.assert_not_called(); check.assert_not_called(); verify.assert_called_once()
                result = json.loads((root / '.ci-results/release-request/result.json').read_text())
                self.assertEqual((result['status'], result['triggerMode'], result['agentTaskApproved']), ('dry-run-passed', 'AGENT', True))
                verify.reset_mock(); os.environ['AGENT_TASK_APPROVED'] = 'false'
                with self.assertRaises(ValueError): r.main()
                verify.assert_not_called()

    def test_report_validation_does_not_pass_write_credentials_to_generator(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            report = report_fixture()
            with patch.object(r, 'ROOT', root), patch.object(r, 'git', side_effect=[S, '']), \
                 patch.object(r, 'command') as command, patch.dict(os.environ, {'PATH': '/bin', 'GH_TOKEN': '测试写身份', 'NODE_AUTH_TOKEN': '测试包仓身份'}, clear=True):
                r.verify_report(report, '_output/report.json')
                env = command.call_args.kwargs['env']
                self.assertNotIn('GH_TOKEN', env)
                self.assertNotIn('NODE_AUTH_TOKEN', env)
                self.assertTrue(env['HOME'].endswith('release-generator-home'))

    def test_evidence_context_is_forwarded_without_any_write_identity(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            for operation in ('prepare', 'archive'):
                report = report_fixture()
                report['operation'] = operation
                report['plan'] = {'preparation': {'completed': [{'status': 'completed'}]}}
                env = {'HOME': str(root / 'original'), 'PATH': '/bin',
                       'RELEASE_ARCHIVE_READONLY_HOME': str(root / 'readonly'),
                       'RELEASE_ARCHIVE_READONLY_AUTH_CONFIRMED': 'true',
                       'RELEASE_ARCHIVE_GH_READ_TOKEN': '测试只读身份',
                       'GH_TOKEN': '测试写身份', 'NODE_AUTH_TOKEN': '测试包仓身份',
                       'RELEASE_REPO_WRITER_HOME': str(root / 'writer')}
                with patch.object(r, 'ROOT', root), patch.object(r, 'git', side_effect=[S, '']), \
                     patch.object(r, 'command') as command, patch.dict(os.environ, env, clear=True):
                    r.verify_report(report, '_output/report.json')
                    actual = command.call_args.kwargs['env']
                    self.assertEqual(actual['HOME'], str(root / 'readonly'))
                    self.assertEqual(actual['RELEASE_ARCHIVE_READONLY_HOME'], actual['HOME'])
                    self.assertEqual(actual['RELEASE_ARCHIVE_READONLY_AUTH_CONFIRMED'], 'true')
                    self.assertEqual(actual['GH_TOKEN'], '测试只读身份')
                    self.assertEqual(set(actual), {'PATH', 'HOME', 'GIT_CONFIG_NOSYSTEM', 'GH_TOKEN',
                                                  'RELEASE_ARCHIVE_READONLY_HOME', 'RELEASE_ARCHIVE_READONLY_AUTH_CONFIRMED'})

    def test_missing_or_unisolated_reader_stops_before_generator_or_remote_actions(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            for operation in ('prepare', 'archive'):
                for extra in ({}, {'RELEASE_ARCHIVE_READONLY_AUTH_CONFIRMED': 'true',
                                   'RELEASE_ARCHIVE_READONLY_HOME': 'relative'},
                              {'RELEASE_ARCHIVE_READONLY_AUTH_CONFIRMED': 'true',
                               'RELEASE_ARCHIVE_READONLY_HOME': str(root / 'original/../original')}):
                    report = report_fixture(); report['operation'] = operation
                    report['plan'] = {'preparation': {'completed': [{'status': 'completed'}]}}
                    with patch.object(r, 'ROOT', root), patch.object(r, 'git', side_effect=[S, '']), \
                         patch.object(r, 'command') as command, patch.object(r, 'a1') as a1, \
                         patch.dict(os.environ, {'HOME': str(root / 'original'), **extra}, clear=True):
                        with self.assertRaises(ValueError): r.verify_report(report, '_output/report.json')
                        command.assert_not_called()
                        a1.assert_not_called()

    def test_pipeline_generator_uses_same_isolated_context_for_fetch_and_planner(self):
        text = (Path(__file__).resolve().parents[2] / '.aoneci/release-prepare.yml').read_text()
        script = textwrap.dedent(re.search(r"python3 - <<'PY'\n(.*?)\n          PY", text, re.S).group(1))
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            for operation in ('prepare', 'archive'):
                env = {'HOME': str(root / 'original'), 'PATH': '/bin', 'READONLY_HOME': str(root / 'readonly'),
                       'READONLY_AUTH_CONFIRMED': 'true', 'GH_TOKEN': '测试只读身份', 'NODE_AUTH_TOKEN': '测试包仓身份',
                       'RELEASE_REPO_WRITER_HOME': str(root / 'writer'), 'SOURCE_SHA': S, 'BATCH': '20261203.1',
                       'UNITS': 'cli', 'INITIAL_VERSIONS': '{}', 'OPERATION': operation,
                       'EVIDENCE_RUNS': json.dumps([{'publicRunId': 101, 'anpmRunId': 201}])}
                with patch.dict(os.environ, env, clear=True), patch.object(r.subprocess, 'run') as run:
                    exec(compile(script, '<受控只读生成步骤>', 'exec'), {})
                    self.assertEqual(run.call_count, 2)
                    first, second = run.call_args_list
                    self.assertIn('fetch-completion', first.args[0])
                    self.assertIn('--anpm-run-id', first.args[0])
                    self.assertEqual(second.args[0][0], 'node')
                    self.assertIn('--evidence' if operation == 'archive' else '--completed', second.args[0])
                    actual = first.kwargs['env']
                    self.assertEqual(actual, second.kwargs['env'])
                    self.assertEqual(actual['HOME'], str(root / 'readonly'))
                    self.assertEqual(actual['RELEASE_ARCHIVE_READONLY_HOME'], actual['HOME'])
                    self.assertEqual(actual['RELEASE_ARCHIVE_READONLY_AUTH_CONFIRMED'], 'true')
                    self.assertNotIn('NODE_AUTH_TOKEN', actual)
                    self.assertNotIn('RELEASE_REPO_WRITER_HOME', actual)
                for invalid in ({'READONLY_AUTH_CONFIRMED': 'false'}, {'READONLY_HOME': 'relative'},
                                {'READONLY_HOME': str(root / 'original/../original')}):
                    with patch.dict(os.environ, {**env, **invalid}, clear=True), patch.object(r.subprocess, 'run') as run:
                        with self.assertRaises(SystemExit): exec(compile(script, '<受控只读生成步骤>', 'exec'), {})
                        run.assert_not_called()

    def test_writer_and_reader_path_alias_cannot_share_identity(self):
        env = {'HOME': '/受控测试/原身份', 'RELEASE_REPO_WRITE_ENABLED': 'true',
               'RELEASE_REPO_WRITER_CONFIRMED': 'true', 'RELEASE_REPO_WRITER_HOME': '/受控测试/共同身份',
               'RELEASE_ARCHIVE_READONLY_HOME': '/受控测试/共同身份/../共同身份'}
        with patch.object(r, 'verify_report'), patch.object(r, 'command') as command, patch.dict(os.environ, env, clear=True):
            with self.assertRaises(ValueError): r.execute(report_fixture(), '_output/report.json', approved=True)
            command.assert_not_called()

    def test_report_rejects_path_escape_duplicate_and_tampered_target(self):
        with tempfile.TemporaryDirectory() as temporary:
            with patch.object(r, 'ROOT', Path(temporary).resolve()), patch.object(r, 'git', side_effect=lambda *args: S if args[0] == 'rev-parse' else ''), patch.object(r, 'command'):
                report = report_fixture(); report['files'][0]['path'] = '../escape'
                with self.assertRaises(ValueError): r.verify_report(report, '_output/report.json')
                report = report_fixture(); report['files'][0]['afterSha256'] = '0' * 64
                with self.assertRaises(ValueError): r.verify_report(report, '_output/report.json')
                report = report_fixture(); report['files'] *= 2
                with self.assertRaises(ValueError): r.verify_report(report, '_output/report.json')

    def test_missing_writer_authority_causes_no_remote_actions(self):
        with patch.object(r, 'verify_report'), patch.dict(os.environ, {}, clear=True), patch.object(r, 'a1') as a1:
            with self.assertRaises(ValueError): r.execute(report_fixture(), '_output/report.json', approved=True)
            a1.assert_not_called()

    def test_matching_requests_reads_accepted_and_refuses_merged(self):
        request = {**request_fixture(), 'state': 'accepted'}
        detail = {key: value for key, value in request.items() if key != 'projectPath'}
        def response(*args):
            if args[:3] == ('repo', 'mr', 'view'):
                self.assertEqual(args[3:], ('12', '-f', 'json'))
                return json.dumps({'mergeRequest': detail}).encode()
            state = args[args.index('--state') + 1]
            page = args[args.index('--page') + 1]
            return json.dumps([request] if state == 'accepted' and page == '1' else []).encode()
        with patch.object(r, 'a1', side_effect=response):
            self.assertEqual(r.matching_requests('release/20261203.1'), [detail])
        merged = {**request, 'state': 'merged'}
        def merged_response(*args):
            state = args[args.index('--state') + 1]
            return json.dumps([merged] if state == 'merged' else []).encode()
        with patch.object(r, 'a1', side_effect=merged_response) as a1:
            with self.assertRaises(ValueError): r.matching_requests('release/20261203.1')
            self.assertFalse(any(call.args[:3] == ('repo', 'mr', 'view') for call in a1.call_args_list))

    def test_request_list_rejects_wrong_repository_branch_state_id_and_payload(self):
        for extra in [{'id': 0}, {'id': True}, {'id': '12'}, {'projectPath': 'other/sdk'}, {'projectPath': None},
                      {'sourceBranch': 'feature/unrelated'}, {'targetBranch': 'main'}, {'state': 'closed'}]:
            with self.subTest(extra=extra), patch.object(r, 'a1', return_value=json.dumps([{**request_fixture(), **extra}]).encode()) as a1:
                with self.assertRaises(ValueError): r.matching_requests('release/20261203.1')
                self.assertEqual(a1.call_count, 1)
        for payload in [None, 1, {}, {'items': {}}, [None], ['invalid']]:
            with self.subTest(payload=payload), patch.object(r, 'a1', return_value=json.dumps(payload).encode()):
                with self.assertRaises(ValueError): r.matching_requests('release/20261203.1')

    def test_request_discovery_deduplicates_id_then_rechecks_current_detail(self):
        listed = {**request_fixture(), 'state': 'reopened'}
        detail = {key: value for key, value in request_fixture().items() if key != 'projectPath'}
        detail['state'] = 'accepted'
        def response(*args):
            if args[:3] == ('repo', 'mr', 'view'):
                return json.dumps({'mergeRequest': detail}).encode()
            state = args[args.index('--state') + 1]
            page = args[args.index('--page') + 1]
            rows = [{**listed, 'state': 'accepted' if state == 'accepted' else 'reopened'}] if page == '1' and state != 'merged' else []
            return json.dumps(rows).encode()
        with patch.object(r, 'a1', side_effect=response) as a1:
            self.assertEqual(r.matching_requests('release/20261203.1'), [detail])
            self.assertEqual(sum(call.args[:3] == ('repo', 'mr', 'view') for call in a1.call_args_list), 1)
            for extra in [{'id': 13}, {'state': 'merged'}, {'state': 'closed'}, {'sourceBranch': 'other'}, {'targetBranch': 'main'}]:
                with self.subTest(extra=extra):
                    original = dict(detail)
                    detail.update(extra)
                    try:
                        with self.assertRaises(ValueError): r.matching_requests('release/20261203.1')
                    finally:
                        detail.clear(); detail.update(original)

    def test_request_detail_requires_verified_envelope_and_propagates_read_failure(self):
        for value in [None, [], {}, {'mergeRequest': None}, request_fixture()]:
            with self.subTest(value=value), patch.object(r, 'a1', return_value=json.dumps(value).encode()):
                with self.assertRaises(ValueError): r.request_view(12, 'release/20261203.1')
        with patch.object(r, 'a1', side_effect=ValueError('只读查询失败')):
            with self.assertRaises(ValueError): r.matching_requests('release/20261203.1')

    def test_existing_request_must_match_source_and_report(self):
        for operation in ('prepare', 'archive'):
            report = report_fixture(); report['operation'] = operation
            expected = request_fixture(report)
            r.verify_request(expected, report)
            for extra in [{'description': '来源不同'}, {'title': '其他申请'}, {'targetBranch': 'main'},
                          {'sourceBranch': 'release/other'}, {'projectPath': 'other/sdk'}, {'state': 'merged'}, {'id': True}]:
                with self.subTest(operation=operation, extra=extra), self.assertRaises(ValueError):
                    r.verify_request({**expected, **extra}, report)

    def test_conflicting_existing_request_stops_before_branch_or_commit_write(self):
        report = report_fixture()
        request = request_fixture(report)
        env = {'HOME': '/受控测试/原身份', 'RELEASE_REPO_WRITE_ENABLED': 'true',
               'RELEASE_REPO_WRITER_CONFIRMED': 'true', 'RELEASE_REPO_WRITER_HOME': '/受控测试/团队写身份'}
        cases = [[{**request, 'description': '其他报告'}], [{**request, 'title': '其他申请'}],
                 [{**request, 'sourceBranch': 'feature/other'}], [{**request, 'state': 'merged'}],
                 [request, {**request, 'id': 13}]]
        for requests in cases:
            with self.subTest(requests=requests), patch.dict(os.environ, env, clear=True), \
                 patch.object(r, 'verify_report'), patch.object(r, 'command'), \
                 patch.object(r, 'a1', return_value=S.encode()) as a1, \
                 patch.object(r, 'matching_requests', return_value=requests), \
                 patch.object(r, 'expected_tree') as tree, patch.object(r, 'branch_head') as branch:
                with self.assertRaises(ValueError): r.execute(report, '_output/report.json', approved=True)
                self.assertEqual(a1.call_args_list[0].args, ('repo', 'commit', 'view', 'master', '-q'))
                self.assertEqual(a1.call_count, 1)
                tree.assert_not_called(); branch.assert_not_called()

    def check_exercise(self, run_extra=None, pipeline_extra=None, request_extra=None,
                       heads=None, fetched=HEAD, parents=S, tree=TREE, current_extra=None):
        report = report_fixture()
        request = request_fixture(report)
        run = {'id': 101, 'projectId': 309686, 'pipelineId': 202, 'status': 'SUCCESS', 'revision': S,
               'ref': 'refs/heads/master', 'triggerMode': 'MANUAL', 'pipelineName': 'wuying-sdk 发布准备', **(run_extra or {})}
        pipeline = {'id': 202, 'repo': r.REPO, 'path': '.aoneci/release-prepare.yml', **(pipeline_extra or {})}
        env = {'HOME': '/受控测试/原身份', 'PATH': '/bin',
               'RELEASE_ARCHIVE_READONLY_AUTH_CONFIRMED': 'true',
               'RELEASE_ARCHIVE_READONLY_HOME': '/受控测试/只读身份',
               'RELEASE_REPO_WRITER_HOME': '/受控测试/写身份',
               'GH_TOKEN': '禁止继承的写令牌', 'NODE_AUTH_TOKEN': '禁止继承的包仓令牌'}
        reader = {'HOME': '/受控测试/只读身份', 'PATH': '/bin', 'GIT_CONFIG_NOSYSTEM': '1'}
        def a1(*args):
            self.assertEqual(r.WRITER_ENV, reader)
            if args[:3] == ('ci', 'run', 'get'): return json.dumps(run).encode()
            if args[:3] == ('ci', 'pipeline', 'get'): return json.dumps(pipeline).encode()
            if args[:3] == ('repo', 'commit', 'view'): return S.encode()
            raise AssertionError('只读复核不能调用写操作：' + str(args))
        def git(*args, **kwargs):
            self.assertEqual(kwargs.get('env'), reader)
            if args == ('rev-parse', 'FETCH_HEAD'): return fetched
            if args == ('show', '-s', '--format=%P', 'FETCH_HEAD'): return parents
            if args == ('rev-parse', 'FETCH_HEAD^{tree}'): return tree
            raise AssertionError(args)
        previous = {'HOME': '先前身份，必须恢复'}
        with patch.dict(os.environ, env, clear=True), patch.object(r, 'WRITER_ENV', previous), \
             patch.object(r, 'verify_report'), patch.object(r, 'a1', side_effect=a1), \
             patch.object(r, 'matching_requests', return_value=[{**request, **(request_extra or {})}]), \
             patch.object(r, 'request_view', return_value={**request, **(current_extra or {})}), \
             patch.object(r, 'branch_head', side_effect=heads or [HEAD, HEAD]), \
             patch.object(r, 'git', side_effect=git), patch.object(r, 'command') as command, \
             patch.object(r, 'expected_tree', return_value=TREE) as expected_tree:
            try:
                result = r.check_request(report, '_output/report.json', 12, HEAD, 101)
                self.assertEqual(result['status'], 'request-evidence-verified')
                self.assertEqual(result['sourceCommit'], S)
                self.assertEqual(result['headCommit'], HEAD)
                self.assertEqual(result['requestId'], 12)
                self.assertEqual(result['preparationRunId'], 101)
                self.assertEqual(result['tree'], TREE)
                self.assertEqual(result['reportSha256'], hashlib.sha256(json.dumps(report, sort_keys=True).encode()).hexdigest())
                command.assert_called_once_with(['git', 'fetch', '--no-tags', 'origin', 'refs/heads/release/20261203.1'], env=reader)
                self.assertEqual(expected_tree.call_args.kwargs['isolated_env'], reader)
                return result
            finally:
                self.assertIs(r.WRITER_ENV, previous)

    def test_trusted_request_check_binds_source_head_tree_run_and_never_writes(self):
        self.check_exercise()

    def test_trusted_request_check_refuses_foreign_failed_or_preview_preparation(self):
        for extra in [{'id': True}, {'id': 102}, {'projectId': True}, {'projectId': 1}, {'pipelineId': True},
                      {'status': 'RUNNING'}, {'revision': HEAD}, {'ref': 'refs/heads/feature/unsafe'},
                      {'triggerMode': 'PUSH'}, {'pipelineName': 'wuying-sdk CI'}]:
            with self.subTest(extra=extra), self.assertRaises(ValueError): self.check_exercise(run_extra=extra)
        for extra in [{'id': 203}, {'repo': 'other/sdk'}, {'path': '.aoneci/pipeline-ci.yml'}]:
            with self.subTest(extra=extra), self.assertRaises(ValueError): self.check_exercise(pipeline_extra=extra)

    def test_trusted_request_check_refuses_request_races_and_extra_candidate_changes(self):
        for options in [{'request_extra': {'id': 13}}, {'request_extra': {'description': '其他报告'}},
                        {'heads': [S]}, {'heads': [HEAD, S]}, {'fetched': S},
                        {'parents': S + ' ' + HEAD}, {'tree': S},
                        {'current_extra': {'state': 'merged'}}, {'current_extra': {'description': '复核期间改变'}}]:
            with self.subTest(options=options), self.assertRaises(ValueError): self.check_exercise(**options)

    def test_trusted_request_check_requires_isolated_reader_and_valid_ids(self):
        report = report_fixture()
        env = {'HOME': '/受控测试/原身份', 'RELEASE_ARCHIVE_READONLY_AUTH_CONFIRMED': 'true',
               'RELEASE_ARCHIVE_READONLY_HOME': '/受控测试/只读身份'}
        for args in [(True, HEAD, 101), (12, '0' * 40, 101), (12, HEAD, True), (12, HEAD, 0)]:
            with self.subTest(args=args), patch.dict(os.environ, env, clear=True), \
                 patch.object(r, 'verify_report') as verify, patch.object(r, 'a1') as a1:
                with self.assertRaises(ValueError): r.check_request(report, '_output/report.json', *args)
                verify.assert_not_called(); a1.assert_not_called()
        for extra in [{'RELEASE_ARCHIVE_READONLY_AUTH_CONFIRMED': 'false'}, {'RELEASE_ARCHIVE_READONLY_HOME': 'relative'},
                      {'RELEASE_ARCHIVE_READONLY_HOME': '/受控测试/原身份/../原身份'},
                      {'RELEASE_REPO_WRITER_HOME': '/受控测试/只读身份'}]:
            with self.subTest(extra=extra), patch.dict(os.environ, {**env, **extra}, clear=True), \
                 patch.object(r, 'verify_report'), patch.object(r, 'a1') as a1:
                with self.assertRaises(ValueError): r.check_request(report, '_output/report.json', 12, HEAD, 101)
                a1.assert_not_called()

    def test_expected_tree_can_use_only_the_selected_read_identity(self):
        reader = {'HOME': '/受控测试/只读身份', 'PATH': '/bin', 'GIT_CONFIG_NOSYSTEM': '1'}
        with patch.dict(os.environ, {'GH_TOKEN': '禁止传递'}, clear=True), patch.object(r, 'git', return_value=TREE) as git:
            self.assertEqual(r.expected_tree(report_fixture(), Path('/受控测试/index'), isolated_env=reader), TREE)
            for call in git.call_args_list:
                self.assertEqual(call.kwargs['env'], {**reader, 'GIT_INDEX_FILE': '/受控测试/index/index'})

    def test_evidence_check_entry_stays_separate_and_requires_platform_trust(self):
        root = Path(__file__).resolve().parents[2]
        text = (root / '.aoneci/release-evidence-check.yml').read_text()
        self.assertNotRegex(text, r'^triggers:', '不能自动向业务 MR 注入只读身份')
        self.assertIn("WUYING_RELEASE_CHECK_TRUSTED_ENTRY_CONFIRMED ?: 'false'", text)
        self.assertLess(text.index('test "$SOURCE_BRANCH" = master'), text.index('secrets.WUYING_ARCHIVE_GH_READ_TOKEN'))
        self.assertIn('--check-request', text)
        self.assertNotIn('--execute', text)
        self.assertNotIn('when: ${{always()}}', text)
        for path in (root / 'docs/archive/cicd/legacy-aoneci/pipeline-ci.yml',
                     root / '.aoneci/include/jobs/changelog-check.yaml'):
            self.assertNotIn('release-evidence-check', path.read_text())
            self.assertNotIn('secrets.WUYING_ARCHIVE', path.read_text())

    def exercise(self, existing=False, timeout=False, conflict=False):
        report = report_fixture()
        state = {'head': HEAD if existing else None, 'tree': TREE if existing else S, 'requests': []}
        calls = []
        request = request_fixture(report)
        if existing: state['requests'] = [request]
        def a1(*args):
            calls.append(args)
            if args[:3] == ('repo', 'commit', 'view'): return S.encode()
            if args[:3] == ('repo', 'branch', 'create'):
                state['head'] = S
                return b'{}'
            if args[:3] == ('repo', 'file', 'commit'):
                state.update(head=HEAD, tree=TREE if not conflict else S)
                if timeout: raise TimeoutError('模拟已提交后响应超时')
                return b'{}'
            if args[:3] == ('repo', 'mr', 'create'):
                state['requests'] = [request]
                if timeout: raise TimeoutError('模拟已创建后响应超时')
                return b'{}'
            raise AssertionError(args)
        def git(*args, **kwargs):
            if args == ('rev-parse', 'FETCH_HEAD^{tree}'): return state['tree']
            if args == ('rev-parse', 'FETCH_HEAD'): return HEAD
            if args[:2] == ('show', '-s'): return S
            raise AssertionError(args)
        env = {'RELEASE_REPO_WRITE_ENABLED': 'true', 'RELEASE_REPO_WRITER_CONFIRMED': 'true',
               'RELEASE_REPO_WRITER_HOME': '/受控测试/团队写身份', 'PATH': '/bin'}
        with patch.object(r, 'verify_report'), patch.object(r, 'expected_tree', return_value=TREE), \
             patch.object(r, 'branch_head', side_effect=lambda branch: state['head']), \
             patch.object(r, 'matching_requests', side_effect=lambda branch: state['requests']), \
             patch.object(r, 'command'), patch.object(r, 'git', side_effect=git), patch.object(r, 'a1', side_effect=a1), \
             patch.dict(os.environ, env, clear=True):
            if conflict:
                with self.assertRaises(ValueError): r.execute(report, '_output/report.json', approved=True)
            else:
                result = r.execute(report, '_output/report.json', approved=True)
                self.assertEqual(result['status'], 'request-confirmed')
        return calls

    def test_identical_branch_and_request_are_reused_without_write(self):
        calls = self.exercise(existing=True)
        self.assertFalse(any(args[1:3] in (('branch', 'create'), ('file', 'commit'), ('mr', 'create')) for args in calls))

    def test_timeout_reads_objects_and_never_replays_write(self):
        calls = self.exercise(timeout=True)
        self.assertEqual(sum(args[:3] == ('repo', 'file', 'commit') for args in calls), 1)
        self.assertEqual(sum(args[:3] == ('repo', 'mr', 'create') for args in calls), 1)

    def test_conflicting_commit_prevents_request_creation(self):
        calls = self.exercise(conflict=True)
        self.assertFalse(any(args[:3] == ('repo', 'mr', 'create') for args in calls))


if __name__ == '__main__': unittest.main()
