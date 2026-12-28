#!/usr/bin/env python3
"""晋级离线回归：隔离 Git 仓库与模拟 API，不调用 GitHub 或内网服务。"""
import base64
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

import promotion_recovery as p

ROOT = Path(__file__).resolve().parents[2]
REAL_GIT = shutil.which('git')
REAL_OPENSSL = shutil.which('openssl')
REAL_PYTHON = sys.executable
spec = importlib.util.spec_from_file_location('distribution_fixtures', ROOT / 'scripts/release/node_distribution_test.py')
f = importlib.util.module_from_spec(spec)
spec.loader.exec_module(f)

WORKFLOW = 'on: workflow_dispatch\njobs:\n  check:\n    runs-on: ubuntu-latest\n    steps: [{run: "true"}]\n'
INSTALLATION = {
    'id': 2, 'app_id': 1, 'app_slug': 'wuying-team-publisher',
    'account': {'type': 'Organization', 'login': 'wuying-team'},
    'suspended_at': None, 'suspended_by': None, 'permissions': {'workflows': 'write'},
}

GIT_MOCK = r'''
import json, os, subprocess, sys
from pathlib import Path
args = sys.argv[1:]
url = 'https://github.com/' + os.environ['GITHUB_REPOSITORY'] + '.git'
args = [os.environ['PUBLIC_BARE'] if arg == url else arg for arg in args]
if any('authorization:' in arg.lower() for arg in args): raise SystemExit('禁止在 Git 参数中传递认证头')
if 'diff' in args and args[-1].rstrip('/') == '.github/workflows':
    if '--no-renames' not in args or os.environ.get('FAIL_WORKFLOW_DIFF') == 'true': raise SystemExit(128)
if 'fetch' in args:
    public = 'refs/heads/main:refs/remotes/origin/main' in args
    key = 'public' if public else 'internal'
    trace = Path(os.environ['FETCH_TRACE'])
    calls = json.loads(trace.read_text())
    calls.append({'target': key, 'args': [arg for arg in args if 'extraheader=' not in arg]})
    trace.write_text(json.dumps(calls))
    attempt = sum(call['target'] == key for call in calls)
    if attempt <= int(os.environ.get(key.upper() + '_FETCH_FAILURES', '0')):
        print('模拟 Git RPC 连接中断与 early EOF', file=sys.stderr)
        raise SystemExit(128)
if 'push' in args:
    if any(arg in ('--force', '-f', '--mirror', '--all') or ':refs/heads/main' in arg for arg in args):
        raise SystemExit('禁止强推或直推 main')
    with open(os.environ['WRITES'], 'a') as stream: stream.write('branch\n')
    if os.environ.get('NO_APPLY_PUSH') == 'true': raise SystemExit(1)
if 'ls-remote' in args:
    ref = next(arg for arg in reversed(args) if arg.startswith('refs/'))
    target = 'main' if ref == 'refs/heads/main' else 'branch'
    trace = Path(os.environ['REMOTE_TRACE'])
    calls = json.loads(trace.read_text())
    calls.append({'target': target, 'ref': ref,
                  'args': [arg for arg in args if 'extraheader=' not in arg]})
    trace.write_text(json.dumps(calls))
    attempt = sum(call['target'] == target for call in calls)
    if attempt <= int(os.environ.get(target.upper() + '_REMOTE_FAILURES', '0')):
        print('模拟 ls-remote 连接超时', file=sys.stderr)
        raise SystemExit(128)
if 'ls-remote' in args and 'refs/heads/main' in args and os.environ.get('RACE_MAIN') == 'true':
    print('0' * 40 + '\trefs/heads/main'); raise SystemExit(0)
result = subprocess.run([os.environ['REAL_GIT'], *args])
if 'push' in args and os.environ.get('TIMEOUT_PUSH') == 'true': raise SystemExit(28)
raise SystemExit(result.returncode)
'''

