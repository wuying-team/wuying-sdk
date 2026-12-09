#!/usr/bin/env python3
"""固定 Q 的多语言批次发布与权威验收回读；不构建、不改版本。"""
import argparse
import base64
import copy
from datetime import datetime, timezone
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('node_distribution', Path(__file__).with_name('node-distribution.py'))
d = importlib.util.module_from_spec(spec)
spec.loader.exec_module(d)
require = d.require
CONFIG = d.read_json(ROOT / 'scripts/release/release-units.json')
SLOTS = {'js-sdk': [('node', '-', 'node-sdk-package')], 'cli': [('cli', '-', 'cli-package')],
         'java-sdk': [('java', '8', 'java-sdk-runtime-8'), ('java', '11', 'java-sdk-runtime-11')],
         'go-mobile': [('go', '-', 'go-sdk-source'), ('android', '-', 'android-sdk-source'), ('ios', '-', 'ios-sdk-source')]}


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + '\n').encode()


def optional(api, path):
    # 只把 HTTP 404 解释为不存在，网络/权限错误一律停止。
    result = subprocess.run(['gh', 'api', '--include', 'repos/' + d.REPOSITORY + '/' + path], capture_output=True, timeout=60)
    raw = result.stdout
    statuses = re.findall(rb'HTTP/[^\s]+\s+(\d{3})', raw)
    if result.returncode and statuses and statuses[-1] == b'404':
        return None
    require(result.returncode == 0, 'GitHub 回读失败，不能视为对象不存在')
    return api.get(path)


def load_plan(batch):
    require(re.fullmatch(r'\d{8}\.[1-9]\d*', batch or ''), '批次非法')
    path = ROOT / 'releases' / (batch + '.json')
    plan = d.read_json(path)
    validate_schema(plan, batch)
    # 使用共同的历史/片段验证器；公开侧只验证，不猜版本。
    d.command(['node', ROOT / 'scripts/release/release-plan.mjs', 'validate', '--batch', batch])
    return plan, d.artifacts.sha(path)


def validate_schema(plan, batch):
    require(re.fullmatch(r'\d{8}\.[1-9]\d*', batch or ''), '批次非法')
    require(plan.get('schemaVersion') == 1 and plan.get('repository') == d.REPOSITORY
            and plan.get('status') == 'planned' and plan.get('batchId') == batch
            and plan.get('initialRelease') is False and plan.get('releaseTag') == 'release/' + batch,
            '新批次入口不接受旧 Node 首版计划')
    require(plan.get('packages') and len({item['unit'] for item in plan['packages']}) == len(plan['packages']), '发布单元重复')
    for unit in plan['packages']:
        definition = CONFIG['units'].get(unit['unit'])
        require(definition and definition['name'] == unit['name'] and unit.get('tag') == plan['releaseTag'], '包身份或标签非法')
        d.stable_version(unit['version'])
        channels = (['anpm', 'npm', 'githubRelease'] if unit['unit'] == 'js-sdk' else ['githubRelease']) if unit.get('publishRequired') is True else []
        require(isinstance(unit.get('publishRequired'), bool) and unit.get('requiredChannels') == channels, '正式渠道被篡改')
    require(any(item['publishRequired'] for item in plan['packages']), '不得发布空批次')
    return plan


def artifact_slots(plan):
    return [slot for unit in plan['packages'] if unit['publishRequired'] for slot in SLOTS[unit['unit']]]


def download_sources(api, mapping, plan, destination):
    available = api.pages('actions/runs/' + mapping['sourceRunId'] + '/artifacts', 'artifacts')
    run = api.get('actions/runs/' + mapping['sourceRunId'])
    ids = {}
    for unit, runtime, name in artifact_slots(plan):
        found = [item for item in available if item.get('name') == name]
        require(len(found) == 1 and found[0].get('expired') is False
                and found[0].get('created_at', '') >= run['run_started_at'], '制品缺失、过期或来自旧 attempt：' + name)
        slot = d.artifacts.slot(unit, runtime)
        directory = destination / slot
        directory.mkdir(parents=True)
        d.command(['gh', 'run', 'download', mapping['sourceRunId'], '--repo', d.REPOSITORY, '--name', name, '--dir', directory])
        # 兼容 upload-artifact 保留或移除公共路径前缀的两种布局，必须唯一。
        manifests = list(directory.rglob('manifest.tsv'))
        require(len(manifests) == 1, '下载制品缺少唯一清单')
        ids[slot] = {'id': found[0]['id'], 'name': name, 'directory': manifests[0].parent}
    return ids


