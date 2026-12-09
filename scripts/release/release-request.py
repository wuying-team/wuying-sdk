#!/usr/bin/env python3
"""隔离的内网发布/归档申请写入端；默认预演，不写 master、不自动合并。"""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
REPO = 'ytz/wuying-sdk'
WRITER_ENV = None


def require(condition, message):
    if not condition:
        raise ValueError(message)


def task_authorization(trigger, approved, expected, source):
    require(trigger in ('MANUAL', 'AGENT') and approved in ('true', 'false'), '任务触发或授权声明非法')
    if trigger == 'AGENT':
        require(approved == 'true' and isinstance(expected, str)
                and re.fullmatch(r'(?!0{40}$)[0-9a-f]{40}', expected)
                and expected == source, 'Agent 缺少任务授权或固定提交不匹配')
    return {'triggerMode': trigger, 'agentTaskApproved': approved == 'true', 'expectedSourceSha': expected}


def preparation_authorization(run, source, filename):
    trigger = run.get('triggerMode')
    params = run.get('params', {})
    require(isinstance(params, dict), '准备运行参数格式无法证明')
    approved = params.get('agent_task_approved', False)
    require(type(approved) in (bool, str), '准备运行授权声明非法')
    auth = task_authorization(trigger, str(approved).lower() if type(approved) is bool else approved,
                              params.get('expected_source_sha', ''), source)
    if trigger == 'AGENT':
        require(all(type(params.get(key)) in (bool, str) and params[key] in (True, 'true')
                    for key in ('execute', 'approved')),
                'Agent 预演不得冒充已执行的准备申请')
        audit = Path(filename).parent / 'task-authorization.json'
        require(audit.is_file() and not audit.is_symlink() and json.loads(audit.read_text()) == auth,
                '准备授权审计与真实运行不一致')
    return auth


def command(argv, env=None, data=None):
    result = subprocess.run([str(item) for item in argv], cwd=ROOT, input=data, env=env, capture_output=True, timeout=600)
    require(result.returncode == 0, '申请操作失败；先回读对象，不自动重试，不输出认证响应。')
    return result.stdout


def git(*args, **options):
    return command(['git', *args], **options).decode().strip()


def a1(*args):
    return command(['a1', *args, '--repo', REPO, '--no-update-check'], env=WRITER_ENV)


def branch_head(branch):
    value = git('ls-remote', '--heads', 'origin', 'refs/heads/' + branch, env=WRITER_ENV)
    rows = value.splitlines()
    require(len(rows) <= 1, '远端分支查询不唯一')
    return rows[0].split()[0] if rows else None


