#!/usr/bin/env python3
"""批次发布离线回读测试；不会调用真实包仓、GitHub 或 Aone。"""
import base64
import copy
import csv
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import tarfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import zipfile

spec = importlib.util.spec_from_file_location('batch_release', Path(__file__).with_name('batch-release.py'))
b = importlib.util.module_from_spec(spec)
spec.loader.exec_module(b)
S, P, Q = [letter * 40 for letter in 'abc']
BATCH = '20261203.1'


def plan_fixture(units=('js-sdk', 'cli', 'java-sdk', 'go-mobile')):
    return {'schemaVersion': 1, 'repository': b.d.REPOSITORY, 'status': 'planned', 'batchId': BATCH,
            'initialRelease': False, 'releaseTag': 'release/' + BATCH,
            'packages': [{'unit': unit, 'name': b.CONFIG['units'][unit]['name'], 'tag': 'release/' + BATCH,
                          'previousVersion': '0.1.0', 'version': '1.0.0', 'publishRequired': True,
                          'releaseNotes': '更新已审核的交付内容，现有调用方式保持兼容。',
                          'requiredChannels': list(b.CONFIG['units'][unit]['channels'])} for unit in units]}


def mapping_fixture():
    return {'promotionSchemaVersion': 2, 'publicCommit': Q, 'publicSnapshot': P, 'internalCommit': S,
            'internalTree': 'd' * 40, 'publicTree': 'e' * 40, 'projectionPolicySha256': 'f' * 64,
            'sourceRunId': '100', 'sourceRunAttempt': 1}


def zipped(value, filename='public-acceptance.json'):
    output = io.BytesIO()
    with zipfile.ZipFile(output, 'w') as archive:
        archive.writestr(filename, b.json_bytes(value))
    return output.getvalue()