def assemble(plan, mapping, sources, output):
    output.mkdir(parents=True)
    rows, filenames = [], set()
    for definition in plan['packages']:
        if not definition['publishRequired']:
            continue
        for unit, runtime, _ in SLOTS[definition['unit']]:
            slot = d.artifacts.slot(unit, runtime)
            directory = sources[slot]['directory']
            row = d.artifacts.verify_directory(directory, unit, runtime, 'github', mapping['sourceRunId'], mapping['publicCommit'])
            require(row['internal_commit'] == mapping['internalCommit'] and row['version'] == definition['version'], '制品版本或内外提交不匹配')
            expected_name = definition['name'] if unit not in ('android', 'ios') else 'wuying-' + unit + '-sdk-source'
            require(row['package'] == expected_name, '制品包身份不匹配')
            for filename, renamed in [(row['file'], row['file']), ('manifest.tsv', slot + '-manifest.tsv')]:
                d.artifacts.token(renamed)
                require(renamed not in filenames, '附件重名')
                filenames.add(renamed)
                shutil.copyfile(directory / filename, output / renamed)
            rows.append({**row, 'releaseUnit': definition['unit'], 'artifactId': sources[slot]['id'],
                         'artifactName': sources[slot]['name'], 'manifest': slot + '-manifest.tsv',
                         'delivery': 'source-only-no-native-binary' if unit in ('android', 'ios') else ('jar-runtime-' + runtime if unit == 'java' else ('source' if unit == 'go' else 'package'))})
    require(rows, '没有需要分发的版本变化；无需创建空 Release')
    manifest = {'schemaVersion': 1, 'batchId': plan['batchId'], 'tag': plan['releaseTag'], **mapping,
                'planSha256': d.artifacts.sha(ROOT / 'releases' / (plan['batchId'] + '.json')), 'artifacts': rows}
    (output / 'release-manifest.json').write_bytes(json_bytes(manifest))
    d.artifacts.checksums(output, sorted(filenames | {'release-manifest.json'}))
    return manifest


def validate_bundle(plan, mapping, directory):
    require(directory.is_dir() and directory.resolve() == directory, '批次目录非法')
    manifest = d.read_json(directory / 'release-manifest.json')
    require(manifest.get('schemaVersion') == 1 and manifest.get('batchId') == plan['batchId']
            and manifest.get('tag') == plan['releaseTag']
            and all(manifest.get(key) == value for key, value in mapping.items()), '批次清单来源不匹配')
    expected_slots = {(unit, runtime): name for unit, runtime, name in artifact_slots(plan)}
    rows = manifest.get('artifacts', [])
    require(len(rows) == len(expected_slots) and {(row['unit'], row['runtime']) for row in rows} == set(expected_slots), '批次语言或运行时不完整')
    filenames = {'release-manifest.json'}
    for row in rows:
        definition = next(item for item in plan['packages'] if item['unit'] == row['releaseUnit'])
        slot = d.artifacts.slot(row['unit'], row['runtime'])
        expected_release_unit = next(item['unit'] for item in plan['packages']
                                     if (row['unit'], row['runtime'], row['artifactName']) in SLOTS[item['unit']])
        expected_name = definition['name'] if row['unit'] not in ('android', 'ios') else 'wuying-' + row['unit'] + '-sdk-source'
        delivery = 'source-only-no-native-binary' if row['unit'] in ('android', 'ios') else ('jar-runtime-' + row['runtime'] if row['unit'] == 'java' else ('source' if row['unit'] == 'go' else 'package'))
        require(row['releaseUnit'] == expected_release_unit and row['package'] == expected_name and row['delivery'] == delivery, '交付单元、包身份或源码标注不匹配')
        require(row['version'] == definition['version'] and row['commit'] == mapping['publicCommit']
                and row['internal_commit'] == mapping['internalCommit'] and row['platform'] == 'github'
                and row['run_id'] == mapping['sourceRunId'] and row['consumer'] == 'passed'
                and row['artifactName'] == expected_slots[(row['unit'], row['runtime'])]
                and row['manifest'] == slot + '-manifest.tsv', '逐包交付来源改变')
        for name in (row['file'], row['manifest']):
            d.artifacts.token(name)
            require(name not in filenames, '重复批次文件')
            filenames.add(name)
        with tempfile.TemporaryDirectory(prefix='wuying-batch-slot-') as temporary:
            target = Path(temporary)
            shutil.copyfile(directory / row['file'], target / row['file'])
            shutil.copyfile(directory / row['manifest'], target / 'manifest.tsv')
            d.artifacts.checksums(target, [row['file'], 'manifest.tsv'])
            verified = d.artifacts.verify_directory(target, row['unit'], row['runtime'], 'github', mapping['sourceRunId'], mapping['publicCommit'])
            require(all(row.get(key) == value for key, value in verified.items()), '总清单与逐包清单不一致')
    require({item.name for item in directory.iterdir()} == filenames | {'SHA256SUMS'}
            and all(item.is_file() and not item.is_symlink() for item in directory.iterdir()), '批次附件白名单不匹配')
    expected = ''.join(d.artifacts.sha(directory / name) + '  ' + name + '\n' for name in sorted(filenames))
    require((directory / 'SHA256SUMS').read_text() == expected, '批次总校验值改变')
    return manifest


def verified_inputs(args):
    plan, digest = load_plan(args.batch)
    api = d.GitHub()
    mapping = d.github_gate(api, args.commit, args.run_id)
    directory = Path(args.output).resolve()
    manifest = validate_bundle(plan, mapping, directory)
    require(manifest['planSha256'] == digest, '批次计划摘要改变')
    # 写入端重新下载固定 CI 的原包，防止上传的预检报告自行替换附件或摘要。
    with tempfile.TemporaryDirectory(prefix='wuying-batch-recheck-') as temporary:
        target = Path(temporary)
        sources = download_sources(api, mapping, plan, target / 'inputs')
        assemble(plan, mapping, sources, target / 'expected')
        require(all(d.artifacts.sha(file) == d.artifacts.sha(directory / file.name)
                    for file in (target / 'expected').iterdir()), '批次附件不对应指定成功 CI')
    return plan, digest, mapping