def verify_report(report, filename):
    require(report.get('schemaVersion') == 1 and report.get('operation') in ('prepare', 'archive')
            and re.fullmatch(r'\d{8}\.[1-9]\d*', report.get('batchId', ''))
            and re.fullmatch(r'(?!0{40}$)[0-9a-f]{40}', report.get('sourceCommit', '')), '报告身份非法')
    require(git('rev-parse', 'HEAD') == report['sourceCommit'] and not git('status', '--porcelain', '--untracked-files=no'), '写入端必须检出干净的固定来源')
    # 生成器不持有仓库写身份；仅继承工具路径，读取本地固定 Git 对象。
    env = {key: os.environ[key] for key in ('PATH', 'TMPDIR', 'SYSTEMROOT') if key in os.environ}
    env.update(HOME=str(ROOT / '_output/release-generator-home'), GIT_CONFIG_NOSYSTEM='1')
    # 归档需要只读 GitHub/CIT 回读身份，由独立验收任务验证；不允许注入仓库写 token。
    if report['operation'] == 'archive' or report.get('plan', {}).get('preparation', {}).get('completed'):
        require(os.environ.get('RELEASE_ARCHIVE_READONLY_AUTH_CONFIRMED') == 'true', '归档证据读取身份尚未隔离确认')
        readonly_home = os.environ.get('RELEASE_ARCHIVE_READONLY_HOME', '')
        require(readonly_home and Path(readonly_home).is_absolute()
                and Path(readonly_home).resolve() != Path.home().resolve(), '缺少独立的验收只读身份目录')
        env.update(HOME=str(Path(readonly_home).resolve()),
                   RELEASE_ARCHIVE_READONLY_HOME=str(Path(readonly_home).resolve()),
                   RELEASE_ARCHIVE_READONLY_AUTH_CONFIRMED='true')
        if os.environ.get('RELEASE_ARCHIVE_GH_READ_TOKEN'):
            env['GH_TOKEN'] = os.environ['RELEASE_ARCHIVE_GH_READ_TOKEN']
    command(['node', 'scripts/release/release-plan.mjs', 'verify-report', '--report', filename], env=env)
    paths = set()
    for item in report['files']:
        path = item['path']
        require(path == str(PurePosixPath(path)) and not path.startswith('/') and '..' not in PurePosixPath(path).parts
                and '\\' not in path and path not in paths, '报告文件路径重复或越界')
        paths.add(path)
        content = base64.b64decode(item['contentBase64'], validate=True) if item['contentBase64'] is not None else None
        require((hashlib.sha256(content).hexdigest() if content is not None else None) == item['afterSha256'], '报告目标摘要不同')
        original = ROOT / path
        require(original.resolve() == original, '报告源文件为链接')
        require((hashlib.sha256(original.read_bytes()).hexdigest() if original.is_file() else None) == item['beforeSha256'], '报告源文件摘要不同')


def expected_tree(report, temporary, isolated_env=None):
    env = dict(os.environ if isolated_env is None else isolated_env, GIT_INDEX_FILE=str(temporary / 'index'))
    git('read-tree', report['sourceCommit'], env=env)
    for item in report['files']:
        if item['contentBase64'] is None:
            git('update-index', '--force-remove', '--', item['path'], env=env)
        else:
            data = base64.b64decode(item['contentBase64'])
            object_id = git('hash-object', '-w', '--stdin', data=data, env=env)
            git('update-index', '--add', '--cacheinfo', '100644,' + object_id + ',' + item['path'], env=env)
    return git('write-tree', env=env)


def request_branch(report):
    prefix = 'release/' if report['operation'] == 'prepare' else 'release/archive/'
    return prefix + report['batchId']


def request_identity(request, branch, states, listed=False):
    require(isinstance(request, dict) and type(request.get('id')) is int and request['id'] > 0
            and request.get('sourceBranch') == branch and request.get('targetBranch') == 'master'
            and request.get('state') in states, '合并申请 ID、分支或状态不匹配')
    require((not listed and 'projectPath' not in request) or request.get('projectPath') == REPO,
            '合并申请仓库不匹配')


def request_view(request_id, branch):
    value = json.loads(a1('repo', 'mr', 'view', str(request_id), '-f', 'json'))
    require(isinstance(value, dict) and isinstance(value.get('mergeRequest'), dict), '合并申请详情响应格式尚未核实')
    request = value['mergeRequest']
    require(request.get('state') != 'merged', '批次申请已合并，应恢复原计划')
    request_identity(request, branch, ('opened', 'reopened', 'accepted'))
    require(request['id'] == request_id, '合并申请详情 ID 与查询对象不同')
    return request


def matching_requests(branch):
    found = {}
    for state in ('opened', 'accepted', 'merged'):
        for page in range(1, 101):
            value = json.loads(a1('repo', 'mr', 'list', '--source', branch, '--target', 'master', '--state', state, '--page', str(page), '-f', 'json'))
            rows = value if isinstance(value, list) else value.get('items') if isinstance(value, dict) else None
            require(isinstance(rows, list), '合并申请响应格式尚未核实，停止创建')
            for request in rows:
                request_identity(request, branch, ('opened', 'reopened') if state == 'opened' else (state,), listed=True)
                require(state != 'merged', '批次申请已合并，应恢复原计划')
                found[request['id']] = request
            if not rows:
                break
        else:
            raise ValueError('合并申请分页超限')
    # 列表只用于发现；按唯一 ID 回读详情，拒绝查询期间已合并或来源改变的申请。
    return [request_view(request_id, branch) for request_id in found]