class BatchTests(unittest.TestCase):
    def npm_audits(self, args, plan, mapping, manifest, consumed=False):
        for selected in b.npm_units(plan):
            row = next(item for item in manifest['artifacts'] if item['releaseUnit'] == selected['unit'])
            data = (Path(args.output) / row['file']).read_bytes()
            audit = {**mapping, 'unit': row['unit'], 'planSha256': manifest['planSha256'],
                     'registry': b.d.PUBLIC_REGISTRY, 'package': selected['name'], 'version': selected['version'],
                     'tag': 'latest', 'candidateFilename': row['file'], 'candidateSha256': row['sha256'],
                     'candidateFiles': b.d.file_index(b.d.archive_files(data)), 'consumer': 'passed'}
            if consumed:
                audit.update(status='verified-consumer', remoteConsumer='passed', remoteSha256=row['sha256'])
            b.d.write_json(b.npm_audit_path(args, selected['unit']), audit)

    def bundle(self, root, units=('js-sdk', 'cli', 'java-sdk', 'go-mobile')):
        root = root.resolve()
        plan, mapping = plan_fixture(units), mapping_fixture()
        releases = root / 'releases'
        releases.mkdir()
        (releases / (BATCH + '.json')).write_bytes(b.json_bytes(plan))
        sources = {}
        for unit, runtime, name in b.artifact_slots(plan):
            slot = b.d.artifacts.slot(unit, runtime)
            directory = root / 'inputs' / slot
            directory.mkdir(parents=True)
            suffix = '.tgz' if unit in ('node', 'cli') else '.tar.gz'
            filename = slot + '-1.0.0' + suffix
            data = ('真实制品替身-' + slot).encode()
            if unit in ('node', 'cli'):
                compiled = ('var x="' + Q + '";const info={sdkBuild:x};').encode()
                sdk = {'package.json': b.json_bytes({'name': b.d.PUBLIC_NAME, 'version': '1.0.0', 'exports': {'.': './dist/index.mjs'}}),
                       **{name: compiled for name in ('dist/index.js', 'dist/index.mjs', 'dist/index.d.ts', 'dist-browser/index.mjs')}}
                files = {**sdk, 'README.md': data}
                if unit == 'cli':
                    files = {'package.json': b.json_bytes({'name': b.d.PUBLIC_CLI_NAME, 'version': '1.0.0',
                                'repository': {'type': 'git', 'url': 'https://github.com/' + b.d.REPOSITORY},
                                'bin': {'wuying': 'bin/wuying.mjs'}, 'bundleDependencies': [b.d.PUBLIC_NAME]}),
                             'bin/wuying.mjs': b'// CLI fixture', 'src/sdk-build.json': b.json_bytes({'revision': Q, 'includesUncommittedSource': False}),
                             **{'node_modules/@wuying-team/wuying-sdk/' + name: value for name, value in sdk.items()}}
                output = io.BytesIO()
                with tarfile.open(fileobj=output, mode='w:gz') as archive:
                    for path, value in files.items():
                        entry = tarfile.TarInfo('package/' + path)
                        entry.size = len(value)
                        archive.addfile(entry, io.BytesIO(value))
                data = output.getvalue()
            (directory / filename).write_bytes(data)
            release_unit = {'node': 'js-sdk', 'go': 'go-mobile', 'android': 'go-mobile', 'ios': 'go-mobile'}.get(unit, unit + '-sdk' if unit == 'java' else unit)
            package = b.CONFIG['units'][release_unit]['name'] if unit not in ('android', 'ios') else 'wuying-' + unit + '-sdk-source'
            row = ['1', unit, runtime, package, '1.0.0', Q, S, 'github', '100', 'linux', 'x86_64', 'passed', filename, str(len(data)), b.d.digest(data)]
            with (directory / 'manifest.tsv').open('w', newline='') as stream:
                writer = csv.writer(stream, delimiter='\t', lineterminator='\n')
                writer.writerow(b.d.artifacts.COLUMNS)
                writer.writerow(row)
            b.d.artifacts.checksums(directory, [filename, 'manifest.tsv'])
            sources[slot] = {'id': 1, 'name': name, 'directory': directory}
        directory = root / 'bundle'
        with patch.object(b, 'ROOT', root):
            manifest = b.assemble(plan, mapping, sources, directory)
        return plan, mapping, manifest, directory

    def test_all_language_slots_and_source_only_labels(self):
        with tempfile.TemporaryDirectory() as temporary:
            plan, mapping, manifest, directory = self.bundle(Path(temporary))
            self.assertEqual(len(manifest['artifacts']), 7)
            self.assertEqual(b.validate_bundle(plan, mapping, directory), manifest)
            mobile = [row for row in manifest['artifacts'] if row['unit'] in ('android', 'ios')]
            self.assertTrue(all(row['delivery'] == 'source-only-no-native-binary' for row in mobile))
            self.assertEqual({row['runtime'] for row in manifest['artifacts'] if row['unit'] == 'java'}, {'8', '11'})
            self.assertEqual(next(row for row in manifest['artifacts'] if row['unit'] == 'go')['delivery'], 'source')

    def test_bundle_rejects_tampered_checksums_source_and_unknown_file(self):
        with tempfile.TemporaryDirectory() as temporary:
            plan, mapping, manifest, directory = self.bundle(Path(temporary), ('cli',))
            file = directory / 'extra.txt'
            file.write_text('未知附件')
            with self.assertRaises(ValueError): b.validate_bundle(plan, mapping, directory)
            file.unlink()
            changed = copy.deepcopy(mapping); changed['internalCommit'] = 'e' * 40
            with self.assertRaises(ValueError): b.validate_bundle(plan, changed, directory)
            (directory / 'SHA256SUMS').write_text('伪造校验值')
            with self.assertRaises(ValueError): b.validate_bundle(plan, mapping, directory)

    def test_renewal_rejects_foreign_immutable_objects_but_resumes_the_same_q(self):
        with tempfile.TemporaryDirectory() as temporary:
            plan, mapping, manifest, directory = self.bundle(Path(temporary), ('cli',))
            mapping['reauthorization'] = {'planSha256': manifest['planSha256']}
            row = manifest['artifacts'][0]
            package = (directory / row['file']).read_bytes()
            state = {'release': None, 'tag': None}
            with patch.object(b.d, 'Registry') as registry, patch.object(b, 'optional', side_effect=lambda api, path:
                       state['release'] if path.startswith('releases/') else state['tag']):
                registry.return_value.package.return_value = {'versions': {}, 'dist-tags': {}}
                b.reauthorization_channels(object(), plan, mapping, directory)
                registry.return_value.package.return_value = {'dist-tags': {'latest': '1.0.0'},
                    'versions': {'1.0.0': {'name': b.d.PUBLIC_CLI_NAME, 'version': '1.0.0'}}}
                registry.return_value.download.return_value = package
                b.reauthorization_channels(object(), plan, mapping, directory)
                registry.return_value.download.return_value = b'old-source-package'
                with self.assertRaisesRegex(ValueError, '其他来源发布'):
                    b.reauthorization_channels(object(), plan, mapping, directory)
                registry.return_value.download.return_value = package
                state['tag'] = {'object': {'type': 'commit', 'sha': S}}
                with self.assertRaisesRegex(ValueError, '标签属于其他来源'):
                    b.reauthorization_channels(object(), plan, mapping, directory)
                state['tag']['object']['sha'] = Q
                b.reauthorization_channels(object(), plan, mapping, directory)
                state['release'] = {'id': 12}
                with patch.object(b, 'verify_release') as verify:
                    b.reauthorization_channels(object(), plan, mapping, directory)
                    verify.assert_called_once_with(unittest.mock.ANY, plan, Q, directory)
                registry.return_value.package.side_effect = ValueError('network failure')
                with self.assertRaisesRegex(ValueError, 'network failure'):
                    b.reauthorization_channels(object(), plan, mapping, directory)

    def test_mixed_renewal_checks_both_registrations_before_upload_and_preserves_binding(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            plan, mapping, bundle, _ = self.bundle(root, ('js-sdk', 'cli', 'go-mobile'))
            for package in b.npm_units(plan):
                package['distribution'] = {'npm': True, 'githubRelease': True,
                                           'npmRegistry': b.d.PUBLIC_REGISTRY, 'npmTag': 'latest'}
            data = b.json_bytes(plan)
            (root / 'releases' / (BATCH + '.json')).write_bytes(data)
            base = '9' * 40
            path = f'releases/reauthorizations/{BATCH}/{base}.json'
            record = b.json_bytes({'schemaVersion': 1, 'purpose': 'reauthorize-unpublished-js-cli-go-mobile',
                                  'batchId': BATCH, 'preparation': {'sourceCommit': base}, 'planSha256': b.d.digest(data)})
            (root / path).parent.mkdir(parents=True)
            (root / path).write_bytes(record)
            request = b.authorization.renewal_record(path, record, data)
            sources = {row['unit']: {'directory': root / 'inputs' / row['unit'], 'id': row['artifactId'],
                                     'name': row['artifactName']} for row in bundle['artifacts']}
            args = SimpleNamespace(output=root / 'prepared', node_audit=root / 'node.json', cli_audit=root / 'cli.json',
                                   audit=root / 'audit.json', commit=Q, batch=BATCH, branch='main', run_id='100',
                                   check_public_copy=False)
            packages, uploads = {}, []

            class Registry:
                def package(self, name):
                    if name not in packages:
                        return {'dist-tags': {}, 'versions': {}}
                    return {'dist-tags': {'latest': '1.0.0'}, 'versions': {'1.0.0': {'name': name, 'version': '1.0.0'}}}

                def download(self, value):
                    return packages[value['name']]

                def publish(self, archive):
                    raw = archive.read_bytes()
                    name = json.loads(b.d.archive_files(raw)['package.json'])['name']
                    uploads.append(name)
                    packages[name] = raw

            def git(*args):
                if args[0] == 'status': return ''
                return mapping['publicTree'] if args[-1] == 'HEAD^{tree}' else Q

            env = {'GITHUB_REPOSITORY': b.d.REPOSITORY, 'NPM_PUBLISH_ENABLED': 'true',
                   'ACTIONS_ID_TOKEN_REQUEST_URL': 'https://fixture.invalid', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN': 'synthetic'}
            with patch.dict(os.environ, env, clear=True), patch.object(b, 'ROOT', root), patch.object(b, 'write_gate'), \
                 patch.object(b.d, 'git', side_effect=git), patch.object(b.d, 'GitHub'), patch.object(b.d, 'distribution_plan'), \
                 patch.object(b.d, 'github_gate', side_effect=lambda *a, **kw: mapping_fixture()) as gate, \
                 patch.object(b.authorization, 'detect_request', return_value=request), patch.object(b, 'optional', return_value=None), \
                 patch.object(b, 'download_sources', return_value=sources), patch.object(b.d, 'Registry', return_value=Registry()), \
                 patch.object(b.d, 'command', return_value=b'11.5.2'), patch.object(b.d.artifacts, 'npm_consumer') as consumer, \
                 patch.object(b, 'verify_release', return_value={'id': 12, 'html_url': 'https://fixture.invalid/release'}):
                b.preflight(args)
                self.assertEqual(gate.call_args.kwargs['required_units'], {'js-sdk', 'cli', 'go-mobile'})
                manifest = b.d.read_json(args.output / 'release-manifest.json')
                binding = {'path': path, 'sourceCommit': base, 'planSha256': b.d.digest(data), 'sha256': b.d.digest(record)}
                self.assertEqual(manifest['reauthorization'], binding)
                self.assertEqual({row['unit'] for row in manifest['artifacts']}, {'node', 'cli', 'go', 'android', 'ios'})
                for name in (b.d.PUBLIC_CLI_NAME, b.d.PUBLIC_NAME):
                    packages[name] = b'foreign'
                    with self.assertRaisesRegex(ValueError, '其他来源发布'):
                        b.publish_node(args)
                    self.assertFalse(uploads)
                    packages.clear()
                b.publish_node(args)
                self.assertEqual(uploads, [b.d.PUBLIC_NAME, b.d.PUBLIC_CLI_NAME])
                for audit in (args.node_audit, args.cli_audit):
                    self.assertEqual(b.d.read_json(audit)['status'], 'verified')
                    self.assertEqual(b.d.read_json(audit)['reauthorization'], binding)
                b.publish_node(args)
                self.assertEqual(uploads, [b.d.PUBLIC_NAME, b.d.PUBLIC_CLI_NAME])
                self.assertEqual(b.d.read_json(args.cli_audit)['status'], 'verified-existing')
                b.verify_npm(args)
                self.assertEqual([call.args[0] for call in consumer.call_args_list], ['node', 'cli'])
                b.finish(args)
                receipt = b.d.read_json(args.audit)
                self.assertEqual(receipt['reauthorization'], binding)
                self.assertEqual(set(receipt['units'][2]['channels']), {'githubRelease'})

    def test_mixed_renewal_rejects_missing_mobile_and_wrong_build_identity(self):
        with tempfile.TemporaryDirectory() as temporary:
            plan, mapping, manifest, directory = self.bundle(Path(temporary), ('js-sdk', 'cli', 'go-mobile'))
            mapping['reauthorization'] = {'planSha256': manifest['planSha256']}
            with patch.object(b.d, 'Registry') as registry, patch.object(b, 'optional', return_value=None):
                registry.return_value.package.return_value = {'versions': {}, 'dist-tags': {}}
                with patch.object(b.d, 'read_json', return_value={**manifest, 'artifacts': manifest['artifacts'][:-1]}):
                    with self.assertRaisesRegex(ValueError, '唯一的原批次制品'):
                        b.reauthorization_channels(object(), plan, mapping, directory)
                real = b.d.archive_files
                for field, changed in [('dist/index.js', ('var x="' + Q + '-dirty";var y="' + Q + '";({sdkBuild:x})').encode()),
                                       ('src/sdk-build.json', b.json_bytes({'revision': S, 'includesUncommittedSource': False}))]:
                    def invalid(raw):
                        files = real(raw)
                        if field in files: files[field] = changed
                        return files
                    with self.subTest(field=field), patch.object(b.d, 'archive_files', side_effect=invalid):
                        with self.assertRaisesRegex(ValueError, '干净构建身份'):
                            b.reauthorization_channels(object(), plan, mapping, directory)

    def test_a_source_without_a_new_release_request_cannot_reuse_an_old_plan(self):
        plan = plan_fixture(('cli',))
        with patch.object(b.d, 'github_gate', return_value=mapping_fixture()), \
             patch.object(b.authorization, 'detect_request', return_value={'kind': 'none'}):
            with self.assertRaisesRegex(ValueError, '禁止换源重试'):
                b.release_gate(object(), Q, '100', plan)
        with patch.object(b.d, 'github_gate', return_value=mapping_fixture()), \
             patch.object(b.authorization, 'detect_request', return_value={'kind': 'plan', 'batchId': '20261204.1'}):
            with self.assertRaisesRegex(ValueError, '没有对应'):
                b.release_gate(object(), Q, '100', plan)

    def test_schema_rejects_legacy_empty_and_missing_channel(self):
        plan = plan_fixture()
        self.assertEqual(b.validate_schema(plan, BATCH), plan)
        for field, value in [('initialRelease', True), ('releaseTag', 'js/v1.0.0')]:
            changed = copy.deepcopy(plan); changed[field] = value
            with self.assertRaises(ValueError): b.validate_schema(changed, BATCH)
        plan['packages'][0]['requiredChannels'].remove('npm')
        with self.assertRaises(ValueError): b.validate_schema(plan, BATCH)

    def test_write_gate_binds_reviewed_public_commit_without_runtime_reapproval(self):
        args = SimpleNamespace(commit=Q, branch='main')
        env = {'GITHUB_REPOSITORY': b.d.REPOSITORY, 'GITHUB_REF': 'refs/heads/main', 'GITHUB_SHA': Q, 'BATCH_RELEASE_ENABLED': 'true'}
        with patch.dict(os.environ, env, clear=True), patch.object(b.d, 'git', return_value=Q), \
             patch.object(b.d, 'command', return_value=(Q + '\n').encode()), \
             patch.object(b.d, 'production_gate') as gate:
            b.write_gate(args)
            b.write_gate(args, 'npm-production')
            gate.assert_not_called()
            os.environ['GITHUB_SHA'] = P
            with self.assertRaises(ValueError): b.write_gate(args)
            os.environ['GITHUB_SHA'] = Q; os.environ['BATCH_RELEASE_ENABLED'] = 'false'
            with self.assertRaises(ValueError): b.write_gate(args)

    def test_recovery_runs_new_control_against_unchanged_source_checkout(self):
        original = b.ROOT, b.d.ROOT, b.CONFIG
        with tempfile.TemporaryDirectory() as temporary:
            source, control = (Path(temporary) / 'source').resolve(), (Path(temporary) / 'control').resolve()
            source.mkdir()
            def git(root, *args):
                return subprocess.check_output(['git', '-c', 'core.hooksPath=/dev/null', '-C', str(root), *args],
                                               stderr=subprocess.PIPE, text=True).strip()
            git(source, 'init', '--quiet')
            git(source, 'config', 'user.name', 'ReleaseFixture')
            git(source, 'config', 'user.email', 'release@example.invalid')
            config = source / 'scripts/release/release-units.json'; config.parent.mkdir(parents=True)
            config.write_bytes(b.json_bytes(b.CONFIG))
            (source / 'packages/js-sdk').mkdir(parents=True)
            (source / 'releases').mkdir()
            git(source, 'add', '.'); git(source, 'commit', '--quiet', '-m', 'locked source')
            q = git(source, 'rev-parse', 'HEAD')
            subprocess.run(['git', 'clone', '--quiet', str(source), str(control)], check=True, capture_output=True)
            git(control, 'config', 'user.name', 'ReleaseFixture')
            git(control, 'config', 'user.email', 'release@example.invalid')
            (control / 'control-fix.txt').write_text('reviewed control fix')
            git(control, 'add', '.'); git(control, 'commit', '--quiet', '-m', 'control recovery')
            r = git(control, 'rev-parse', 'HEAD')
            env = {'GITHUB_WORKSPACE': str(source), 'GITHUB_SHA': r, 'GITHUB_REF': 'refs/heads/main',
                   'GITHUB_REPOSITORY': b.d.REPOSITORY, 'BATCH_RELEASE_ENABLED': 'true'}
            try:
                with patch.dict(os.environ, env, clear=True), patch.object(b.d, 'CONTROL_ROOT', control), \
                     patch.object(b, 'CONTROL_ROOT', control), patch.object(b.d, 'GitHub') as api:
                    api.return_value.get.return_value = {'status': 'ahead'}
                    b.configure_release_root(str(source))
                    b.write_gate(SimpleNamespace(commit=q, branch='main'))
                    self.assertEqual(b.ROOT, source)
                    self.assertEqual(git(source, 'rev-parse', 'HEAD'), q)
                    api.return_value.get.assert_called_once_with('compare/' + q + '...' + r)
                    api.return_value.get.return_value = {'status': 'diverged'}
                    with self.assertRaises(ValueError): b.write_gate(SimpleNamespace(commit=q, branch='main'))
                    os.environ['GITHUB_SHA'] = q
                    with self.assertRaises(ValueError): b.write_gate(SimpleNamespace(commit=q, branch='main'))
                    os.environ['GITHUB_SHA'] = r
                    with self.assertRaises(ValueError): b.write_gate(SimpleNamespace(commit=r, branch='main'))
            finally:
                b.ROOT, b.d.ROOT, b.CONFIG = original

    def test_existing_release_requires_exact_tag_and_every_asset_digest(self):
        with tempfile.TemporaryDirectory() as temporary:
            plan, mapping, manifest, directory = self.bundle(Path(temporary), ('cli',))
            assets = [{'name': file.name, 'id': index} for index, file in enumerate(directory.iterdir())]
            release = {'id': 12, 'name': 'Wuying SDK ' + BATCH, 'tag_name': plan['releaseTag'],
                       'body': b.release_notes(plan), 'draft': False, 'prerelease': False, 'assets': assets}
            class API:
                def get(self, path):
                    if path.startswith('releases/tags/'): return release
                    return {'object': {'type': 'commit', 'sha': Q, 'url': '额外元数据'}}
            def command(argv):
                index = int(argv[2].split('/')[-1])
                return (directory / next(item['name'] for item in assets if item['id'] == index)).read_bytes()
            with patch.object(b.d, 'command', side_effect=command):
                self.assertEqual(b.verify_release(API(), plan, Q, directory)['id'], 12)
                with self.assertRaises(ValueError): b.verify_release(API(), plan, S, directory)
                release['body'] = '未经审核的说明'
                with self.assertRaises(ValueError): b.verify_release(API(), plan, Q, directory)
                release['body'] = b.release_notes(plan)
                assets.pop()
                with self.assertRaises(ValueError): b.verify_release(API(), plan, Q, directory)

    def test_finish_creates_one_formal_release_without_draft(self):
        with tempfile.TemporaryDirectory() as temporary:
            plan, mapping, manifest, directory = self.bundle(Path(temporary), ('java-sdk',))
            args = SimpleNamespace(commit=Q, batch=BATCH, output=str(directory), audit=Path(temporary) / 'receipt.json')
            release = {'id': 12, 'draft': False, 'prerelease': False, 'html_url': 'https://fixture.invalid/release'}
            state = {'release': None}
            commands = []
            def optional(_api, path):
                return state['release'] if path.startswith('releases/') else None
            def command(argv):
                commands.append(argv)
                self.assertNotIn('--draft', argv)
                state['release'] = release
            with patch.object(b, 'write_gate'), patch.object(b, 'verified_inputs', return_value=(plan, manifest['planSha256'], mapping)), \
                 patch.object(b.d, 'GitHub'), patch.object(b, 'optional', side_effect=optional), \
                 patch.object(b, 'verify_release', return_value=release), patch.object(b.d, 'command', side_effect=command):
                b.finish(args)
                b.finish(args)
            self.assertEqual(len(commands), 1)
            self.assertEqual(commands[0][:3], ['gh', 'release', 'create'])

    def test_npm_audit_is_bound_to_node_slot_before_publish_and_auth_fails_closed(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            plan, mapping, manifest, directory = self.bundle(root, ('js-sdk', 'cli'))
            row = next(item for item in manifest['artifacts'] if item['unit'] == 'node')
            cli = next(item for item in manifest['artifacts'] if item['unit'] == 'cli')
            digest = manifest['planSha256']
            audit = {**mapping, 'planSha256': digest, 'registry': b.d.PUBLIC_REGISTRY, 'package': b.d.PUBLIC_NAME,
                     'version': '1.0.0', 'tag': 'latest', 'candidateFilename': row['file'],
                     'candidateSha256': row['sha256'], 'consumer': 'passed'}
            args = SimpleNamespace(output=str(directory), node_audit=root / 'node-audit.json', cli_audit=root / 'cli-audit.json', commit=Q)
            self.npm_audits(args, plan, mapping, manifest)
            env = {'NPM_PUBLISH_ENABLED': 'true', 'ACTIONS_ID_TOKEN_REQUEST_URL': 'https://fixture.invalid',
                   'ACTIONS_ID_TOKEN_REQUEST_TOKEN': '测试临时身份'}
            with patch.dict(os.environ, env, clear=True), patch.object(b, 'write_gate'), \
                 patch.object(b, 'verified_inputs', return_value=(plan, digest, mapping)), \
                 patch.object(b.d, 'GitHub'), patch.object(b.d, 'verify_candidate'), patch.object(b.d, 'Registry'), \
                 patch.object(b.d, 'command', return_value=b'11.5.2') as command, patch.object(b.d, 'publish_and_verify') as publish:
                b.d.write_json(args.node_audit, audit)
                b.publish_node(args)
                self.assertEqual(publish.call_count, 2)
                for changed in [{'package': b.CONFIG['units']['cli']['name'], 'candidateFilename': cli['file'], 'candidateSha256': cli['sha256']},
                                {'registry': b.d.INTERNAL_REGISTRY}, {'version': '2.0.0'}, {'tag': 'next'},
                                {'sourceRunAttempt': 2}, {'planSha256': '0' * 64}, {'candidateSha256': '0' * 64}]:
                    b.d.write_json(args.node_audit, {**audit, **changed})
                    publish.reset_mock(); command.reset_mock()
                    with self.assertRaises(ValueError): b.publish_node(args)
                    publish.assert_not_called(); command.assert_not_called()
                b.d.write_json(args.node_audit, audit)
                with patch.dict(os.environ, {**env, 'NODE_AUTH_TOKEN': '测试长期身份'}, clear=True):
                    with self.assertRaises(ValueError): b.publish_node(args)
                    publish.assert_not_called()

    def test_finish_requires_node_consumer_before_formal_release(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            plan, mapping, manifest, directory = self.bundle(root, ('js-sdk',))
            row = manifest['artifacts'][0]; digest = manifest['planSha256']
            audit = {**mapping, 'planSha256': digest, 'registry': b.d.PUBLIC_REGISTRY, 'package': b.d.PUBLIC_NAME,
                     'version': '1.0.0', 'tag': 'latest', 'candidateFilename': row['file'], 'candidateSha256': row['sha256'],
                     'consumer': 'passed', 'remoteSha256': row['sha256'], 'status': 'verified-consumer', 'remoteConsumer': 'passed'}
            args = SimpleNamespace(output=str(directory), node_audit=root / 'node-audit.json', audit=root / 'public-acceptance.json', commit=Q, batch=BATCH)
            release = {'id': 12, 'draft': False, 'html_url': 'https://fixture.invalid/release'}
            with patch.object(b, 'write_gate'), patch.object(b, 'verified_inputs', return_value=(plan, digest, mapping)), \
                 patch.object(b.d, 'GitHub'), patch.object(b.d, 'verify_candidate'), patch.object(b.d, 'Registry') as registry, \
                 patch.object(b, 'verify_release', return_value=release) as verify, patch.object(b, 'optional', return_value=release), \
                 patch.object(b.d, 'command') as command:
                registry.return_value.package.return_value = {'dist-tags': {'latest': '1.0.0'}, 'versions': {'1.0.0': {}}}
                registry.return_value.download.return_value = (directory / row['file']).read_bytes()
                b.d.write_json(args.node_audit, {**audit, 'remoteConsumer': 'failed'})
                with self.assertRaises(ValueError): b.finish(args)
                verify.assert_not_called(); command.assert_not_called()
                b.d.write_json(args.node_audit, audit)
                b.finish(args)
                result = b.d.read_json(args.audit)
                self.assertEqual(result['status'], 'public-verified')
                self.assertEqual(set(result['units'][0]['channels']), {'npm', 'githubRelease'})
                command.assert_not_called()

    def test_cli_only_and_combined_npm_publication_consumer_and_finish(self):
        for units in [('cli',), ('js-sdk', 'cli')]:
            with self.subTest(units=units), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary).resolve()
                plan, mapping, manifest, directory = self.bundle(root, units)
                args = SimpleNamespace(output=str(directory), node_audit=root / 'node-audit.json', cli_audit=root / 'cli-audit.json',
                                       audit=root / 'receipt.json', commit=Q, batch=BATCH, branch='main', check_public_copy=False)
                self.npm_audits(args, plan, mapping, manifest)
                remote_data = {row['package']: (directory / row['file']).read_bytes() for row in manifest['artifacts']}
                state = {'package': None}
                class Registry:
                    def package(self, name):
                        state['package'] = name
                        return {'dist-tags': {'latest': '1.0.0'}, 'versions': {'1.0.0': {}}}
                    def download(self, value): return remote_data[state['package']]
                def publish(audit, archive, registry, save):
                    self.assertEqual(archive.read_bytes(), remote_data[audit['package']])
                    audit.update(status='verified', remoteSha256=b.d.digest(archive.read_bytes()))
                    save(audit)
                env = {'NPM_PUBLISH_ENABLED': 'true', 'ACTIONS_ID_TOKEN_REQUEST_URL': 'https://fixture.invalid',
                       'ACTIONS_ID_TOKEN_REQUEST_TOKEN': 'synthetic'}
                with patch.dict(os.environ, env, clear=True), patch.object(b, 'write_gate'), \
                     patch.object(b, 'verified_inputs', return_value=(plan, manifest['planSha256'], mapping)), \
                     patch.object(b.d, 'Registry', return_value=Registry()), patch.object(b.d, 'command', return_value=b'11.5.2'), \
                     patch.object(b.d, 'publish_and_verify', side_effect=publish) as upload, \
                     patch.object(b.d.artifacts, 'npm_consumer') as consumer, patch.object(b.d, 'GitHub'), \
                     patch.object(b, 'optional', return_value={'id': 12}), \
                     patch.object(b, 'verify_release', return_value={'id': 12, 'html_url': 'https://fixture.invalid/release'}) as release:
                    b.publish_node(args)
                    self.assertEqual(upload.call_count, len(units))
                    with self.assertRaises(ValueError): b.finish(args)
                    release.assert_not_called()
                    b.verify_npm(args)
                    self.assertEqual([call.args[0] for call in consumer.call_args_list],
                                     [b.SLOTS[unit][0][0] for unit in units])
                    b.finish(args)
                    receipt = b.d.read_json(args.audit)
                    self.assertEqual({item['unit'] for item in receipt['units']}, set(units))
                    self.assertTrue(all(set(item['channels']) == {'npm', 'githubRelease'} for item in receipt['units']))
                    # A failed CLI consumer blocks the entire formal Release, even when SDK succeeded.
                    cli_audit = b.d.read_json(args.cli_audit)
                    b.d.write_json(args.cli_audit, {**cli_audit, 'remoteConsumer': 'failed'})
                    release.reset_mock()
                    with self.assertRaises(ValueError): b.finish(args)
                    release.assert_not_called()

    def test_cli_preflight_uses_fixed_ci_package_and_rejects_missing_bundled_sdk(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            plan, mapping, manifest, directory = self.bundle(root, ('cli',))
            plan['packages'][0]['distribution'] = {'npm': True, 'githubRelease': True,
                                                  'npmRegistry': b.d.PUBLIC_REGISTRY, 'npmTag': 'latest'}
            (root / 'releases' / (BATCH + '.json')).write_bytes(b.json_bytes(plan))
            sources = {'cli': {'id': 1, 'name': 'cli-package', 'directory': root / 'inputs/cli'}}
            args = SimpleNamespace(output=root / 'prepared', cli_audit=root / 'cli-audit.json', audit=root / 'audit.json',
                                   branch='main', batch=BATCH, run_id='100', commit=Q)
            def git(*args):
                if args[0] == 'status': return ''
                return mapping['publicTree'] if args[-1] == 'HEAD^{tree}' else Q
            with patch.dict(os.environ, {'GITHUB_REPOSITORY': b.d.REPOSITORY}, clear=True), \
                 patch.object(b, 'ROOT', root), patch.object(b.d, 'git', side_effect=git), \
                 patch.object(b, 'load_plan', return_value=(plan, b.d.digest(b.json_bytes(plan)))), \
                 patch.object(b, 'release_gate', return_value=mapping), patch.object(b.d, 'GitHub'), \
                 patch.object(b, 'download_sources', return_value=sources):
                b.preflight(args)
            audit = b.d.read_json(args.cli_audit)
            self.assertEqual(audit['package'], b.d.PUBLIC_CLI_NAME)
            self.assertEqual(audit['unit'], 'cli')
            self.assertEqual(audit['candidateSha256'], manifest['artifacts'][0]['sha256'])
            files = b.d.archive_files((args.output / audit['candidateFilename']).read_bytes())
            self.assertEqual(b.d.metadata(files, 'cli')['bin'], {'wuying': 'bin/wuying.mjs'})
            changed = dict(files)
            package = json.loads(changed['package.json'])
            package['repository']['url'] = 'https://github.com/other/repository'
            changed['package.json'] = b.json_bytes(package)
            with self.assertRaisesRegex(ValueError, 'OIDC 发布仓库'): b.d.metadata(changed, 'cli')
            files.pop('node_modules/@wuying-team/wuying-sdk/dist/index.mjs')
            with self.assertRaises(ValueError): b.d.metadata(files, 'cli')

    def test_completion_rechecks_authoritative_release_and_rejects_missing_units(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            plan, mapping, manifest, directory = self.bundle(root, ('cli',))
            public = {'schemaVersion': 1, 'status': 'public-verified', 'batchId': BATCH, **mapping,
                      'publicRunId': '200', 'releaseId': 12, 'planSha256': manifest['planSha256'],
                      'manifestSha256': b.d.artifacts.sha(directory / 'release-manifest.json'),
                      'units': [{'unit': 'cli', 'version': '1.0.0', 'channels': {
                          'githubRelease': {'status': 'verified', 'releaseId': 12},
                          'npm': {'status': 'verified', 'consumer': 'passed', 'sha256': manifest['artifacts'][0]['sha256']}}}]}
            assets = [{'name': file.name, 'id': index} for index, file in enumerate(directory.iterdir())]
            release = {'id': 12, 'tag_name': plan['releaseTag'], 'name': 'Wuying SDK ' + BATCH,
                       'body': b.release_notes(plan), 'draft': False, 'prerelease': False, 'assets': assets}
            renewal = {'path': None, 'raw': None, 'status': 'added'}
            class API:
                def get(self, path):
                    if path.startswith('contents/'):
                        return {'type': 'file', 'encoding': 'base64', 'content': base64.b64encode(renewal['raw']).decode()}
                    if path.startswith('git/commits/'):
                        return {'parents': [{'sha': 'e' * 40}, {'sha': P}]}
                    if path.startswith('compare/'):
                        return {'status': 'ahead', 'files': [{'filename': renewal['path'], 'status': renewal['status']}]}
                    if path.startswith('releases/'): return release
                    return {'object': {'type': 'commit', 'sha': Q}}
                def pages(self, path, key):
                    return [{'name': 'batch-public-acceptance', 'id': 500, 'expired': False, 'created_at': '2026-12-03T01:00:00Z'}]
            def command(argv):
                path = argv[2]
                if '/actions/artifacts/' in path: return zipped(public)
                if '/contents/releases/' in path:
                    import base64
                    return json.dumps({'content': base64.b64encode(b.json_bytes(plan)).decode()}).encode()
                index = int(path.split('/')[-1])
                return (directory / next(item['name'] for item in assets if item['id'] == index)).read_bytes()
            with patch.object(b.d, 'GitHub', return_value=API()), patch.object(b.d, 'command', side_effect=command), \
                 patch.object(b.d, 'successful_run', return_value=({'head_branch': 'main', 'event': 'workflow_run', 'run_attempt': 1, 'run_started_at': '2026-12-03T00:00:00Z'}, [])) as successful, \
                 patch.object(b.d, 'require_jobs'), patch.object(b.d, 'github_gate', return_value=mapping), \
                 patch.object(b.d, 'Registry') as registry:
                registry.return_value.package.return_value = {'versions': {'1.0.0': {}}}
                registry.return_value.download.return_value = (directory / manifest['artifacts'][0]['file']).read_bytes()
                self.assertEqual(b.completion(public)['status'], 'completed')
                registry.return_value.package.assert_called_with(b.d.PUBLIC_CLI_NAME)
                self.assertEqual(successful.call_args.args[2], Q)
                public['controlCommit'] = 'f' * 40
                self.assertEqual(b.completion(public)['status'], 'completed')
                self.assertEqual(successful.call_args.args[2], 'f' * 40)
                with self.assertRaises(ValueError): b.completion({**public, 'controlCommit': S})
                renewal['path'] = 'releases/reauthorizations/' + BATCH + '/' + ('9' * 40) + '.json'
                renewal['raw'] = b.json_bytes({'schemaVersion': 1, 'purpose': 'reauthorize-unpublished-cli',
                    'batchId': BATCH, 'preparation': {'sourceCommit': '9' * 40}, 'planSha256': manifest['planSha256']})
                binding = {'path': renewal['path'], 'sha256': b.d.digest(renewal['raw']),
                           'planSha256': manifest['planSha256'], 'sourceCommit': '9' * 40}
                public['reauthorization'] = binding
                manifest['reauthorization'] = binding
                (directory / 'release-manifest.json').write_bytes(b.json_bytes(manifest))
                b.d.artifacts.checksums(directory, [p.name for p in directory.iterdir() if p.name != 'SHA256SUMS'])
                public['manifestSha256'] = b.d.artifacts.sha(directory / 'release-manifest.json')
                with patch.object(b.authorization, 'detect_request', side_effect=AssertionError('historical proof must not read current checkout')):
                    restored = b.completion(public)
                    self.assertEqual(restored['status'], 'completed')
                    self.assertEqual(restored['reauthorization'], binding)
                    public['reauthorization'] = {**binding, 'sha256': '0' * 64}
                    with self.assertRaisesRegex(ValueError, '映射不匹配'): b.completion(public)
                    public['reauthorization'] = binding
                    renewal['status'] = 'modified'
                    with self.assertRaisesRegex(ValueError, '并非本次公开投影新增'): b.completion(public)
                    renewal['status'] = 'added'
                public['units'] = []
                with self.assertRaises(ValueError): b.completion(public)

    def test_fetch_completion_accepts_main_auto_and_manual_runs(self):
        receipt = {'schemaVersion': 1, 'status': 'public-verified', 'publicRunId': '200'}
        for event in ('workflow_run', 'workflow_dispatch', 'pull_request'):
            run = {'path': '.github/workflows/release.yml', 'head_sha': Q, 'head_branch': 'main', 'event': event}
            with self.subTest(event=event), patch.object(b.d, 'GitHub') as api, \
                 patch.object(b.d, 'successful_run'), patch.object(b.d, 'command', return_value=zipped(receipt)), \
                 patch.object(b, 'completion', return_value={'status': 'completed'}) as complete:
                api.return_value.get.return_value = run
                api.return_value.pages.return_value = [{'name': 'batch-public-acceptance', 'id': 500, 'expired': False}]
                if event == 'pull_request':
                    with self.assertRaises(ValueError): b.fetch_completion('200')
                    complete.assert_not_called()
                else:
                    self.assertEqual(b.fetch_completion('200')['status'], 'completed')
                    complete.assert_called_once_with(receipt)

    def legacy(self, expired=False, tamper=None, missing_internal=False, include_anpm=True):
        plan = b.d.read_json(b.ROOT / 'scripts/release/test-fixtures/legacy-first-release-plan.json')
        mapping = mapping_fixture()
        package = {'name': b.d.PUBLIC_NAME, 'version': '1.0.0', 'exports': {'.': './dist/index.mjs'}}
        output = io.BytesIO()
        with tarfile.open(fileobj=output, mode='w:gz') as archive:
            for name, data in [('package.json', b.json_bytes(package))] + [(name, b'compiled fixture') for name in
                    ('dist/index.js', 'dist/index.mjs', 'dist/index.d.ts', 'dist-browser/index.mjs')]:
                member = tarfile.TarInfo('package/' + name); member.size = len(data)
                archive.addfile(member, io.BytesIO(data))
        data = output.getvalue()
        manifest = io.StringIO()
        writer = csv.writer(manifest, delimiter='\t', lineterminator='\n')
        writer.writerow(b.d.artifacts.COLUMNS)
        writer.writerow(['1', 'node', '-', b.d.PUBLIC_NAME, '1.0.0', Q, S, 'github', '100', 'linux', 'x86_64', 'passed', 'actual.tgz', str(len(data)), b.d.digest(data)])
        assets = {'actual.tgz': data, 'manifest.tsv': manifest.getvalue().encode()}
        assets['SHA256SUMS'] = ''.join(b.d.digest(value) + '  ' + name + '\n' for name, value in sorted(assets.items())).encode()
        audit = {'status': 'npm-and-release-verified', 'remoteConsumer': 'passed', 'batchId': '20261202.1', **mapping,
                 'planSha256': b.d.digest(b.json_bytes(plan)), 'version': '1.0.0', 'releaseId': 12, 'candidateFilename': 'actual.tgz',
                 'candidateSha256': b.d.digest(data), 'remoteSha256': b.d.digest(data), 'registry': b.d.PUBLIC_REGISTRY,
                 'package': b.d.PUBLIC_NAME, 'tag': 'latest'}
        if tamper: tamper(audit)
        release = {'id': 12, 'draft': False, 'prerelease': False, 'tag_name': 'js/v1.0.0',
                   'name': 'Wuying Node.js SDK 1.0.0', 'html_url': 'https://fixture.invalid/release',
                   'assets': [{'id': index, 'name': name} for index, name in enumerate(assets)]}
        run = {'head_sha': Q, 'head_branch': 'main', 'run_started_at': '2026-12-03T00:00:00Z'}
        class API:
            def get(self, path):
                if path.startswith('compare/'): return {'status': 'identical'}
                if path.startswith('actions/'): return run
                if path.startswith('releases/'): return release
                return {'object': {'type': 'commit', 'sha': Q}}
            def pages(self, path, key=None):
                if path == 'releases': return [release]
                return [{'id': 500, 'name': 'node-npm-release-audit', 'expired': expired, 'created_at': '2026-12-03T01:00:00Z'}]
            def download_release_asset(self, asset_id):
                asset = release['assets'][asset_id]
                return assets[asset['name']]
        def command(argv):
            route = argv[2]
            if '/actions/artifacts/' in route: return zipped(audit, 'audit.json')
            if '/contents/' in route: return json.dumps({'content': base64.b64encode(b.json_bytes(plan)).decode()}).encode()
            asset = release['assets'][int(route.split('/')[-1])]
            return assets[asset['name']]
        internal = {'status': 'verified', 'runId': '300', 'consumer': 'passed'}
        with patch.object(b.d, 'GitHub', return_value=API()), patch.object(b.d, 'successful_run', return_value=(run, [])), \
             patch.object(b.d, 'require_jobs'), patch.object(b.d, 'github_gate', return_value=mapping), \
             patch.object(b.d, 'command', side_effect=command), patch.object(b.d, 'Registry') as registry, \
             patch.object(b, 'anpm_evidence', side_effect=ValueError('缺少内网验收') if missing_internal else None, return_value=internal):
            registry.return_value.package.return_value = {'versions': {'1.0.0': {}}}
            registry.return_value.download.return_value = data
            return b.legacy_completion('200', '300' if include_anpm else None)

    def test_legacy_first_release_requires_public_channels_and_accepts_optional_anpm(self):
        result = self.legacy()
        self.assertEqual(result['status'], 'completed')
        self.assertTrue(result['legacy'])
        self.assertEqual(set(result['units'][0]['channels']), {'anpm', 'npm', 'githubRelease'})
        public_only = self.legacy(include_anpm=False)
        self.assertEqual(set(public_only['units'][0]['channels']), {'npm', 'githubRelease'})
        with self.assertRaises(ValueError): self.legacy(missing_internal=True)
        with self.assertRaises(ValueError): self.legacy(expired=True)
        for field, value in [('planSha256', '0' * 64), ('remoteConsumer', 'failed'), ('publicCommit', P),
                             ('candidateSha256', '0' * 64), ('package', '@unknown/sdk')]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.legacy(tamper=lambda audit: audit.update({field: value}))

    def test_anpm_evidence_rejects_preview_wrong_source_and_expired_audit(self):
        pipeline = {'id': 501, 'repo': 'ytz/wuying-sdk', 'path': '.aoneci/publish-node-anpm.yml'}
        run = {'id': 300, 'projectId': 309686, 'pipelineId': 501, 'status': 'SUCCESS', 'revision': S,
               'ref': 'refs/heads/master', 'triggerMode': 'MANUAL', 'pipelineName': 'wuying-sdk Node anpm 发布',
               'startedAt': '2026-12-03T08:00:00+08:00', 'completedAt': '2026-12-03T01:00:00Z'}
        available = [{'name': 'node-anpm-consumer-audit', 'id': 1, 'run_id': 300, 'project_id': 309686,
                      'created_at': '2026-12-03T00:30:00Z', 'expires_at': '2999-12-03T00:00:00+00:00'}]
        audit = {'status': 'verified-consumer', 'remoteConsumer': 'passed', 'tag': 'latest', 'version': '1.0.0', 'internalCommit': S,
                 'sourceRunId': '300', 'trigger': 'MANUAL',
                 'sourceRunUrl': 'https://code.alibaba-inc.com/ytz/wuying-sdk/ci/pipelines/501/runs/300',
                 'planSha256': 'e' * 64, 'package': b.d.INTERNAL_NAME, 'registry': b.d.INTERNAL_REGISTRY, 'remoteSha256': b.d.digest(b'remote')}
        def command(argv):
            self.assertEqual(argv[argv.index('--repo') + 1], 'ytz/wuying-sdk')
            if argv[1:3] == ['ci', 'run']:
                self.assertEqual(argv[3:5], ['get', '300'])
                return json.dumps(run).encode()
            if argv[1:3] == ['ci', 'pipeline']:
                self.assertEqual(argv[3:5], ['get', '501'])
                return json.dumps(pipeline).encode()
            self.assertEqual(argv[argv.index('--run') + 1], '300')
            if 'list' in argv: return json.dumps(available).encode()
            return zipped(audit, 'candidate.json')
        with patch.object(b.d, 'command', side_effect=command) as execute, patch.object(b.d, 'Registry') as registry:
            registry.return_value.package.return_value = {'versions': {'1.0.0': {}}}
            registry.return_value.download.return_value = b'remote'
            result = b.anpm_evidence('300', S, 'e' * 64, '1.0.0')
            self.assertEqual((result['status'], result['runId'], result['artifactId']), ('verified', '300', 1))
            for target, changes in [
                (run, {'id': 301}), (run, {'id': '300'}), (run, {'projectId': None}), (run, {'pipelineId': 0}),
                (run, {'revision': P}), (run, {'triggerMode': 'PUSH'}), (run, {'status': 'RUNNING'}),
                (run, {'projectId': 123}), (pipeline, {'id': 502}), (pipeline, {'repo': 'other/repo'}),
                (pipeline, {'path': '.aoneci/forged.yml'}),
                (run, {'startedAt': None}), (run, {'completedAt': '2026-12-02T00:00:00Z'}),
                (available[0], {'run_id': 301}), (available[0], {'project_id': 124}), (available[0], {'id': True}),
                (available[0], {'created_at': '2026-12-02T23:59:59Z'}),
                (available[0], {'created_at': '2026-12-03T01:00:01Z'}),
                (available[0], {'created_at': '2026-12-03T00:30:00'}),
                (available[0], {'expires_at': '2000-01-01T00:00:00+00:00'}),
                (available[0], {'expires_at': '2999-12-03T00:00:00'}),
            ]:
                with self.subTest(changes=changes):
                    original = copy.deepcopy(target)
                    target.update(changes); execute.reset_mock(); registry.reset_mock()
                    try:
                        with self.assertRaises(ValueError): b.anpm_evidence('300', S, 'e' * 64, '1.0.0')
                        self.assertFalse(any('download' in call.args[0] for call in execute.call_args_list))
                        registry.assert_not_called()
                    finally:
                        target.clear(); target.update(original)
            available.append(copy.deepcopy(available[0])); execute.reset_mock()
            with self.assertRaises(ValueError): b.anpm_evidence('300', S, 'e' * 64, '1.0.0')
            self.assertFalse(any('download' in call.args[0] for call in execute.call_args_list))
            available.pop()
            for changes in [{'tag': 'next'}, {'sourceRunId': '301'}, {'trigger': 'PUSH'},
                            {'sourceRunUrl': 'https://code.alibaba-inc.com/ytz/wuying-sdk/ci/pipelines/502/runs/300'},
                            {'internalCommit': P}, {'planSha256': '0' * 64}, {'remoteConsumer': 'failed'}]:
                with self.subTest(changes=changes):
                    original = copy.deepcopy(audit)
                    audit.update(changes); registry.reset_mock()
                    try:
                        with self.assertRaises(ValueError): b.anpm_evidence('300', S, 'e' * 64, '1.0.0')
                        registry.assert_not_called()
                    finally:
                        audit.clear(); audit.update(original)

    def test_agent_anpm_evidence_binds_real_params_audit_and_pipeline(self):
        run = {'id': 300, 'projectId': 309686, 'pipelineId': 501, 'status': 'SUCCESS', 'revision': S,
               'ref': 'refs/heads/master', 'triggerMode': 'AGENT', 'pipelineName': 'wuying-sdk Node anpm 发布',
               'startedAt': '2026-12-03T00:00:00Z', 'completedAt': '2026-12-03T01:00:00Z',
               'params': {'agent_task_approved': True, 'expected_source_sha': S, 'execute_publish': True,
                          'publication_approved': True, 'channel': 'stable', 'version': '1.0.0', 'batch': BATCH}}
        artifact = {'name': 'node-anpm-consumer-audit', 'id': 1, 'run_id': 300, 'project_id': 309686,
                    'created_at': '2026-12-03T00:30:00Z', 'expires_at': '2999-12-03T00:00:00Z'}
        audit = {'status': 'verified-consumer', 'remoteConsumer': 'passed', 'tag': 'latest', 'version': '1.0.0',
                 'internalCommit': S, 'sourceRunId': '300', 'trigger': 'AGENT', 'agentTaskApproved': True,
                 'expectedSourceSha': S, 'batchId': BATCH, 'planSha256': 'e' * 64,
                 'sourceRunUrl': 'https://code.alibaba-inc.com/ytz/wuying-sdk/ci/pipelines/501/runs/300',
                 'package': b.d.INTERNAL_NAME, 'registry': b.d.INTERNAL_REGISTRY, 'remoteSha256': b.d.digest(b'remote')}
        def command(argv):
            if argv[1:3] == ['ci', 'run']: return json.dumps(run).encode()
            if argv[1:3] == ['ci', 'pipeline']:
                return json.dumps({'id': 501, 'repo': 'ytz/wuying-sdk', 'path': '.aoneci/publish-node-anpm.yml'}).encode()
            if 'list' in argv: return json.dumps([artifact]).encode()
            return zipped(audit, 'candidate.json')
        with patch.object(b.d, 'command', side_effect=command), patch.object(b.d, 'Registry') as registry:
            registry.return_value.package.return_value = {'versions': {'1.0.0': {}}}
            registry.return_value.download.return_value = b'remote'
            self.assertEqual(b.anpm_evidence('300', S, 'e' * 64, '1.0.0')['status'], 'verified')
            for changes in [{'agent_task_approved': False}, {'agent_task_approved': 1}, {'agent_task_approved': 'TRUE'},
                            {'execute_publish': False}, {'publication_approved': 1}, {'expected_source_sha': P},
                            {'channel': 'preview'}, {'version': '2.0.0'}]:
                original = copy.deepcopy(run['params']); run['params'].update(changes)
                with self.subTest(changes=changes), self.assertRaises(ValueError): b.anpm_evidence('300', S, 'e' * 64, '1.0.0')
                run['params'] = original
            for changes in [{'trigger': 'MANUAL'}, {'agentTaskApproved': False}, {'expectedSourceSha': P}, {'batchId': 'wrong'}]:
                original = copy.deepcopy(audit); audit.update(changes)
                with self.subTest(changes=changes), self.assertRaises(ValueError): b.anpm_evidence('300', S, 'e' * 64, '1.0.0')
                audit.clear(); audit.update(original)
            run.pop('params')
            with self.assertRaises(ValueError): b.anpm_evidence('300', S, 'e' * 64, '1.0.0')

    def test_evidence_timestamps_require_timezone_and_compare_as_instants(self):
        expected = b.evidence_time('2026-12-03T00:00:00Z')
        self.assertEqual(b.evidence_time('2026-12-03T08:00:00+08:00'), expected)
        for value in [None, 1, '', 'invalid', '2026-12-03', '2026-12-03T00:00:00']:
            with self.subTest(value=value), self.assertRaises(ValueError): b.evidence_time(value)

    def test_release_notes_include_each_version_and_reviewed_migration(self):
        plan = plan_fixture(('cli',))
        plan['packages'][0].update(previousVersion='0.1.0', releaseNotes='具体变化\n\n## Migration\n\n迁移步骤')
        notes = b.release_notes(plan)
        self.assertIn('0.1.0 → 1.0.0', notes)
        self.assertIn('迁移步骤', notes)
        self.assertIn('仅提供源码', notes)
        del plan['packages'][0]['releaseNotes']
        with self.assertRaises(ValueError): b.release_notes(plan)

    def test_duplicate_receipt_in_artifact_is_rejected(self):
        output = io.BytesIO()
        with zipfile.ZipFile(output, 'w') as archive:
            archive.writestr('a/public-acceptance.json', '{}')
            archive.writestr('b/public-acceptance.json', '{}')
        with self.assertRaises(ValueError): b.receipt_from_archive(output.getvalue(), 'public-acceptance.json')


if __name__ == '__main__': unittest.main()