def preflight(args):
    require(os.environ.get('GITHUB_REPOSITORY') == d.REPOSITORY and args.branch == 'main'
            and d.git('rev-parse', 'HEAD') == d.full_sha(args.commit)
            and not d.git('status', '--porcelain', '--untracked-files=no'), '批次 checkout 或公开仓身份错误')
    plan, digest = load_plan(args.batch)
    api = d.GitHub()
    mapping = d.github_gate(api, args.commit, args.run_id)
    require(d.git('rev-parse', 'HEAD^{tree}') == mapping['sourceTree'], '公开 tree 不一致')
    with tempfile.TemporaryDirectory(prefix='wuying-batch-inputs-') as temporary:
        sources = download_sources(api, mapping, plan, Path(temporary))
        manifest = assemble(plan, mapping, sources, Path(args.output))
        if any(item['unit'] == 'js-sdk' and item['publishRequired'] for item in plan['packages']):
            source = sources['node']['directory']
            row, files = d.source_bundle(source, 'github', args.run_id, args.commit)
            d.distribution_plan(ROOT / 'releases' / (args.batch + '.json'), row['version'], args.batch)
            d.write_json(args.node_audit, {'schemaVersion': 1, **mapping, 'registry': d.PUBLIC_REGISTRY, 'package': d.PUBLIC_NAME,
                'version': row['version'], 'tag': 'latest', 'batchId': args.batch, 'planSha256': digest,
                'candidateFilename': row['file'], 'candidateSha256': row['sha256'], 'candidateFiles': d.file_index(files),
                'consumer': 'passed', 'status': 'prepared'})
    d.write_json(args.audit, {'schemaVersion': 1, 'status': 'prepared', **manifest})


def release_notes(plan):
    sections = ['# Wuying SDK ' + plan['batchId']]
    for unit in plan['packages']:
        if unit['publishRequired']:
            require(isinstance(unit.get('releaseNotes'), str) and unit['releaseNotes'].strip(), '发布单元缺少审核说明')
            sections.append('## ' + unit['name'] + ': ' + unit['previousVersion'] + ' → ' + unit['version'] + '\n\n' + unit['releaseNotes'])
    sections.append('下载内容及逐包版本见 release-manifest.json；Java 分别标注运行时 8/11，Android/iOS 仅提供源码，不含 AAR 或 XCFramework。')
    return '\n\n'.join(sections)


def release_identity(api, plan, commit, allow_draft=True):
    release = api.get('releases/tags/' + plan['releaseTag'])
    require(release.get('prerelease') is False and isinstance(release.get('draft'), bool)
            and (allow_draft or release['draft'] is False)
            and release.get('name') == 'Wuying SDK ' + plan['batchId']
            and release.get('tag_name') == plan['releaseTag']
            and release.get('body') == release_notes(plan), '批次 Release 身份或审核说明不匹配')
    ref = api.get('git/ref/tags/' + plan['releaseTag'])['object']
    for _ in range(5):
        if ref['type'] == 'commit':
            break
        require(ref['type'] == 'tag', '标签对象非法')
        ref = api.get('git/tags/' + ref['sha'])['object']
    require(ref['type'] == 'commit' and ref['sha'] == commit, '批次标签不指向 Q')
    return release


def verify_release(api, plan, commit, directory, allow_draft=True):
    release = release_identity(api, plan, commit, allow_draft)
    expected = {item.name for item in directory.iterdir()}
    assets = release.get('assets', [])
    require(len(assets) == len(expected) and {item['name'] for item in assets} == expected, '批次附件缺失或多余')
    for asset in assets:
        data = d.command(['gh', 'api', 'repos/' + d.REPOSITORY + '/releases/assets/' + str(asset['id']), '-H', 'Accept: application/octet-stream'])
        require(d.digest(data) == d.artifacts.sha(directory / asset['name']), 'Release 附件摘要不同')
    return release


def write_gate(args, environment='release-production'):
    require(args.execute and args.approved and os.environ.get('BATCH_RELEASE_ENABLED') == 'true'
            and os.environ.get('GITHUB_REPOSITORY') == d.REPOSITORY and args.branch == 'main'
            and os.environ.get('GITHUB_REF') == 'refs/heads/main'
            and os.environ.get('GITHUB_SHA') == d.full_sha(args.commit)
            and d.git('rev-parse', 'HEAD') == args.commit, '缺少批准或发布运行未绑定 Q')
    d.production_gate(d.GitHub(readonly=True), environment)