def request_description(report):
    return '固定来源：' + report['sourceCommit'] + '\n报告摘要：' + hashlib.sha256(json.dumps(report, sort_keys=True).encode()).hexdigest() \
        + '\n仅审核版本、说明或已核验片段归档；人工合入，不自动合并。'


def verify_request(request, report):
    request_identity(request, request_branch(report), ('opened', 'reopened', 'accepted'))
    require(request.get('title') == '发布准备 ' + report['batchId']
            and request.get('description') == request_description(report), '既有申请来源或报告内容不匹配')


def execute(report, filename, approved=False):
    verify_report(report, filename)
    require(approved and os.environ.get('RELEASE_REPO_WRITE_ENABLED') == 'true'
            and os.environ.get('RELEASE_REPO_WRITER_CONFIRMED') == 'true', '缺少批准的仓库写入身份或平台开关')
    # 先无写身份验证，再选择受控 Runner 预配置的团队身份；不登录、不复制个人配置。
    writer_home = os.environ.get('RELEASE_REPO_WRITER_HOME', '')
    require(writer_home and Path(writer_home).is_absolute()
            and Path(writer_home).resolve() != Path.home().resolve()
            and (not os.environ.get('RELEASE_ARCHIVE_READONLY_HOME')
                 or Path(writer_home).resolve() != Path(os.environ['RELEASE_ARCHIVE_READONLY_HOME']).resolve()), '缺少隔离的团队写身份目录')
    global WRITER_ENV
    WRITER_ENV = {key: os.environ[key] for key in ('PATH', 'TMPDIR', 'SYSTEMROOT') if key in os.environ}
    WRITER_ENV.update(HOME=writer_home, GIT_CONFIG_NOSYSTEM='1')
    command(['a1', 'auth', 'whoami', '-f', 'json', '--no-update-check'], env=WRITER_ENV)
    source = report['sourceCommit']
    require(a1('repo', 'commit', 'view', 'master', '-q').decode().strip() == source, 'master 已前进，停止重新准备')
    branch = request_branch(report)
    requests = matching_requests(branch)
    require(len(requests) <= 1, '同批次存在多个申请')
    if requests:
        verify_request(requests[0], report)
    with tempfile.TemporaryDirectory(prefix='wuying-request-') as temporary:
        temporary = Path(temporary)
        tree = expected_tree(report, temporary)
        head = branch_head(branch)
        if head is None:
            try:
                a1('repo', 'branch', 'create', branch, '--from', source, '-f', 'json')
            except Exception:
                require(branch_head(branch) == source, '分支创建未确认或已冲突；不自动重建')
            head = branch_head(branch)
        require(head is not None, '远端分支未创建')
        command(['git', 'fetch', '--no-tags', 'origin', 'refs/heads/' + branch], env=WRITER_ENV)
        if git('rev-parse', 'FETCH_HEAD^{tree}') != tree:
            require(head == source and a1('repo', 'commit', 'view', 'master', '-q').decode().strip() == source, '已有批次分支内容冲突或 master 已前进')
            argv = ['repo', 'file', 'commit', '--branch', branch, '--message', '准备 ' + report['batchId'] + '\n\nRelease-Source: ' + source]
            for index, item in enumerate(report['files']):
                if item['contentBase64'] is None:
                    argv += ['--delete', item['path']]
                else:
                    file = temporary / str(index)
                    file.write_bytes(base64.b64decode(item['contentBase64']))
                    argv += ['--create' if item['beforeSha256'] is None else '--edit', item['path'] + '=' + str(file)]
            try:
                a1(*argv, '-f', 'json')
            except Exception:
                # 超时先读取精确分支，下面只确认一次，不重放提交。
                pass
            command(['git', 'fetch', '--no-tags', 'origin', 'refs/heads/' + branch], env=WRITER_ENV)
            require(git('rev-parse', 'FETCH_HEAD^{tree}') == tree, '批次提交未确认或内容冲突；不创建申请')
        parents = git('show', '-s', '--format=%P', 'FETCH_HEAD')
        require(parents == source, '批次分支必须只有一条基于固定来源的生成提交')
        require(a1('repo', 'commit', 'view', 'master', '-q').decode().strip() == source, 'master 已前进，停止创建申请')
        requests = matching_requests(branch)
        require(len(requests) <= 1, '同批次存在多个申请')
        if not requests:
            try:
                a1('repo', 'mr', 'create', '--source', branch, '--target', 'master', '--title', '发布准备 ' + report['batchId'],
                   '--description', request_description(report), '-f', 'json')
            except Exception:
                pass
            requests = matching_requests(branch)
        require(len(requests) == 1, '合并申请未确认；先回读再处理，不重复创建')
        verify_request(requests[0], report)
        require(branch_head(branch) == git('rev-parse', 'FETCH_HEAD')
                and a1('repo', 'commit', 'view', 'master', '-q').decode().strip() == source, '申请回读时来源已改变')
        return {'status': 'request-confirmed', 'sourceCommit': source, 'branch': branch, 'tree': tree, 'request': requests[0]}