CURL_MOCK = r'''
import base64, json, os, subprocess, sys
from pathlib import Path
args = sys.argv[1:]
url = next(arg for arg in args if arg.startswith('https://'))
method = args[args.index('-X') + 1] if '-X' in args else 'GET'
if '@-' not in args or any('authorization:' in arg.lower() for arg in args): raise SystemExit('认证头须经标准输入传递')
auth = next((line for line in sys.stdin.read().splitlines() if line.startswith('Authorization: Bearer ')), '')
if url.endswith(('/installation', '/access_tokens')):
    signature = base64.urlsafe_b64encode(b'offline-signature').decode().rstrip('=')
    if auth.count('.') != 2 or not auth.endswith('.' + signature): raise SystemExit('未使用模拟 App JWT')
elif auth != 'Authorization: Bearer offline-installation-token':
    raise SystemExit('未使用模拟安装令牌')
state_file = Path(os.environ['PRS'])
prs = json.loads(state_file.read_text())
trace_file = Path(os.environ['API_TRACE'])
trace = json.loads(trace_file.read_text())
def trace_read(target):
    trace.append(target)
    trace_file.write_text(json.dumps(trace))
    return sum(item == target for item in trace)
repository = os.environ['GITHUB_REPOSITORY']
if method == 'GET' and url == 'https://api.github.com/repos/' + repository + '/installation':
    trace_read('installation')
    print(os.environ.get('INSTALLATION_RESPONSE', ''))
    if os.environ.get('FAIL_INSTALLATION_READ') == 'true':
        print('offline-installation-error', file=sys.stderr)
        raise SystemExit(22)
elif method == 'POST' and url == 'https://api.github.com/app/installations/2/access_tokens':
    with open(os.environ['WRITES'], 'a') as stream: stream.write('token\n')
    body = args[args.index('--data') + 1] if '--data' in args else ''
    with open(os.environ['TOKEN_TRACE'], 'a') as stream: stream.write(body + '\n')
    print(json.dumps({'token': 'offline-installation-token'}))
elif url.endswith('/graphql'):
    graphql_payload = json.loads(Path(args[args.index('--data-binary') + 1][1:]).read_text())
    with open(os.environ['GRAPHQL_TRACE'], 'a') as stream: stream.write(json.dumps(graphql_payload) + '\n')
    auto_attempt = Path(os.environ['WRITES']).read_text().splitlines().count('auto-merge') + 1
    with open(os.environ['WRITES'], 'a') as stream: stream.write('auto-merge\n')
    no_apply = (os.environ.get('NO_APPLY_AUTO') == 'true' or os.environ.get('AUTO_MERGE_ERROR') == 'true' or
                auto_attempt <= int(os.environ.get('NO_APPLY_AUTO_ATTEMPTS', '0')))
    if not no_apply:
        prs[0]['auto_merge'] = {'merge_method': 'merge'}
        if os.environ.get('MERGE_NOW') == 'true':
            git = [os.environ['REAL_GIT'], '-C', os.environ['PUBLIC_BARE']]
            tree = subprocess.check_output([*git, 'rev-parse', prs[0]['head']['sha'] + '^{tree}'], text=True).strip()
            merged = subprocess.check_output([*git, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com',
                                              'commit-tree', tree, '-p', os.environ['PUBLIC_BASE'], '-p', prs[0]['head']['sha']],
                                             input='Merge snapshot\n', text=True).strip()
            subprocess.run([*git, 'update-ref', 'refs/heads/main', merged], check=True)
            prs[0].update(state='closed', merged_at='2024-01-01T00:00:00Z', merge_commit_sha=merged)
            if os.environ.get('TAMPER_MERGED_PR') == 'true': prs[0]['body'] = '其他任务'
    if os.environ.get('RACE_AUTO_PR') == 'true' and auto_attempt == 1:
        prs[0]['body'] = '并发修改后的申请'
    state_file.write_text(json.dumps(prs))
    if os.environ.get('TIMEOUT_AUTO') == 'true': raise SystemExit(28)
    graphql_response = {'errors': [{'type': 'FORBIDDEN'}]} if os.environ.get('AUTO_MERGE_ERROR') == 'true' else {}
    if '--output' in args:
        Path(args[args.index('--output') + 1]).write_text(json.dumps(graphql_response))
    else:
        print(json.dumps(graphql_response))
    if '--write-out' in args: print('200', end='')
elif '/git/commits/' in url:
    attempt = trace_read('commit')
    if attempt <= int(os.environ.get('COMMIT_READ_FAILURES', '0')): raise SystemExit(28)
    git = [os.environ['REAL_GIT'], '-C', os.environ['PUBLIC_BARE']]
    sha = url.rsplit('/', 1)[1]
    tree = subprocess.check_output([*git, 'rev-parse', sha + '^{tree}'], text=True).strip()
    parents = subprocess.check_output([*git, 'rev-list', '-1', '--parents', sha], text=True).split()[1:]
    print(json.dumps({'tree': {'sha': tree}, 'parents': [{'sha': parent} for parent in parents]}))
elif '/pulls' in url:
    if method == 'POST':
        with open(os.environ['WRITES'], 'a') as stream: stream.write('pr\n')
        if os.environ.get('NO_APPLY_PR') != 'true':
            payload = json.loads(Path(args[args.index('--data-binary') + 1][1:]).read_text())
            sha = subprocess.check_output([os.environ['REAL_GIT'], '-C', os.environ['PUBLIC_BARE'],
                                           'rev-parse', 'refs/heads/' + payload['head']], text=True).strip()
            prs = [{'state': 'open', 'body': payload['body'], 'node_id': 'PR_fixture',
                    'user': {'type': 'Bot', 'login': os.environ.get('PROMOTION_ACTOR') or 'wuying-sdk-promotion[bot]'},
                    'html_url': 'https://github.com/' + repository + '/pull/1',
                    'head': {'sha': sha, 'ref': payload['head'], 'repo': {'full_name': repository}},
                    'base': {'sha': os.environ['PUBLIC_BASE'], 'ref': 'main', 'repo': {'full_name': repository}}}]
            state_file.write_text(json.dumps(prs))
        if os.environ.get('TIMEOUT_PR') == 'true': raise SystemExit(28)
        print('{}')
    else:
        attempt = trace_read('pulls')
        if attempt <= int(os.environ.get('PULL_READ_FAILURES', '0')): raise SystemExit(28)
        print(json.dumps(prs))
else:
    raise SystemExit('未模拟的 API，拒绝访问网络')
'''

PYTHON_MOCK = r'''
import io, json, os, sys, urllib.request
if (sys.argv[1:] and sys.argv[1].endswith('public_projection.py')) or sys.argv[1:3] == ['-B', 'scripts/ci/promotion_recovery.py']:
    os.execv(os.environ['REAL_PYTHON'], [os.environ['REAL_PYTHON'], *sys.argv[1:]])
source = sys.stdin.read()
if sys.argv[1:] != ['-'] or 'd.protected_main' not in source:
    raise SystemExit('不执行候选 Python')
def urlopen(request, timeout=None):
    if os.environ.get('DENY_PROTECTION') == 'true': raise PermissionError('模拟保护读取权限不足')
    prefix = 'https://api.github.com/repos/wuying-team/wuying-sdk'
    if not request.full_url.startswith(prefix): raise ValueError('拒绝其他目标')
    key = request.full_url[len(prefix):].lstrip('/').split('&per_page=')[0]
    if key.startswith('rulesets?'): key = 'rulesets?includes_parents=true'
    objects = json.loads(os.environ['PROTECTION_OBJECTS'])
    return io.BytesIO(json.dumps(objects[key]).encode())
urllib.request.urlopen = urlopen
exec(compile(source, '<可信保护核验>', 'exec'), {})
'''


class PromotionTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='wuying-promotion-test-')
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.work, self.public = self.root / 'work', self.root / 'public'
        self.internal_bare, self.public_bare = self.root / 'internal.git', self.root / 'public.git'
        self.env = {key: os.environ[key] for key in ('PATH', 'SYSTEMROOT') if key in os.environ}
        self.env.update(HOME=str(self.root / 'home'), GIT_CONFIG_NOSYSTEM='1', GIT_ALLOW_PROTOCOL='file',
                        GIT_CONFIG_COUNT='1', GIT_CONFIG_KEY_0='core.hooksPath', GIT_CONFIG_VALUE_0='/dev/null',
                        GIT_AUTHOR_DATE='2024-01-01T00:00:00Z', GIT_COMMITTER_DATE='2024-01-01T00:00:00Z')
        Path(self.env['HOME']).mkdir()
        for bare, branch, work in [(self.internal_bare, 'master', self.work), (self.public_bare, 'main', self.public)]:
            self.git('init', '-q', '--bare', str(bare))
            self.git('-C', str(bare), 'symbolic-ref', 'HEAD', 'refs/heads/' + branch)
            self.git('init', '-q', '-b', branch, str(work))
            self.git('-C', str(work), 'config', 'user.name', 'Fixture')
            self.git('-C', str(work), 'config', 'user.email', 'fixture@example.com')
            self.git('-C', str(work), 'remote', 'add', 'origin', str(bare))
            (work / '.gitignore').write_text('/scripts/\n/.ci-results/\n')
            (work / 'sample.txt').write_text('base\n')
            (work / '.github/workflows').mkdir(parents=True)
            (work / '.github/workflows/base.yml').write_text('name: base\n' + WORKFLOW)
            (work / 'template.yml').write_text('name: template\n' + WORKFLOW)
            self.git('-C', str(work), 'add', '--all')
        (self.work / 'config').mkdir()
        (self.work / 'config/github-public-excludes.txt').write_text('private/\n')
        (self.work / 'private').mkdir()
        (self.work / 'private/internal.txt').write_text('internal only\n')
        self.git('-C', str(self.work), 'add', '--all')
        self.git('-C', str(self.work), 'commit', '-qm', 'Internal base')
        self.old = self.git('-C', str(self.work), 'rev-parse', 'HEAD')
        self.git('-C', str(self.public), 'commit', '-qm', 'Public base\n\nInternal-Commit: ' + self.old)
        self.base = self.git('-C', str(self.public), 'rev-parse', 'HEAD')
        self.git('-C', str(self.public), 'push', '-q', 'origin', 'main')
        (self.work / 'sample.txt').write_text('admitted update\n')
        self.git('-C', str(self.work), 'add', '--all')
        self.git('-C', str(self.work), 'commit', '-qm', 'Admitted update')
        self.source = self.git('-C', str(self.work), 'rev-parse', 'HEAD')
        self.git('-C', str(self.work), 'push', '-q', 'origin', 'master')
        for filename in ('scripts/ci/promote-github.sh', 'scripts/ci/public_projection.py',
                         'scripts/ci/promotion_recovery.py', 'scripts/ci/promotion_project.py',
                         'scripts/release/node-distribution.py', 'scripts/ci/package_artifacts.py'):
            target = self.work / filename; target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / filename, target)
        self.bin = self.root / 'bin'; self.bin.mkdir()
        for name, body in [('git', GIT_MOCK), ('curl', CURL_MOCK), ('python3', PYTHON_MOCK)]:
            target = self.bin / name; target.write_text('#!' + sys.executable + '\n' + body); target.chmod(0o755)
        openssl = self.bin / 'openssl'
        openssl.write_text('#!/bin/bash\nif [[ "$1" == dgst ]]; then printf offline-signature; else exec "$REAL_OPENSSL" "$@"; fi\n')
        openssl.chmod(0o755)
        self.prs, self.writes = self.root / 'prs.json', self.root / 'writes.txt'
        self.api_trace = self.root / 'api.json'
        self.fetch_trace, self.remote_trace = self.root / 'fetch.json', self.root / 'remote.json'
        self.fetch_trace.write_text('[]')
        self.remote_trace.write_text('[]')
        self.api_trace.write_text('[]')
        sleep = self.bin / 'sleep'
        sleep.write_text('#!/bin/bash\n[[ "$1" =~ ^[0-9]+$ ]] && [ "$1" -le 120 ]\n')
        sleep.chmod(0o755)
        self.token_trace = self.root / 'token-requests.jsonl'
        self.token_trace.write_text('')
        self.env['TOKEN_TRACE'] = str(self.token_trace)
        self.graphql_trace = self.root / 'graphql-requests.jsonl'
        self.graphql_trace.write_text('')
        self.env['GRAPHQL_TRACE'] = str(self.graphql_trace)
        self.prs.write_text('[]'); self.writes.write_text('')
        protection = f.FakeGitHub()
        protection.objects['branches/main']['commit']['sha'] = self.base
        self.protection = {**protection.objects, 'rulesets?includes_parents=true': [{'id': 1}]}
        self.env.update(PATH=str(self.bin) + ':' + self.env['PATH'], REAL_GIT=REAL_GIT, REAL_OPENSSL=REAL_OPENSSL,
                        REAL_PYTHON=REAL_PYTHON,
                        PUBLIC_BARE=str(self.public_bare), PUBLIC_BASE=self.base, PRS=str(self.prs), WRITES=str(self.writes),
                        FETCH_TRACE=str(self.fetch_trace), REMOTE_TRACE=str(self.remote_trace), API_TRACE=str(self.api_trace),
                        SOURCE_SHA=self.source, SOURCE_BRANCH='master', EXPECTED_SOURCE_SHA=self.source,
                        AONE_TRIGGER_MODE='USED', AGENT_TASK_APPROVED='false', GITHUB_REPOSITORY='wuying-team/wuying-sdk',
                        AONE_PIPELINE_RUN_ID='123', AONE_PIPELINE_URL='https://code.alibaba-inc.com/ytz/wuying-sdk/ci/pipelines/1/runs/123')

    def git(self, *args):
        result = subprocess.run([REAL_GIT, *args], env=self.env, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout.strip()

    def run_promotion(self, execute=False, **extra):
        env = {**self.env, 'PROTECTION_OBJECTS': json.dumps(self.protection), **extra}
        if execute:
            env.update(EXECUTE_PROMOTION='true', GITHUB_APP_ID='1', GITHUB_APP_INSTALLATION_ID='2',
                       GITHUB_APP_PRIVATE_KEY='-----BEGIN PRIVATE KEY-----\noffline\n-----END PRIVATE KEY-----')
        result = subprocess.run(['bash', 'scripts/ci/promote-github.sh'], cwd=self.work, env=env,
                                capture_output=True, text=True, timeout=60)
        self.mapping = json.loads((self.work / '.ci-results/promotion/mapping.json').read_text())
        for marker in ('offline-installation-token', 'offline-installation-error',
                       base64.urlsafe_b64encode(b'offline-signature').decode().rstrip('=')):
            self.assertNotIn(marker, result.stdout + result.stderr + json.dumps(self.mapping))
        return result

    def assert_ordinary_token(self):
        self.assertIs(self.mapping['workflowsChanged'], False)
        self.assertNotIn('installation', json.loads(self.api_trace.read_text()))
        self.assertEqual(json.loads(self.token_trace.read_text()), {
            'repositories': ['wuying-sdk'], 'permissions': {'contents': 'write', 'pull_requests': 'write'}})

    def test_default_used_preflight_has_no_token_or_remote_writes(self):
        result = self.run_promotion()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.mapping['status'], 'preflight-passed')
        self.assertEqual(self.mapping['schemaVersion'], 2)
        self.assertEqual(self.mapping['excludedPathCount'], 1)
        self.assertEqual(self.mapping['excludedFileCount'], 1)
        self.assertTrue(self.mapping['dryRun'])
        self.assertIs(self.mapping['workflowsChanged'], False)
        # dry-run 不签发凭据，也不做任何 GitHub API 调用，避免匿名共享配额 403。
        self.assertEqual(self.writes.read_text(), '')
        self.assertEqual(json.loads(self.api_trace.read_text()), [])
        self.assertEqual(self.git('-C', str(self.public_bare), 'rev-parse', 'main'), self.base)
        self.assertEqual(self.git('-C', str(self.work), 'rev-parse', 'HEAD'), self.source)

    def test_shared_app_uses_full_sha_branch_without_workflows_permission(self):
        actor = 'wuying-team-publisher[bot]'
        preflight = self.run_promotion(PROMOTION_ACTOR=actor)
        self.assertEqual(preflight.returncode, 0, preflight.stderr)
        self.assertEqual(self.mapping['publicBranch'], 'promote/' + self.mapping['publicCommit'])
        self.assertEqual(self.writes.read_text(), '')
        result = self.run_promotion(execute=True, PROMOTION_ACTOR=actor, WORKFLOWS_CHANGED='true', workflows_changed='true')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.mapping['status'], 'pr-confirmed-awaiting-checks')
        self.assertEqual(self.mapping['publicBranch'], 'promote/' + self.mapping['publicCommit'])
        self.assert_ordinary_token()
        candidate = self.mapping['publicCommit']
        self.assertEqual(self.git('-C', str(self.public_bare), 'show', '-s', '--format=%an', candidate), actor)
        pr = json.loads(self.prs.read_text())[0]
        self.assertEqual(pr['user']['login'], actor)
        self.assertEqual(pr['head']['ref'], 'promote/' + candidate)
        self.assertEqual(pr['head']['sha'], candidate)
        fields = ('internalCommit', 'internalTree', 'publicTree', 'publicBase', 'projectionPolicySha256')
        receipt = {key: self.mapping[key] for key in fields}
        receipt.update(promotionActor=actor, promotionRunUrl=self.mapping['pipelineUrl'],
                       sourceEpoch=int(self.git('-C', str(self.work), 'show', '-s', '--format=%ct', self.source)))
        self.assertEqual(p.candidate_commit(self.public_bare, receipt), candidate)

    def commit_workflow_fixture(self):
        self.git('-C', str(self.work), 'add', '--all')
        self.git('-C', str(self.work), 'commit', '-qm', 'Update workflow fixture')
        self.source = self.git('-C', str(self.work), 'rev-parse', 'HEAD')
        self.git('-C', str(self.work), 'push', '-q', 'origin', 'master')
        self.env.update(SOURCE_SHA=self.source, EXPECTED_SOURCE_SHA=self.source)

    def assert_workflow_promotion(self, actor, path):
        installation = {**INSTALLATION, 'app_slug': actor.removesuffix('[bot]')}
        result = self.run_promotion(execute=True, PROMOTION_ACTOR=actor, INSTALLATION_RESPONSE=json.dumps(installation),
                                    WORKFLOWS_CHANGED='false', workflows_changed='false')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.mapping['status'], 'pr-confirmed-awaiting-checks')
        self.assertIs(self.mapping['workflowsChanged'], True)
        self.assertEqual(json.loads(self.api_trace.read_text()).count('installation'), 1)
        self.assertEqual(json.loads(self.token_trace.read_text()), {
            'repositories': [self.env['GITHUB_REPOSITORY'].split('/')[1]],
            'permissions': {'contents': 'write', 'pull_requests': 'write', 'workflows': 'write'}})
        self.assertEqual(self.writes.read_text().splitlines(), ['token', 'branch', 'pr'])
        self.assertEqual(json.loads(self.prs.read_text())[0]['user']['login'], actor)
        self.assertEqual(self.git('-C', str(self.public_bare), 'show', self.mapping['publicBranch'] + ':' + path),
                         (self.work / path).read_text().strip())

    def test_batch_ordinary_merges_but_do_not_carry_a_release_to_a_new_source(self):
        (self.work / 'another.txt').write_text('second change\n')
        self.commit_workflow_fixture()
        result = self.run_promotion()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.mapping['internalCommit'], self.source)
        (self.work / 'releases').mkdir()
        (self.work / 'releases/20261225.1.json').write_text('{}\n')
        self.commit_workflow_fixture()
        result = self.run_promotion()
        self.assertEqual(result.returncode, 0, result.stderr)
        (self.work / 'another.txt').write_text('later ordinary MR\n')
        self.commit_workflow_fixture()
        result = self.run_promotion(execute=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('发布申请与本次晋级来源不匹配', result.stderr)
        self.assertEqual(self.writes.read_text(), '')

    def test_shared_app_workflow_change_preflight_and_promotion(self):
        actor = 'wuying-team-publisher[bot]'
        path = '.github/workflows/fixture.yml'
        (self.work / path).write_text(WORKFLOW)
        self.commit_workflow_fixture()
        result = self.run_promotion(PROMOTION_ACTOR=actor)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.mapping['status'], 'preflight-passed')
        self.assertIs(self.mapping['workflowsChanged'], True)
        self.assertIn('需要 Workflows 写权限', result.stdout)
        self.assertIn('未核实授权', result.stdout)
        self.assertEqual(json.loads(self.api_trace.read_text()), [])
        self.assertEqual(self.writes.read_text(), '')
        self.assert_workflow_promotion(actor, path)
        self.assertEqual(self.mapping['publicBranch'], 'promote/' + self.mapping['publicCommit'])

    def test_other_team_repository_requires_its_own_reviewed_binding(self):
        actor = 'wuying-team-publisher[bot]'
        path = '.github/workflows/base.yml'
        (self.work / path).write_text(WORKFLOW)
        self.commit_workflow_fixture()
        self.env.update(GITHUB_REPOSITORY='wuying-team/fixture-tools', AONE_SOURCE_REPOSITORY='fixture/tools',
                        AONE_PIPELINE_URL='https://code.alibaba-inc.com/fixture/tools/ci/pipelines/1/runs/123')
        result = self.run_promotion(execute=True, PROMOTION_ACTOR=actor)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('公开目标仓库不匹配', result.stderr)
        # Reuse the same entry with the second repo's own adapter, not SDK credentials or run inputs.
        (self.work / 'scripts/ci/promotion_project.py').write_text(
            'INTERNAL_REPOSITORY = "fixture/tools"\nREPOSITORY = "wuying-team/fixture-tools"\nMAINTENANCE_ACTOR = None\n')
        result = self.run_promotion(execute=True, PROMOTION_ACTOR='wuying-sdk-promotion[bot]')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('PROMOTION_ACTOR', result.stderr)
        result = self.run_promotion(execute=True, PROMOTION_ACTOR=actor,
                                    AONE_PIPELINE_URL='https://code.alibaba-inc.com/ytz/wuying-sdk/ci/pipelines/1/runs/123')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('运行来源链接不匹配', result.stderr)
        self.assertEqual(json.loads(self.api_trace.read_text()), [])
        self.assertEqual(self.writes.read_text(), '')
        self.assert_workflow_promotion(actor, path)
        self.assertEqual(self.mapping['pullRequestUrl'], 'https://github.com/wuying-team/fixture-tools/pull/1')

    def test_dedicated_app_can_edit_workflow_with_permission(self):
        path = '.github/workflows/base.yml'
        (self.work / path).write_text(WORKFLOW)
        self.commit_workflow_fixture()
        self.assert_workflow_promotion('wuying-sdk-promotion[bot]', path)

    def test_workflow_change_rejects_unapproved_or_unverified_installation(self):
        (self.work / '.github/workflows/fixture.yml').write_text(WORKFLOW)
        self.commit_workflow_fixture()
        responses = [json.dumps({**INSTALLATION, **patch}) for patch in (
            {'permissions': {}}, {'permissions': {'workflows': 'read'}}, {'id': 3}, {'id': '2'}, {'app_id': 3},
            {'app_slug': 'wuying-sdk-promotion'}, {'suspended_at': '2024-01-01T00:00:00Z'},
            {'account': {'type': 'User', 'login': 'wuying-team'}}, {'account': {'type': 'Organization', 'login': 'other'}},
        )]
        responses.extend([json.dumps({k: v for k, v in INSTALLATION.items() if k != 'suspended_at'}), 'not-json', None])
        for response in responses:
            with self.subTest(response=response):
                self.api_trace.write_text('[]')
                result = self.run_promotion(execute=True, PROMOTION_ACTOR='wuying-team-publisher[bot]',
                                            INSTALLATION_RESPONSE=response or json.dumps(INSTALLATION),
                                            FAIL_INSTALLATION_READ='true' if response is None else 'false')
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('Workflows', result.stderr)
                self.assertIn('组织批准', result.stderr)
                self.assertEqual(self.mapping['status'], 'failed-workflow-check')
                self.assertIs(self.mapping['workflowsChanged'], True)
                self.assertEqual(json.loads(self.api_trace.read_text()), ['installation'])
                self.assertEqual(self.writes.read_text(), '')

    def test_workflow_moves_and_deletion_use_projected_paths(self):
        def preflight(changed):
            self.commit_workflow_fixture()
            result = self.run_promotion(PROMOTION_ACTOR='wuying-team-publisher[bot]')
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIs(self.mapping['workflowsChanged'], changed)

        workflow = self.work / '.github/workflows/base.yml'
        moved = workflow.rename(self.work / 'moved.yml')
        preflight(True)
        moved.rename(workflow)
        policy = self.work / 'config/github-public-excludes.txt'
        policy.write_text('private/\n.github/workflows/\n')
        preflight(True)
        (self.work / 'template.yml').rename(workflow.with_name('import.yml'))
        policy.write_text('private/\n.github/workflows/import.yml\n')
        preflight(False)
        policy.write_text('private/\n')
        preflight(True)
        self.assertEqual(json.loads(self.api_trace.read_text()), [])
        self.assertEqual(self.writes.read_text(), '')

    def test_workflow_diff_error_blocks_before_api(self):
        result = self.run_promotion(execute=True, FAIL_WORKFLOW_DIFF='true')
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.mapping['status'], 'failed-workflow-check')
        self.assertEqual(json.loads(self.api_trace.read_text()), [])
        self.assertEqual(self.writes.read_text(), '')

    def test_shared_app_auto_merge_binds_head_and_reports_safe_errors(self):
        result = self.run_promotion(execute=True, PROMOTION_ACTOR='wuying-team-publisher[bot]', AUTO_MERGE_ERROR='true',
                                    ENABLE_AUTO_MERGE='true')
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.mapping['status'], 'failed-auto-merge-requested')
        requests = [json.loads(line) for line in self.graphql_trace.read_text().splitlines()]
        self.assertEqual(len(requests), 3)
        for request in requests:
            self.assertIn('expectedHeadOid:$head', request['query'])
            self.assertEqual(request['variables']['head'], self.mapping['publicCommit'])
        self.assertEqual(result.stderr.count('auto-merge HTTP 状态：200'), 3)
        self.assertEqual(result.stderr.count('auto-merge 错误类型：FORBIDDEN'), 3)
        self.assertNotIn('offline-installation-token', result.stderr)
        self.assertEqual(self.git('-C', str(self.public_bare), 'rev-parse', 'main'), self.base)

    def test_policy_change_is_not_mistaken_for_external_public_changes(self):
        # 策略收紧排除既有公开文件时，上一投影必须按当时策略重建，否则误报公开侧外部变更。
        (self.work / 'config/github-public-excludes.txt').write_text('private/\nsample.txt\n')
        self.git('-C', str(self.work), 'add', '--all')
        self.git('-C', str(self.work), 'commit', '-qm', 'Tighten public projection policy')
        tightened = self.git('-C', str(self.work), 'rev-parse', 'HEAD')
        self.git('-C', str(self.work), 'push', '-q', 'origin', 'master')
        result = self.run_promotion(SOURCE_SHA=tightened, EXPECTED_SOURCE_SHA=tightened)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.mapping['status'], 'preflight-passed')
        self.assertNotEqual(self.mapping['publicTree'],
                            self.git('-C', str(self.public_bare), 'rev-parse', 'main^{tree}'))

    def test_transient_fetch_failures_retry_only_reads_and_keep_exact_tree(self):
        result = self.run_promotion(INTERNAL_FETCH_FAILURES='1', PUBLIC_FETCH_FAILURES='1')
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = json.loads(self.fetch_trace.read_text())
        self.assertEqual([call['target'] for call in calls], ['internal', 'internal', 'public', 'public'])
        self.assertEqual(self.mapping['status'], 'preflight-passed')
        self.assertEqual(self.mapping['internalTree'], self.git('-C', str(self.work), 'rev-parse', self.source + '^{tree}'))
        self.assertNotEqual(self.mapping['publicTree'], self.mapping['internalTree'])
        self.assertEqual(len(self.mapping['projectionPolicySha256']), 64)
        self.assertEqual(self.writes.read_text(), '')

    def test_permanent_fetch_failures_stop_after_three_attempts_and_save_stage(self):
        for target in ('internal', 'public'):
            with self.subTest(target=target):
                self.fetch_trace.write_text('[]')
                result = self.run_promotion(**{target.upper() + '_FETCH_FAILURES': '3'})
                self.assertNotEqual(result.returncode, 0)
                calls = json.loads(self.fetch_trace.read_text())
                self.assertEqual(sum(call['target'] == target for call in calls), 3)
                self.assertEqual(self.mapping['status'], 'failed-' + target + '-fetch')
                self.assertEqual(self.writes.read_text(), '')
                self.assertFalse(self.mapping['pullRequestUrl'])
                self.assertEqual(self.git('-C', str(self.public_bare), 'rev-parse', 'main'), self.base)

    def test_public_fetch_keeps_main_history_without_other_branches_or_tags(self):
        self.git('-C', str(self.public_bare), 'update-ref', 'refs/heads/docs-site', self.base)
        self.git('-C', str(self.public_bare), 'update-ref', 'refs/tags/fixture', self.base)
        result = self.run_promotion()
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = [call for call in json.loads(self.fetch_trace.read_text()) if call['target'] == 'public']
        self.assertEqual(len(calls), 1)
        args = calls[0]['args']
        self.assertIn('--no-tags', args)
        self.assertEqual(args[-2:], ['origin', 'refs/heads/main:refs/remotes/origin/main'])
        self.assertFalse(any(arg.startswith('--depth') or arg.startswith('--filter') for arg in args))
        self.assertIn('http.lowSpeedLimit=1', args)
        self.assertIn('http.lowSpeedTime=60', args)

    def test_authorization_source_and_untrusted_events_are_rejected(self):
        for extra in [{'AGENT_TASK_APPROVED': 'true'}, {'AGENT_TASK_APPROVED': 'TRUE'},
                      {'EXPECTED_SOURCE_SHA': ''}, {'EXPECTED_SOURCE_SHA': '0' * 40},
                      {'AONE_TRIGGER_MODE': 'PUSH'}, {'AONE_TRIGGER_MODE': 'PIPELINE_RUN'}, {'SOURCE_SHA': self.old},
                      {'PROMOTION_ACTOR': 'not-a-bot'}]:
            with self.subTest(extra=extra):
                self.assertNotEqual(self.run_promotion(**extra).returncode, 0)
                self.assertTrue(self.mapping['status'].startswith('failed-'))
                self.assertEqual(self.writes.read_text(), '')

        result = self.run_promotion()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.mapping['status'], 'preflight-passed')

    def test_invalid_actor_or_github_source_stops_before_writes(self):
        github_source = {'PROMOTION_BACKEND': 'github', 'AONE_SOURCE_REPOSITORY': 'ytz/wuying-sdk'}
        github_actor = {'PROMOTION_BACKEND': 'github', 'PROMOTION_ACTOR': 'wuying-team-publisher[bot]'}
        for extra, field in [
            ({'PROMOTION_ACTOR': 'unlisted[bot]'}, 'PROMOTION_ACTOR'),
            ({**github_source, 'PROMOTION_ACTOR': 'unlisted[bot]'}, 'PROMOTION_ACTOR'),
            (github_source, 'PROMOTION_ACTOR'),
            (github_actor, 'AONE_SOURCE_REPOSITORY'),
            ({**github_actor, 'AONE_SOURCE_REPOSITORY': 'other/wuying-sdk'}, 'AONE_SOURCE_REPOSITORY'),
        ]:
            with self.subTest(extra=extra):
                result = self.run_promotion(execute=True, **extra)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(field, result.stderr)
                self.assertEqual(self.mapping['status'], 'failed-validating')
                self.assertEqual(self.writes.read_text(), '')

    def test_only_current_master_tip_is_accepted(self):
        result = self.run_promotion()
        self.assertEqual(result.returncode, 0, result.stderr)
        (self.work / 'later.txt').write_text('later\n')
        self.git('-C', str(self.work), 'add', 'later.txt')
        self.git('-C', str(self.work), 'commit', '-qm', 'Later master')
        self.git('-C', str(self.work), 'push', '-q', 'origin', 'master')
        self.git('-C', str(self.work), 'switch', '-q', '--detach', self.source)
        self.assertNotEqual(self.run_promotion().returncode, 0)
        self.assertEqual(self.mapping['internalCommit'], self.source)

    def test_execute_only_creates_pr_and_exact_rerun_reuses_objects(self):
        result = self.run_promotion(execute=True, TIMEOUT_PUSH='true', TIMEOUT_PR='true')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_ordinary_token()
        self.assertEqual(self.mapping['status'], 'pr-confirmed-awaiting-checks')
        self.assertEqual(self.git('-C', str(self.public_bare), 'rev-parse', self.mapping['publicCommit'] + '^{tree}'),
                         self.mapping['publicTree'])
        message = self.git('-C', str(self.public_bare), 'log', '-1', '--format=%B', self.mapping['publicCommit'])
        self.assertIn('Internal-Tree: ' + self.mapping['internalTree'], message)
        self.assertIn('Public-Tree: ' + self.mapping['publicTree'], message)
        self.assertIn('Projection-Policy: sha256:' + self.mapping['projectionPolicySha256'], message)
        self.assertEqual(self.writes.read_text().splitlines(), ['token', 'branch', 'pr'])
        self.assertEqual(self.run_promotion(execute=True).returncode, 0)
        prs = json.loads(self.prs.read_text())
        prs[0]['user']['login'] = 'wuying-team-publisher[bot]'
        self.prs.write_text(json.dumps(prs))
        result = self.run_promotion(execute=True, ENABLE_AUTO_MERGE='true')
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.mapping['status'], 'failed-branch-confirmed')
        self.assertEqual(self.writes.read_text().splitlines().count('branch'), 1)
        self.assertEqual(self.writes.read_text().splitlines().count('pr'), 1)
        self.assertNotIn('auto-merge', self.writes.read_text())

    def test_transient_remote_reads_retry_without_replaying_writes(self):
        result = self.run_promotion(execute=True, MAIN_REMOTE_FAILURES='2', BRANCH_REMOTE_FAILURES='2')
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = json.loads(self.remote_trace.read_text())
        self.assertEqual([call['target'] for call in calls],
                         ['main', 'main', 'main', 'branch', 'branch', 'branch', 'branch', 'main'])
        self.assertTrue(all('http.lowSpeedLimit=1' in call['args'] for call in calls))
        self.assertTrue(all('http.lowSpeedTime=60' in call['args'] for call in calls))
        self.assertEqual(self.writes.read_text().splitlines(), ['token', 'branch', 'pr'])
        self.assertEqual(self.mapping['status'], 'pr-confirmed-awaiting-checks')

    def test_transient_api_reads_retry_with_app_identity(self):
        result = self.run_promotion(execute=True, PULL_READ_FAILURES='2')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertGreaterEqual(json.loads(self.api_trace.read_text()).count('pulls'), 3)
        self.assertEqual(self.writes.read_text().splitlines()[0], 'token')

    def test_permanent_api_read_failure_stops_after_bounded_retries(self):
        result = self.run_promotion(execute=True, PULL_READ_FAILURES='99')
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.writes.read_text().splitlines(), ['token'])
        # 4 次有界尝试，每次失败后各有一次只读诊断回读。
        self.assertEqual(json.loads(self.api_trace.read_text()).count('pulls'), 8)
        self.assertFalse(self.mapping['pullRequestUrl'])

    def test_permanent_remote_read_failure_stops_after_three_without_mutation(self):
        for target in ('main', 'branch'):
            with self.subTest(target=target):
                self.remote_trace.write_text('[]')
                self.writes.write_text('')
                result = self.run_promotion(execute=True, **{target.upper() + '_REMOTE_FAILURES': '3'})
                self.assertNotEqual(result.returncode, 0)
                calls = json.loads(self.remote_trace.read_text())
                self.assertEqual(sum(call['target'] == target for call in calls), 3)
                self.assertEqual(self.writes.read_text().splitlines(), ['token'])
                self.assertFalse(self.mapping['pullRequestUrl'])
                self.assertEqual(self.git('-C', str(self.public_bare), 'rev-parse', 'main'), self.base)

    def test_partial_success_saves_mapping_and_never_retries(self):
        for mode, stage in [('NO_APPLY_PUSH', 'branch-requested'), ('NO_APPLY_PR', 'pr-requested')]:
            with self.subTest(mode=mode):
                result = self.run_promotion(execute=True, **{mode: 'true'})
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(self.mapping['status'], 'failed-' + stage)
        self.assertTrue(self.mapping['publicCommit'])
        self.assertNotEqual(self.git('-C', str(self.public_bare), 'rev-parse', self.mapping['publicBranch']), '')
        self.assertEqual(self.writes.read_text().splitlines().count('pr'), 1)

    def test_races_conflicts_other_runs_and_initial_import_are_blocked(self):
        self.assertNotEqual(self.run_promotion(execute=True, RACE_MAIN='true').returncode, 0)
        self.assertNotIn('branch', self.writes.read_text())
        self.prs.write_text(json.dumps([{'head': {'ref': 'promote/other-456', 'repo': {'full_name': 'wuying-team/wuying-sdk'}}}]))
        # 唯一开放晋级 PR 检查属于写入前并发控制，execute 时仍必须失败。
        self.assertNotEqual(self.run_promotion(execute=True).returncode, 0)
        self.prs.write_text('[]')
        self.git('-C', str(self.public_bare), 'update-ref', 'refs/heads/promote/' + self.source[:12] + '-123', self.base)
        self.assertNotEqual(self.run_promotion(execute=True).returncode, 0)
        self.assertNotEqual(self.run_promotion(ALLOW_INITIAL_IMPORT='true').returncode, 0)

    def test_auto_merge_delegates_protection_to_github_and_recovers_timeout(self):
        self.protection['branches/main']['protected'] = False
        result = self.run_promotion(execute=True, ENABLE_AUTO_MERGE='true')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(self.mapping['pullRequestUrl'])
        self.assertEqual(self.mapping['status'], 'auto-merge-confirmed-awaiting-checks')
        self.protection['branches/main']['protected'] = True
        result = self.run_promotion(execute=True, ENABLE_AUTO_MERGE='true', TIMEOUT_AUTO='true')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.mapping['status'], 'auto-merge-confirmed-awaiting-checks')
        self.assertEqual(self.run_promotion(execute=True, ENABLE_AUTO_MERGE='true').returncode, 0)
        self.assertEqual(self.writes.read_text().splitlines().count('auto-merge'), 1)

    def test_auto_merge_retries_only_after_authoritative_negative_readback(self):
        result = self.run_promotion(execute=True, ENABLE_AUTO_MERGE='true', NO_APPLY_AUTO_ATTEMPTS='1')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.mapping['status'], 'auto-merge-confirmed-awaiting-checks')
        self.assertEqual(self.writes.read_text().splitlines().count('auto-merge'), 2)

    def test_auto_merge_pr_race_stops_without_replaying_write(self):
        result = self.run_promotion(execute=True, ENABLE_AUTO_MERGE='true', RACE_AUTO_PR='true')
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.mapping['status'], 'failed-auto-merge-requested')
        self.assertEqual(self.writes.read_text().splitlines().count('auto-merge'), 1)

    def test_immediate_merge_readback_requires_exact_pr_and_two_parent_tree(self):
        result = self.run_promotion(execute=True, ENABLE_AUTO_MERGE='true', MERGE_NOW='true',
                                    TIMEOUT_AUTO='true', COMMIT_READ_FAILURES='2')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.mapping['status'], 'merged-confirmed')
        parents = self.git('-C', str(self.public_bare), 'rev-list', '-1', '--parents', 'main').split()[1:]
        self.assertEqual(parents, [self.base, self.mapping['publicCommit']])
        self.assertEqual(self.writes.read_text().splitlines().count('auto-merge'), 1)

    def test_immediate_merge_rejects_changed_pr_body(self):
        result = self.run_promotion(execute=True, ENABLE_AUTO_MERGE='true', MERGE_NOW='true', TAMPER_MERGED_PR='true')
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.mapping['status'], 'failed-auto-merge-requested')

    def test_auto_merge_relies_on_native_rules_and_fails_if_request_is_not_applied(self):
        result = self.run_promotion(execute=True, ENABLE_AUTO_MERGE='true', DENY_PROTECTION='true')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(self.mapping['pullRequestUrl'])
        prs = json.loads(self.prs.read_text())
        for pr in prs:
            pr['auto_merge'] = None
        self.prs.write_text(json.dumps(prs))
        result = self.run_promotion(execute=True, ENABLE_AUTO_MERGE='true', NO_APPLY_AUTO='true')
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue(self.mapping['pullRequestUrl'])
        self.assertEqual(self.writes.read_text().splitlines().count('auto-merge'), 4)


if __name__ == '__main__':
    unittest.main()