def draft(args):
    write_gate(args)
    plan, _, _ = verified_inputs(args)
    api, directory = d.GitHub(), Path(args.output)
    release = optional(api, 'releases/tags/' + plan['releaseTag'])
    if release is None:
        # 标签已存在时不得借 create 指向不同来源。
        existing = optional(api, 'git/ref/tags/' + plan['releaseTag'])
        require(existing is None or (existing.get('object', {}).get('type') == 'commit'
                and existing['object'].get('sha') == args.commit), '既有标签冲突')
        try:
            d.command(['gh', 'release', 'create', plan['releaseTag'], '--repo', d.REPOSITORY, '--target', args.commit,
                       '--title', 'Wuying SDK ' + args.batch, '--notes', release_notes(plan), '--draft'])
        except Exception:
            require(optional(api, 'releases/tags/' + plan['releaseTag']) is not None, '草稿创建未确认，先回读再人工重跑')
    # 上传前先核对既有草稿的来源和审核说明，冲突不得补附件。
    release = release_identity(api, plan, args.commit)
    # 已正式发布只允许完整回读复用。
    if release.get('draft') is False:
        verify_release(api, plan, args.commit, directory, False)
        return
    for asset in release.get('assets', []):
        require((directory / asset['name']).is_file(), '草稿存在未知附件')
        raw = d.command(['gh', 'api', 'repos/' + d.REPOSITORY + '/releases/assets/' + str(asset['id']), '-H', 'Accept: application/octet-stream'])
        require(d.digest(raw) == d.artifacts.sha(directory / asset['name']), '既有草稿附件冲突')
    names = {item['name'] for item in release.get('assets', [])}
    for file in sorted(directory.iterdir()):
        if file.name not in names:
            try:
                d.command(['gh', 'release', 'upload', plan['releaseTag'], file, '--repo', d.REPOSITORY])
            except Exception:
                current = api.get('releases/tags/' + plan['releaseTag'])
                require(any(item['name'] == file.name for item in current.get('assets', [])), '附件上传未确认；不自动重传')
    verify_release(api, plan, args.commit, directory)


def verify_node_audit(args, plan, digest, mapping):
    node = next((item for item in plan['packages'] if item['unit'] == 'js-sdk' and item['publishRequired']), None)
    require(node is not None, '本批次不包含需要发布的 Node 单元')
    manifest = d.read_json(Path(args.output) / 'release-manifest.json')
    row = next(item for item in manifest['artifacts'] if item['unit'] == 'node')
    audit = d.read_json(args.node_audit)
    require(all(audit.get(key) == value for key, value in mapping.items()) and audit.get('planSha256') == digest
            and audit.get('registry') == d.PUBLIC_REGISTRY and audit.get('package') == d.PUBLIC_NAME
            and audit.get('version') == node['version'] and audit.get('tag') == 'latest'
            and audit.get('candidateFilename') == row['file'] and audit.get('candidateSha256') == row['sha256']
            and audit.get('consumer') == 'passed', 'npm 审计不对应本批 Node 的固定原制品')
    d.verify_candidate(args.output, audit)
    return audit


def publish_node(args):
    write_gate(args, 'npm-production')
    require(os.environ.get('NPM_PUBLISH_ENABLED') == 'true', '公共 npm 尚未启用')
    plan, digest, mapping = verified_inputs(args)
    verify_release(d.GitHub(), plan, args.commit, Path(args.output))
    audit = verify_node_audit(args, plan, digest, mapping)
    require(d.command(['npm', '--version']).decode().strip() == '11.5.2', 'npm 发布工具链不匹配')
    if args.auth == 'oidc':
        require(not os.environ.get('NODE_AUTH_TOKEN') and not os.environ.get('NPM_TOKEN')
                and os.environ.get('ACTIONS_ID_TOKEN_REQUEST_URL') and os.environ.get('ACTIONS_ID_TOKEN_REQUEST_TOKEN'), 'OIDC 缺失或混入长期凭据')
    else:
        require(args.auth == 'initial-token' and os.environ.get('NODE_AUTH_TOKEN'), '初包 token 缺失')
    d.publish_and_verify(audit, Path(args.output) / audit['candidateFilename'], d.Registry(d.PUBLIC_REGISTRY), lambda value: d.write_json(args.node_audit, value))


def finish(args):
    write_gate(args)
    plan, digest, mapping = verified_inputs(args)
    directory, api = Path(args.output), d.GitHub()
    manifest = d.read_json(directory / 'release-manifest.json')
    require(manifest['planSha256'] == digest and all(manifest.get(key) == value for key, value in mapping.items()), '批次来源或计划改变')
    node = next((item for item in plan['packages'] if item['unit'] == 'js-sdk' and item['publishRequired']), None)
    if node:
        audit = verify_node_audit(args, plan, digest, mapping)
        require(audit.get('status') == 'verified-consumer' and audit.get('remoteConsumer') == 'passed'
                and audit.get('publicCommit') == args.commit and audit.get('planSha256') == digest, 'Node 尚未安装验收')
        remote = d.Registry(d.PUBLIC_REGISTRY)
        package = remote.package(d.PUBLIC_NAME)
        require(package['dist-tags'].get('latest') == node['version']
                and d.digest(remote.download(package['versions'][node['version']])) == audit['candidateSha256'], 'npm 精确版本回读不一致')
    release = verify_release(api, plan, args.commit, directory)
    if release.get('draft'):
        try:
            d.command(['gh', 'api', '--method', 'PATCH', 'repos/' + d.REPOSITORY + '/releases/' + str(release['id']), '-F', 'draft=false', '-F', 'prerelease=false'])
        except Exception:
            require(api.get('releases/' + str(release['id'])).get('draft') is False, '正式 Release 未确认，停止自动重试')
    release = verify_release(api, plan, args.commit, directory, False)
    units = []
    for unit in plan['packages']:
        channels = {'githubRelease': {'status': 'verified', 'releaseId': release['id']}} if unit['publishRequired'] else {}
        if unit['unit'] == 'js-sdk' and unit['publishRequired']:
            channels['npm'] = {'status': 'verified', 'sha256': audit['remoteSha256'], 'consumer': 'passed'}
        units.append({'unit': unit['unit'], 'version': unit['version'], 'channels': channels})
    receipt = {'schemaVersion': 1, 'status': 'public-verified', 'batchId': args.batch, **mapping, 'planSha256': digest,
               'publicRunId': os.environ.get('GITHUB_RUN_ID'), 'releaseId': release['id'], 'releaseUrl': release['html_url'],
               'manifestSha256': d.artifacts.sha(directory / 'release-manifest.json'), 'units': units}
    d.write_json(args.audit, receipt)