def check_request(report, filename, request_id, expected_head, preparation_run_id):
    # 只在固定 master 的可信程序中运行；候选提交仅 fetch/tree 比较，不 checkout 或执行。
    require(type(request_id) is int and request_id > 0
            and type(preparation_run_id) is int and preparation_run_id > 0
            and isinstance(expected_head, str) and re.fullmatch(r'(?!0{40}$)[0-9a-f]{40}', expected_head), '申请编号、准备运行或候选提交非法')
    verify_report(report, filename)
    require(os.environ.get('RELEASE_ARCHIVE_READONLY_AUTH_CONFIRMED') == 'true', '申请复核缺少隔离只读身份')
    readonly_home = os.environ.get('RELEASE_ARCHIVE_READONLY_HOME', '')
    require(readonly_home and Path(readonly_home).is_absolute()
            and Path(readonly_home).resolve() != Path.home().resolve()
            and (not os.environ.get('RELEASE_REPO_WRITER_HOME')
                 or Path(readonly_home).resolve() != Path(os.environ['RELEASE_REPO_WRITER_HOME']).resolve()), '申请复核只读身份未隔离')
    reader = {key: os.environ[key] for key in ('PATH', 'TMPDIR', 'SYSTEMROOT') if key in os.environ}
    reader.update(HOME=str(Path(readonly_home).resolve()), GIT_CONFIG_NOSYSTEM='1')
    global WRITER_ENV
    previous_env = WRITER_ENV
    WRITER_ENV = reader
    try:
        source, branch = report['sourceCommit'], request_branch(report)
        run = json.loads(a1('ci', 'run', 'get', str(preparation_run_id), '-f', 'json'))
        require(isinstance(run, dict) and type(run.get('id')) is int and run['id'] == preparation_run_id
                and type(run.get('projectId')) is int and run['projectId'] == 309686
                and type(run.get('pipelineId')) is int and run['pipelineId'] > 0
                and run.get('status') == 'SUCCESS' and run.get('revision') == source
                and run.get('ref') == 'refs/heads/master'
                and run.get('pipelineName') == 'wuying-sdk 发布准备', '报告准备运行不是本仓固定 master 的成功受控入口')
        preparation_auth = preparation_authorization(run, source, filename)
        pipeline = json.loads(a1('ci', 'pipeline', 'get', str(run['pipelineId']), '-f', 'json'))
        require(isinstance(pipeline, dict) and pipeline.get('id') == run['pipelineId']
                and pipeline.get('repo') == REPO and pipeline.get('path') == '.aoneci/release-prepare.yml', '报告准备流水线入口不匹配')
        require(a1('repo', 'commit', 'view', 'master', '-q').decode().strip() == source, 'master 已前进，申请复核失效')
        requests = matching_requests(branch)
        require(len(requests) == 1 and requests[0]['id'] == request_id, '复核申请不唯一或编号不同')
        verify_request(requests[0], report)
        require(branch_head(branch) == expected_head, '申请源分支已前进，必须重新复核')
        command(['git', 'fetch', '--no-tags', 'origin', 'refs/heads/' + branch], env=reader)
        require(git('rev-parse', 'FETCH_HEAD', env=reader) == expected_head
                and git('show', '-s', '--format=%P', 'FETCH_HEAD', env=reader) == source, '候选提交或单父来源不匹配')
        with tempfile.TemporaryDirectory(prefix='wuying-request-check-') as temporary:
            tree = expected_tree(report, Path(temporary), isolated_env=reader)
        require(git('rev-parse', 'FETCH_HEAD^{tree}', env=reader) == tree, '候选树不等于重新生成的允许文件，拒绝业务夹带')
        current = request_view(request_id, branch)
        verify_request(current, report)
        require(branch_head(branch) == expected_head
                and a1('repo', 'commit', 'view', 'master', '-q').decode().strip() == source, '复核期间申请或 master 已改变')
        return {'schemaVersion': 1, 'status': 'request-evidence-verified', 'repository': REPO,
                'requestId': request_id, 'sourceCommit': source, 'headCommit': expected_head,
                'batchId': report['batchId'], 'operation': report['operation'], 'tree': tree,
                'preparationRunId': preparation_run_id, 'preparationPipelineId': run['pipelineId'],
                'preparationAuthorization': preparation_auth,
                'reportSha256': hashlib.sha256(json.dumps(report, sort_keys=True).encode()).hexdigest(),
                'request': current}
    finally:
        WRITER_ENV = previous_env


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--report', default='_output/release-preparation/report.json')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--execute', action='store_true')
    mode.add_argument('--check-request', action='store_true')
    parser.add_argument('--approved', action='store_true')
    parser.add_argument('--request-id', type=int)
    parser.add_argument('--expected-head')
    parser.add_argument('--preparation-run-id', type=int)
    args = parser.parse_args()
    require(not args.approved or args.execute, '批准参数只适用于受控写入')
    require(args.check_request or (args.request_id is None and args.expected_head is None and args.preparation_run_id is None), '申请复核参数不能用于写入或预演')
    filename = ROOT / args.report
    require(filename.resolve().is_relative_to(ROOT / '_output') or filename.resolve().is_relative_to(ROOT / '.ci-results'), '报告路径越界')
    require(filename.resolve() == filename, '报告路径不允许链接或未规范化路径')
    report = json.loads(filename.read_text())
    auth = task_authorization(os.environ.get('TRIGGER_MODE', ''), os.environ.get('AGENT_TASK_APPROVED', 'false'),
                              os.environ.get('EXPECTED_SOURCE_SHA', ''), report['sourceCommit'])
    if args.check_request:
        result = check_request(report, args.report, args.request_id, args.expected_head, args.preparation_run_id)
    elif args.execute:
        result = execute(report, args.report, args.approved)
    else:
        verify_report(report, args.report)
        result = {'status': 'dry-run-passed', 'sourceCommit': report['sourceCommit'], 'batchId': report['batchId']}
    result.update(auth)
    destination = ROOT / '.ci-results/release-request/result.json'
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
    print('申请流程回读完成；没有写入 master 或自动合并。')


if __name__ == '__main__':
    try: main()
    except Exception as error:
        raise SystemExit(str(error) if isinstance(error, ValueError) else '申请流程失败；未输出第三方响应。')