def receipt_from_archive(data, filename):
    if zipfile.is_zipfile(io.BytesIO(data)):
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            entries = [name for name in archive.namelist() if name.rstrip('/').split('/')[-1] == filename]
            require(len(entries) == 1 and archive.getinfo(entries[0]).file_size < 4 * 1024 * 1024, '验收压缩包内容非法')
            return json.loads(archive.read(entries[0]))
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:*') as archive:
        entries = [item for item in archive if item.isfile() and Path(item.name).name == filename]
        require(len(entries) == 1 and entries[0].size < 4 * 1024 * 1024, '验收归档缺少唯一记录')
        return json.loads(archive.extractfile(entries[0]).read())


def evidence_time(value):
    require(isinstance(value, str), '正式证据缺少时间戳')
    try:
        result = datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError:
        raise ValueError('正式证据时间戳非法') from None
    require(result.tzinfo is not None and result.utcoffset() is not None, '正式证据时间戳缺少时区')
    return result.astimezone(timezone.utc)


def anpm_evidence(run_id, source, plan_digest, version):
    require(re.fullmatch(r'[1-9]\d*', str(run_id)), '内网验收 run ID 非法')
    run = json.loads(d.command(['a1', 'ci', 'run', 'get', str(run_id), '--repo', 'ytz/wuying-sdk', '-f', 'json', '--no-jobs', '--no-hints']))
    require(type(run.get('id')) is int and run['id'] == int(run_id)
            and type(run.get('projectId')) is int and run['projectId'] == 309686
            and type(run.get('pipelineId')) is int and run['pipelineId'] > 0
            and run.get('status') == 'SUCCESS' and run.get('revision') == source and run.get('ref') == 'refs/heads/master'
            and run.get('pipelineName') == 'wuying-sdk Node anpm 发布'
            and run.get('triggerMode') in ('MANUAL', 'AGENT'), '内网正式验收来源或终态不匹配')
    pipeline = json.loads(d.command(['a1', 'ci', 'pipeline', 'get', str(run['pipelineId']), '--repo', 'ytz/wuying-sdk', '-f', 'json', '--no-update-check']))
    require(isinstance(pipeline, dict) and pipeline.get('id') == run['pipelineId']
            and pipeline.get('repo') == 'ytz/wuying-sdk' and pipeline.get('path') == '.aoneci/publish-node-anpm.yml',
            '内网正式验收流水线配置来源不匹配')
    if run['triggerMode'] == 'AGENT':
        params = run.get('params')
        require(isinstance(params, dict) and type(params.get('agent_task_approved')) in (bool, str)
                and params['agent_task_approved'] in (True, 'true')
                and params.get('expected_source_sha') == d.full_sha(source)
                and params.get('channel') == 'stable' and params.get('version') == version
                and type(params.get('execute_publish')) in (bool, str) and params['execute_publish'] in (True, 'true')
                and type(params.get('publication_approved')) in (bool, str) and params['publication_approved'] in (True, 'true'),
                'Agent 正式验收缺少真实授权、执行参数或固定来源')
    started, completed = evidence_time(run.get('startedAt')), evidence_time(run.get('completedAt'))
    require(started <= completed, '内网正式验收运行时间不一致')
    available = json.loads(d.command(['a1', 'ci', 'artifact', 'list', '--run', str(run_id), '--repo', 'ytz/wuying-sdk', '-f', 'json', '--no-hints']))
    require(isinstance(available, list) and all(isinstance(item, dict) for item in available), 'anpm 制品列表格式非法')
    found = [item for item in available if item.get('name') == 'node-anpm-consumer-audit']
    require(len(found) == 1, 'anpm 验收证据缺失或重复')
    artifact = found[0]
    require(type(artifact.get('id')) is int and artifact['id'] > 0
            and type(artifact.get('run_id')) is int and artifact['run_id'] == run['id']
            and type(artifact.get('project_id')) is int and artifact['project_id'] == run['projectId']
            and started <= evidence_time(artifact.get('created_at')) <= completed
            and evidence_time(artifact.get('expires_at')) > datetime.now(timezone.utc),
            'anpm 验收证据来源、运行窗口或有效期不匹配')
    data = d.command(['a1', 'ci', 'artifact', 'download', 'node-anpm-consumer-audit', '--run', str(run_id), '--repo', 'ytz/wuying-sdk'])
    audit = receipt_from_archive(data, 'candidate.json')
    if run['triggerMode'] == 'AGENT':
        require(audit.get('agentTaskApproved') is True and audit.get('expectedSourceSha') == source
                and audit.get('batchId') == params.get('batch'), 'Agent 正式审计与真实参数不一致')
    require(audit.get('status') == 'verified-consumer' and audit.get('remoteConsumer') == 'passed'
            and audit.get('sourceRunId') == str(run_id) and audit.get('trigger') == run['triggerMode']
            and audit.get('sourceRunUrl') == f"https://code.alibaba-inc.com/ytz/wuying-sdk/ci/pipelines/{run['pipelineId']}/runs/{run_id}"
            and audit.get('tag') == 'latest' and audit.get('version') == version and audit.get('internalCommit') == source
            and audit.get('planSha256') == plan_digest and audit.get('package') == d.INTERNAL_NAME
            and audit.get('registry') == d.INTERNAL_REGISTRY, 'anpm 正式验收记录与批次不匹配')
    registry = d.Registry(d.INTERNAL_REGISTRY)
    remote = registry.package(d.INTERNAL_NAME)
    require(version in remote['versions'] and d.digest(registry.download(remote['versions'][version])) == audit.get('remoteSha256'), 'anpm 远端精确版本或摘要改变')
    return {'status': 'verified', 'runId': str(run_id), 'artifactId': found[0]['id'], 'auditSha256': d.digest(json_bytes(audit)), 'sha256': audit['remoteSha256'], 'consumer': 'passed'}


def legacy_completion(public_run_id, anpm_run_id):
    api = d.GitHub()
    run = api.get('actions/runs/' + str(public_run_id))
    commit = d.full_sha(run.get('head_sha'))
    _, jobs = d.successful_run(api, public_run_id, commit, '.github/workflows/publish-node.yml', 'workflow_dispatch')
    d.require_jobs(jobs, ['固定 Q、公开准入与三附件预检', '受保护 npm 正式发布', '无写凭据的远端 npm 安装验收', 'npm 验收后将草稿转正式 Release'])
    require(run.get('head_branch') == 'main', '旧首发不是 main 正式发布')
    found = [item for item in api.pages('actions/runs/' + str(public_run_id) + '/artifacts', 'artifacts')
             if item.get('name') == 'node-npm-release-audit' and item.get('expired') is False
             and item.get('created_at', '') >= run['run_started_at']]
    require(len(found) == 1, '旧首发正式验收记录缺失、过期或来自旧 attempt')
    raw = d.command(['gh', 'api', 'repos/' + d.REPOSITORY + '/actions/artifacts/' + str(found[0]['id']) + '/zip'])
    audit = receipt_from_archive(raw, 'audit.json')
    require(audit.get('status') == 'npm-and-release-verified' and audit.get('remoteConsumer') == 'passed'
            and audit.get('publicCommit') == commit and audit.get('batchId') == '20261202.1', '旧首发未完成 npm 和 Release 验收')
    mapping = d.github_gate(api, commit, audit['sourceRunId'])
    require(all(audit.get(key) == value for key, value in mapping.items()), '旧首发来源映射改变')
    plan_raw = d.command(['gh', 'api', 'repos/' + d.REPOSITORY + '/contents/releases/20261202.1.json?ref=' + commit])
    plan_bytes = base64.b64decode(json.loads(plan_raw)['content'])
    require(d.digest(plan_bytes) == audit['planSha256'], '旧首发计划摘要改变')
    plan = json.loads(plan_bytes)
    require(plan.get('schemaVersion') == 1 and plan.get('status') == 'planned' and plan.get('batchId') == '20261202.1'
            and plan.get('repository') == d.REPOSITORY and plan.get('initialRelease') is True and len(plan['packages']) == 1
            and plan['packages'][0]['unit'] == 'js-sdk' and plan['packages'][0]['name'] == d.PUBLIC_NAME
            and plan['packages'][0]['tag'] == 'js/v1.0.0'
            and plan['packages'][0]['version'] == audit['version'] == '1.0.0'
            and audit.get('package') == d.PUBLIC_NAME and audit.get('registry') == d.PUBLIC_REGISTRY
            and audit.get('tag') == 'latest', '旧首发身份改变')
    release = api.get('releases/' + str(audit['releaseId']))
    require(release.get('draft') is False and release.get('prerelease') is False, '旧首发 Release 未正式完成')
    with tempfile.TemporaryDirectory(prefix='wuying-legacy-evidence-') as temporary:
        root = Path(temporary).resolve()
        directory = root / 'node'; directory.mkdir()
        for asset in release['assets']:
            name = d.artifacts.token(asset['name'])
            require(not (directory / name).exists(), '旧首发附件重名')
            (directory / name).write_bytes(d.command(['gh', 'api', 'repos/' + d.REPOSITORY + '/releases/assets/' + str(asset['id']), '-H', 'Accept: application/octet-stream']))
        row, _ = d.source_bundle(directory, 'github', audit['sourceRunId'], commit)
        require(row['internal_commit'] == mapping['internalCommit'] and row['version'] == audit['version']
                and row['file'] == audit['candidateFilename']
                and row['sha256'] == audit['candidateSha256'] == audit['remoteSha256'], '旧首发附件摘要改变')
        actual = d.release_draft(api, audit['version'], commit, directory, [row['file'], 'manifest.tsv', 'SHA256SUMS'], allow_published=True)
        require(actual['id'] == release['id'] and actual['draft'] is False, '旧首发标签或三附件改变')
    registry = d.Registry(d.PUBLIC_REGISTRY)
    remote = registry.package(d.PUBLIC_NAME)
    require(d.digest(registry.download(remote['versions'][audit['version']])) == audit['candidateSha256'], '旧首发 npm 内容改变')
    internal = anpm_evidence(anpm_run_id, mapping['internalCommit'], audit['planSha256'], audit['version'])
    return {'schemaVersion': 1, 'status': 'completed', 'legacy': True, 'batchId': audit['batchId'], **mapping,
            'publicRunId': str(public_run_id), 'planSha256': audit['planSha256'], 'releaseId': actual['id'], 'releaseUrl': actual['html_url'],
            'units': [{'unit': 'js-sdk', 'version': audit['version'], 'channels': {
                'githubRelease': {'status': 'verified', 'releaseId': actual['id']},
                'npm': {'status': 'verified', 'sha256': audit['candidateSha256'], 'consumer': 'passed'}, 'anpm': internal}}]}


def completion(receipt):
    require(receipt.get('schemaVersion') == 1 and receipt.get('status') in ('completed', 'public-verified'), '验收记录非法')
    d.full_sha(receipt.get('publicCommit'))
    d.full_sha(receipt.get('internalCommit'))
    require(re.fullmatch(r'[1-9]\d*', str(receipt.get('publicRunId'))), '公开验收 run ID 非法')
    if receipt.get('legacy') is True:
        anpm_run = receipt['units'][0]['channels']['anpm']['runId']
        return legacy_completion(receipt['publicRunId'], anpm_run)
    api = d.GitHub()
    run, _ = d.successful_run(api, receipt['publicRunId'], receipt['publicCommit'], '.github/workflows/release.yml', 'workflow_dispatch')
    require(run.get('head_branch') == 'main', '公开发布并非 main 来源')
    d.require_jobs(api.pages(f"actions/runs/{receipt['publicRunId']}/attempts/{run['run_attempt']}/jobs", 'jobs'),
                   ['批次制品预检', '批次草稿与附件', '正式批次 Release'])
    available = api.pages('actions/runs/' + str(receipt['publicRunId']) + '/artifacts', 'artifacts')
    found = [item for item in available if item.get('name') == 'batch-public-acceptance']
    require(len(found) == 1 and found[0].get('expired') is False
            and found[0].get('created_at', '') >= run['run_started_at'], '公开正式验收产物缺失、过期或来自旧 attempt')
    data = d.command(['gh', 'api', 'repos/' + d.REPOSITORY + '/actions/artifacts/' + str(found[0]['id']) + '/zip'])
    public = receipt_from_archive(data, 'public-acceptance.json')
    require(public.get('status') == 'public-verified' and public['publicCommit'] == receipt['publicCommit']
            and public['internalCommit'] == receipt['internalCommit'] and public['batchId'] == receipt['batchId']
            and public['planSha256'] == receipt['planSha256']
            and str(public.get('publicRunId')) == str(receipt['publicRunId']), '权威公开验收记录身份改变')
    # 从 Q 读取同树计划、清单与附件；不依赖当前 master 的包版本。
    plan_data = d.command(['gh', 'api', 'repos/' + d.REPOSITORY + '/contents/releases/' + public['batchId'] + '.json?ref=' + public['publicCommit']])
    plan = json.loads(base64.b64decode(json.loads(plan_data)['content']))
    require(d.digest(base64.b64decode(json.loads(plan_data)['content'])) == public['planSha256'], '公开计划摘要不一致')
    validate_schema(plan, public['batchId'])
    mapping = d.github_gate(api, public['publicCommit'], public['sourceRunId'])
    require(all(public.get(key) == value for key, value in mapping.items()), '正式验收 S/P/Q 映射不匹配')
    require(len(public.get('units', [])) == len(plan['packages'])
            and {item['unit'] for item in public['units']} == {item['unit'] for item in plan['packages']}, '验收单元不完整')
    release = api.get('releases/' + str(public['releaseId']))
    require(release.get('draft') is False and release.get('prerelease') is False
            and release.get('tag_name') == plan['releaseTag'], '公开 Release 未正式完成')
    manifests = [item for item in release.get('assets', []) if item['name'] == 'release-manifest.json']
    require(len(manifests) == 1, '正式 Release 缺少清单')
    manifest_data = d.command(['gh', 'api', 'repos/' + d.REPOSITORY + '/releases/assets/' + str(manifests[0]['id']), '-H', 'Accept: application/octet-stream'])
    require(d.digest(manifest_data) == public['manifestSha256'], '正式清单改变')
    with tempfile.TemporaryDirectory(prefix='wuying-release-evidence-') as temporary:
        directory = Path(temporary).resolve()
        for asset in release['assets']:
            name = d.artifacts.token(asset['name'])
            require(not (directory / name).exists(), '正式附件重名')
            raw = d.command(['gh', 'api', 'repos/' + d.REPOSITORY + '/releases/assets/' + str(asset['id']), '-H', 'Accept: application/octet-stream'])
            (directory / name).write_bytes(raw)
        manifest = validate_bundle(plan, mapping, directory)
        require(manifest['planSha256'] == public['planSha256'], '正式清单计划不匹配')
        verified = verify_release(api, plan, public['publicCommit'], directory, False)
        require(verified['id'] == public['releaseId'], '正式 Release ID 改变')
    result = copy.deepcopy(public)
    result['status'] = 'completed'
    for unit in result['units']:
        definition = next(item for item in plan['packages'] if item['unit'] == unit['unit'])
        require(unit['version'] == definition['version'], '验收单元版本改变')
        if definition['publishRequired']:
            require(unit['channels'].get('githubRelease') == {'status': 'verified', 'releaseId': public['releaseId']}, 'Release 渠道记录不匹配')
        if 'anpm' in definition['requiredChannels']:
            supplied = next(item for item in receipt['units'] if item['unit'] == 'js-sdk').get('channels', {}).get('anpm', {})
            unit['channels']['anpm'] = anpm_evidence(supplied.get('runId'), public['internalCommit'], public['planSha256'], unit['version'])
        if 'npm' in definition['requiredChannels']:
            registry = d.Registry(d.PUBLIC_REGISTRY)
            remote = registry.package(d.PUBLIC_NAME)
            expected_node = next(row for row in manifest['artifacts'] if row['unit'] == 'node')
            require(unit['channels']['npm'].get('consumer') == 'passed'
                    and unit['version'] in remote['versions']
                    and d.digest(registry.download(remote['versions'][unit['version']])) == unit['channels']['npm']['sha256'] == expected_node['sha256'], 'npm 正式版本摘要改变')
        require(all(unit['channels'].get(channel, {}).get('status') == 'verified' for channel in definition['requiredChannels']), '正式渠道不完整')
    return result


def fetch_completion(public_run_id, anpm_run_id=None):
    require(re.fullmatch(r'[1-9]\d*', str(public_run_id)), '公开验收运行编号非法')
    api = d.GitHub()
    run = api.get('actions/runs/' + str(public_run_id))
    if run.get('path') == '.github/workflows/publish-node.yml':
        return legacy_completion(public_run_id, anpm_run_id)
    d.successful_run(api, public_run_id, d.full_sha(run.get('head_sha')), '.github/workflows/release.yml', 'workflow_dispatch')
    found = [item for item in api.pages('actions/runs/' + str(public_run_id) + '/artifacts', 'artifacts')
             if item.get('name') == 'batch-public-acceptance' and item.get('expired') is False]
    require(len(found) == 1, '公开验收记录缺失或过期')
    raw = d.command(['gh', 'api', 'repos/' + d.REPOSITORY + '/actions/artifacts/' + str(found[0]['id']) + '/zip'])
    receipt = receipt_from_archive(raw, 'public-acceptance.json')
    require(str(receipt.get('publicRunId')) == str(public_run_id), '公开验收运行不一致')
    for unit in receipt.get('units', []):
        if unit['unit'] == 'js-sdk' and 'npm' in unit.get('channels', {}):
            unit['channels']['anpm'] = {'runId': str(anpm_run_id)}
    return completion(receipt)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['preflight', 'draft', 'publish-node', 'finish', 'complete', 'verify-completion', 'fetch-completion'])
    parser.add_argument('--batch'); parser.add_argument('--commit'); parser.add_argument('--run-id')
    parser.add_argument('--branch', default='main'); parser.add_argument('--output', default='_output/batch-release')
    parser.add_argument('--audit', default='.ci-results/batch-release/public-acceptance.json')
    parser.add_argument('--node-audit', default='.ci-results/batch-release/node-audit.json')
    parser.add_argument('--auth', choices=['oidc', 'initial-token'], default='oidc')
    parser.add_argument('--execute', action='store_true'); parser.add_argument('--approved', action='store_true')
    parser.add_argument('--receipt-stdin', action='store_true')
    parser.add_argument('--public-run-id'); parser.add_argument('--anpm-run-id')
    args = parser.parse_args()
    if args.mode == 'fetch-completion':
        result = fetch_completion(args.public_run_id, args.anpm_run_id)
        destination = (ROOT / args.audit).resolve()
        require(destination.is_relative_to(ROOT / '_output') or destination.is_relative_to(ROOT / '.ci-results'), '验收输出路径越界')
        d.write_json(destination, result)
        return
    if args.mode in ('complete', 'verify-completion'):
        require(args.receipt_stdin, '验收记录只能通过 stdin 输入')
        receipt = json.load(sys.stdin)
        verified = completion(receipt)
        if args.mode == 'verify-completion':
            require(verified == receipt, '输入不是完整权威验收记录')
        else:
            sys.stdout.write(json_bytes(verified).decode())
        return
    if args.mode == 'preflight': preflight(args)
    elif args.mode == 'draft': draft(args)
    elif args.mode == 'publish-node': publish_node(args)
    else: finish(args)


if __name__ == '__main__':
    try: main()
    except Exception as error:
        raise SystemExit(str(error) if isinstance(error, ValueError) else '批次发布失败；未输出第三方响应。')
