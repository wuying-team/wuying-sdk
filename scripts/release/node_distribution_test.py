#!/usr/bin/env python3
"""双渠道离线门禁与发布回读；替身不代表真实 registry 发布验收。"""
import copy
import csv
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import urllib.error

spec = importlib.util.spec_from_file_location("distribution", Path(__file__).with_name("node-distribution.py"))
d = importlib.util.module_from_spec(spec)
spec.loader.exec_module(d)
S, P, Q, B, TREE = [value * 40 for value in "abcde"]
INTERNAL_TREE = "f" * 40
PROJECTION_POLICY = "1" * 64


def package_files():
    metadata = {"name": d.PUBLIC_NAME, "version": "1.0.0", "exports": {".": {"import": "./dist/index.mjs"}},
                "dependencies": {"fixture": "1.0.0"}, "scripts": {"prepublishOnly": "never-run"}}
    return {"package.json": json.dumps(metadata).encode(), "README.md": d.PUBLIC_NAME.encode(),
            "docs/install.md": ("npm install " + d.PUBLIC_NAME).encode(),
            "examples/use.mjs": ("import {Client} from '" + d.PUBLIC_NAME + "';").encode(),
            "dist/index.js": b"compiled cjs", "dist/index.mjs": b"compiled esm",
            "dist/index.d.ts": b"export declare class Client {}", "dist-browser/index.mjs": b"browser"}


def pack(files, extra=()):
    target = io.BytesIO()
    with tarfile.open(fileobj=target, mode="w:gz") as archive:
        for name, data in files.items():
            entry = tarfile.TarInfo("package/" + name)
            entry.size = len(data)
            archive.addfile(entry, io.BytesIO(data))
        for name, kind in extra:
            entry = tarfile.TarInfo(name)
            entry.type = kind
            entry.linkname = "/outside"
            archive.addfile(entry, io.BytesIO(b""))
    return target.getvalue()


def audit(data, internal=False, tag="latest", version="1.0.0"):
    return {"package": d.INTERNAL_NAME if internal else d.PUBLIC_NAME, "version": version, "tag": tag,
            "registry": d.INTERNAL_REGISTRY if internal else d.PUBLIC_REGISTRY,
            "candidateFilename": "actual.tgz", "candidateSha256": d.digest(data),
            "candidateFiles": d.file_index(d.archive_files(data)), "consumer": "passed"}


def plan_fixture(root):
    plan = d.read_json(d.ROOT / 'scripts/release/test-fixtures/legacy-first-release-plan.json')
    fragment = root / '.changes/node-first-release.md'
    fragment.parent.mkdir(parents=True)
    fragment.write_text('离线测试片段')
    plan['fragments'][0]['sha256'] = d.artifacts.sha(fragment)
    path = root / 'releases/20261202.1.json'
    d.write_json(path, plan)
    return path


def source_fixture(root, platform='github', commit=Q):
    root.mkdir(parents=True, exist_ok=True)
    data = pack(package_files())
    (root / 'actual.tgz').write_bytes(data)
    row = ['1', 'node', '-', d.PUBLIC_NAME, '1.0.0', commit, S if platform == 'github' else '-',
           platform, '100', 'linux', 'x86_64', 'passed', 'actual.tgz', str(len(data)), d.digest(data)]
    with (root / 'manifest.tsv').open('w', newline='') as stream:
        writer = csv.writer(stream, delimiter='\t', lineterminator='\n')
        writer.writerow(d.artifacts.COLUMNS)
        writer.writerow(row)
    d.artifacts.checksums(root, ['actual.tgz', 'manifest.tsv'])
    return data


class FakeRegistry:
    def __init__(self, data, name=d.PUBLIC_NAME, version="1.0.0", tag="latest", existing=False):
        self.data, self.name, self.version, self.tag = data, name, version, tag
        self.state = {"versions": {}, "dist-tags": {}}
        self.calls, self.error, self.apply, self.change_other = 0, False, True, False
        if existing:
            self.install()

    def install(self):
        self.state["versions"][self.version] = {"name": self.name, "version": self.version}
        self.state["dist-tags"][self.tag] = self.version
        if self.change_other:
            self.state["dist-tags"]["next" if self.tag == "latest" else "latest"] = "bad"

    def package(self, name):
        if name != self.name:
            raise ValueError("包名错误")
        return copy.deepcopy(self.state)

    def download(self, value):
        return self.data

    def publish(self, archive):
        self.calls += 1
        if self.apply:
            self.install()
        if self.error:
            raise TimeoutError("模拟超时")


class FakeGitHub:
    def __init__(self):
        def run(commit, path, event, branch="main"):
            return {"head_sha": commit, "path": path, "event": event, "head_branch": branch,
                    "status": "completed", "conclusion": "success", "run_attempt": 1,
                    "run_started_at": "2026-12-02T00:00:00Z", "head_repository": {"full_name": d.REPOSITORY},
                    "html_url": "https://github.com/fixture/run"}
        self.objects = {
            "compare/" + Q + "...main": {"status": "identical"},
            "actions/runs/100": run(Q, ".github/workflows/ci.yml", "push"),
            "actions/runs/200": run(Q, ".github/workflows/security.yml", "push"),
            "actions/runs/300": run(P, ".github/workflows/security.yml", "pull_request", "promote/fixture"),
            "actions/runs/400": run(P, ".github/workflows/ci.yml", "pull_request", "promote/fixture"),
            "git/commits/" + Q: {"parents": [{"sha": B}, {"sha": P}], "tree": {"sha": TREE}},
            "git/commits/" + P: {"parents": [{"sha": B}], "tree": {"sha": TREE},
                                   "message": f"Internal-Commit: {S}\nInternal-Tree: {INTERNAL_TREE}\nPublic-Tree: {TREE}\nProjection-Policy: sha256:{PROJECTION_POLICY}\nAone-Pipeline: https://code.alibaba-inc.com/ytz/wuying-sdk/ci/pipelines/1/runs/2"},
            "pulls/7": {"number": 7, "merged": True, "merged_at": "2026-12-02", "merge_commit_sha": Q,
                        "base": {"ref": "main"},
                        "head": {"sha": P, "ref": "promote/fixture", "repo": {"full_name": d.REPOSITORY}},
                        "merged_by": {"id": 2, "type": "User"}},
            "actions/workflows/security.yml/runs?head_sha=" + Q + "&event=push&per_page=1": {"workflow_runs": [{"id": 200}]},
        }
        names = ["CI / Quality", "Detect changed areas", "Promotion eligibility"]
        names += [f"Node SDK / Node {version} compatibility" for version in ('22.12.0', '22.22.2', '24.23.0')]
        names += ["Node SDK / Build and artifact smoke"]
        names += [prefix + "fixture" for prefix in ("Go SDK /", "Java SDK /", "CLI /", "Android host /", "iOS host /", "Cross-language contracts /", "Docs and generated files /", "Docs site /")]
        for run_id in (100, 200, 300, 400):
            self.objects[f"actions/runs/{run_id}"]["id"] = run_id
        self.objects.update({
            '': {'full_name': d.REPOSITORY, 'allow_merge_commit': True, 'allow_auto_merge': True},
            'branches/main': {'protected': True, 'commit': {'sha': Q}},
            'branches/main/protection': {
                'required_pull_request_reviews': {'required_approving_review_count': 0, 'dismiss_stale_reviews': True,
                    'require_last_push_approval': False, 'bypass_pull_request_allowances': {'users': [], 'teams': [], 'apps': []}},
                **{key: {'enabled': True} for key in ('enforce_admins', 'required_conversation_resolution')},
                **{key: {'enabled': False} for key in ('allow_force_pushes', 'allow_deletions', 'required_linear_history')},
                'required_status_checks': {'strict': True, 'contexts': ['CI / Quality', 'Promotion eligibility', 'Dependency review',
                    'CodeQL (javascript-typescript)', 'CodeQL (go)', 'CodeQL (java-kotlin)']}},
            'rulesets/1': {'enforcement': 'active', 'bypass_actors': [], 'rules': []},
        })
        self.lists = {
            'rulesets?includes_parents=true': [{'id': 1}],
            'actions/workflows/security.yml/runs?head_sha=' + Q: [{'id': 200, 'head_sha': Q, 'event': 'push', 'head_branch': 'main'}],
            "actions/runs/100/attempts/1/jobs": [{"name": name, "conclusion": "success"} for name in names],
            "actions/runs/200/attempts/1/jobs": [{"name": f"CodeQL ({language})", "conclusion": "success"} for language in ("javascript-typescript", "go", "java-kotlin")],
            "actions/runs/300/attempts/1/jobs": [{"name": "Dependency review", "conclusion": "success"}],
            "actions/runs/400/attempts/1/jobs": [{"name": name, "conclusion": "success"} for name in ("CI / Quality", "Promotion eligibility")],
            "actions/runs/100/artifacts": [{"id": 99, "name": "node-sdk-package", "expired": False, "created_at": "2026-12-02T00:01:00Z"}],
            "commits/" + Q + "/pulls": [{"number": 7, "merged_at": "2026-12-02", "merge_commit_sha": Q,
                                         "base": {"ref": "main"}, "head": {"sha": P, "ref": "promote/fixture", "repo": {"full_name": d.REPOSITORY}},
                                         "user": {"type": "Bot"}, "html_url": "https://github.com/fixture/pr"}],
            "pulls/7/reviews": [{"state": "APPROVED", "commit_id": P, "user": {"id": 1, "type": "User"}}],
            "actions/workflows/security.yml/runs?event=pull_request&head_sha=" + P: [{"id": 300, "head_sha": P,
                "event": "pull_request", "head_branch": "promote/fixture", "head_repository": {"full_name": d.REPOSITORY},
                "pull_requests": []}],
            "actions/workflows/ci.yml/runs?event=pull_request&head_sha=" + P: [{"id": 400, "head_sha": P,
                "event": "pull_request", "head_branch": "promote/fixture", "head_repository": {"full_name": d.REPOSITORY},
                "pull_requests": []}],
        }

        for environment in ('npm-production', 'release-production'):
            self.objects['environments/' + environment] = {
                'name': environment, 'can_admins_bypass': False,
                'protection_rules': [{'type': 'branch_policy'}],
                'deployment_branch_policy': {'custom_branch_policies': True}}
            self.lists['environments/' + environment + '/deployment-branch-policies'] = [{'name': 'main', 'type': 'branch'}]

    def get(self, path):
        return copy.deepcopy(self.objects[path])

    def pages(self, path, key=None):
        return copy.deepcopy(self.lists[path])


class DistributionTests(unittest.TestCase):
    def test_java_and_go_release_gate_do_not_require_node(self):
        for unit, prefixes in [('java-sdk', ('Java SDK /',)), ('go-mobile', ('Go SDK /', 'Android host /', 'iOS host /'))]:
            with self.subTest(unit=unit):
                api = FakeGitHub()
                api.lists['actions/runs/100/attempts/1/jobs'] = [job for job in api.lists['actions/runs/100/attempts/1/jobs']
                    if job['name'] in ('CI / Quality', 'Detect changed areas', 'Promotion eligibility') or job['name'].startswith(prefixes)]
                api.lists['actions/runs/100/artifacts'] = []
                mapping = d.github_gate(api, Q, '100', required_units={unit})
                self.assertNotIn('artifactId', mapping)
                api.lists['actions/runs/100/attempts/1/jobs'][-1]['conclusion'] = 'skipped'
                with self.assertRaisesRegex(ValueError, '正式准备未完整运行'):
                    d.github_gate(api, Q, '100', required_units={unit})

    def test_versions_stable_and_repeatable(self):
        self.assertEqual(d.preview_version("1.0.0", 123, S), d.preview_version("1.0.0", 123, S))
        self.assertEqual(d.preview_version("1.0.0", 123, S), "1.0.0-master.123.g" + S)
        for value in ("01.0.0", "1.0.0-next", "1.0", "1.0.0\n"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                d.stable_version(value)
        for commit in ("short", "0" * 40, "A" * 40):
            with self.assertRaises(ValueError):
                d.preview_version("1.0.0", 123, commit)

    def test_derive_allowed_changes_only(self):
        original = package_files()
        derived = d.derive_internal(original, "1.0.0", "latest")
        metadata = d.metadata(derived)
        self.assertEqual(metadata["name"], d.INTERNAL_NAME)
        self.assertNotIn("scripts", metadata)
        self.assertEqual(metadata["publishConfig"], {"registry": d.INTERNAL_REGISTRY, "tag": "latest"})
        self.assertEqual(derived["dist/index.mjs"], original["dist/index.mjs"])
        self.assertEqual(derived["README.md"], d.INTERNAL_NAME.encode())
        self.assertEqual(d.metadata(original)["name"], d.PUBLIC_NAME)
        for name in ("dist/index.mjs", "dist/index.d.ts", "extra"):
            invalid = dict(derived, **{name: b"tampered"})
            with self.assertRaises(ValueError):
                d.validate_derivation(original, invalid, "1.0.0", "latest")
        invalid = dict(derived)
        metadata["dependencies"] = {}
        invalid["package.json"] = json.dumps(metadata).encode()
        with self.assertRaises(ValueError):
            d.validate_derivation(original, invalid, "1.0.0", "latest")

    def test_archive_rejects_malicious_entries(self):
        self.assertEqual(d.archive_files(pack(package_files())), package_files())
        for name, kind in (("package/../escape", tarfile.REGTYPE), ("/package/file", tarfile.REGTYPE),
                           ("package/.npmrc", tarfile.REGTYPE), ("package/.env.local", tarfile.REGTYPE),
                           ("package/link", tarfile.SYMTYPE), ("package/link", tarfile.LNKTYPE),
                           ("package/fifo", tarfile.FIFOTYPE), ("package/package.json", tarfile.REGTYPE),
                           ("package/./file", tarfile.REGTYPE), ("package/dist/index.js/file", tarfile.REGTYPE)):
            with self.subTest(name=name, kind=kind), self.assertRaises(ValueError):
                d.archive_files(pack(package_files(), [(name, kind)]))
        with patch.object(d, "LIMIT", 10), self.assertRaises(ValueError):
            d.archive_files(pack(package_files()))

    def test_admission_rejects_skipped_missing_wrong_triggers(self):
        statuses = {name: "SUCCESS" for name in d.AONE_CHECKS}
        d.aone_gate("master", "PIPELINE_RUN", "preview", statuses)
        d.aone_gate("master", "MANUAL", "stable", statuses)
        for branch, trigger, channel in (("feature/x", "MANUAL", "preview"), ("master", "MR", "preview"),
                                        ("master", "PIPELINE_RUN", "stable"), ("master", "PUSH", "preview")):
            with self.assertRaises(ValueError):
                d.aone_gate(branch, trigger, channel, statuses)
        self.assertTrue({'node-sdk-compatibility', 'go-sdk-compatibility'}.issubset(d.AONE_CHECKS))
        for job in d.AONE_CHECKS:
            for status in ("COMPLETE", "NOT_RUN", "SKIPPED", "FAILED", "CANCELED", ""):
                with self.subTest(job=job, status=status), self.assertRaises(ValueError):
                    d.aone_gate("master", "MANUAL", "preview", dict(statuses, **{job: status}))
            missing = dict(statuses)
            missing.pop(job)
            with self.subTest(missing=job), self.assertRaises(ValueError):
                d.aone_gate("master", "MANUAL", "preview", missing)

    def test_agent_task_authorization_is_strict_and_automatic_preview_is_preserved(self):
        statuses = {name: 'SUCCESS' for name in d.AONE_CHECKS}
        d.aone_gate('master', 'AGENT', 'stable', statuses, 'true', S, S)
        d.aone_gate('master', 'PIPELINE_RUN', 'preview', statuses)
        for approval, expected in [('false', S), ('1', S), ('TRUE', S), ('true', ''), ('true', P), ('true', '0' * 40)]:
            with self.subTest(approval=approval, expected=expected), self.assertRaises(ValueError):
                d.aone_gate('master', 'AGENT', 'stable', statuses, approval, expected, S)

    def test_protected_main_and_production_environment_fail_closed(self):
        api = FakeGitHub()
        self.assertEqual(d.protected_main(api, auto_merge=True), Q)
        # admin-only 字段对非 admin 身份返回 null，不得误判；显式禁止 merge commit 仍必须失败。
        readonly_repo = FakeGitHub()
        readonly_repo.objects[''].update(allow_merge_commit=None, allow_auto_merge=None)
        self.assertEqual(d.protected_main(readonly_repo, auto_merge=True), Q)
        no_merge = FakeGitHub()
        no_merge.objects['']['allow_merge_commit'] = False
        with self.assertRaises(ValueError): d.protected_main(no_merge)
        for environment in ('npm-production', 'release-production'):
            d.production_gate(api, environment)
        mutations = [
            lambda a: a.objects[''].update(full_name='other/repo'),
            lambda a: a.objects[''].update(allow_merge_commit=False),
            lambda a: a.objects[''].update(allow_auto_merge=False),
            lambda a: a.objects['branches/main'].update(protected=False),
            lambda a: a.objects['branches/main/protection']['required_pull_request_reviews'].update(required_approving_review_count=1),
            lambda a: a.objects['branches/main/protection']['required_pull_request_reviews'].update(required_approving_review_count=True),
            lambda a: a.objects['branches/main/protection']['required_pull_request_reviews'].update(require_last_push_approval=True),
            lambda a: a.objects['branches/main/protection']['required_pull_request_reviews']['bypass_pull_request_allowances']['apps'].append({'id': 1}),
            lambda a: a.objects['branches/main/protection']['required_status_checks'].update(strict=False),
            lambda a: a.objects['branches/main/protection']['required_status_checks']['contexts'].pop(),
            lambda a: a.objects['rulesets/1'].update(enforcement='evaluate'),
            lambda a: a.objects['rulesets/1'].update(bypass_actors=[{'actor_id': 1}]),
            lambda a: a.objects['rulesets/1'].update(rules=[{'type': 'required_linear_history'}]),
        ]
        for key in ('enforce_admins', 'required_conversation_resolution', 'allow_force_pushes', 'allow_deletions', 'required_linear_history'):
            mutations.append(lambda a, key=key: a.objects['branches/main/protection'][key].update(enabled=key not in ('enforce_admins', 'required_conversation_resolution')))
        for index, mutate in enumerate(mutations):
            with self.subTest(index=index):
                changed = FakeGitHub(); mutate(changed)
                with self.assertRaises(ValueError): d.protected_main(changed, auto_merge=True)
        for environment in ('npm-production', 'release-production'):
            for field, value in [('can_admins_bypass', True), ('deployment_branch_policy', {})]:
                changed = FakeGitHub(); changed.objects['environments/' + environment][field] = value
                with self.assertRaises(ValueError): d.production_gate(changed, environment)
            # 收紧契约：重新引入人工 Review 要求必须失败。
            changed = FakeGitHub()
            changed.objects['environments/' + environment]['protection_rules'].append(
                {'type': 'required_reviewers', 'prevent_self_review': True, 'reviewers': [{'type': 'User', 'reviewer': {'id': 1}}]})
            with self.assertRaises(ValueError): d.production_gate(changed, environment)
            changed = FakeGitHub()
            changed.lists['environments/' + environment + '/deployment-branch-policies'].append({'name': '*', 'type': 'tag'})
            with self.assertRaises(ValueError): d.production_gate(changed, environment)
        with patch.object(api, 'get', side_effect=PermissionError('模拟只读权限不足')):
            with self.assertRaises(PermissionError): d.production_gate(api, 'npm-production')

    def test_release_root_binds_current_control_to_locked_workspace(self):
        original = d.ROOT
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            (root / '.git').write_text('gitdir: /fixture')
            (root / 'releases').mkdir()
            (root / 'packages/js-sdk').mkdir(parents=True)
            env = {'GITHUB_WORKSPACE': str(root), 'GITHUB_SHA': Q}
            try:
                with patch.dict(os.environ, env, clear=True), patch.object(d, 'command', return_value=(Q + '\n').encode()):
                    d.configure_release_root(str(root))
                    self.assertEqual(d.ROOT, root)
            finally:
                d.ROOT = original
        with patch.dict(os.environ, {'GITHUB_WORKSPACE': '/different', 'GITHUB_SHA': Q}, clear=True):
            with self.assertRaises(ValueError):
                d.configure_release_root(str(original))

    def test_legacy_reader_isolates_protection_and_draft_asset_identity(self):
        env = {'PATH': '/bin', 'HOME': '/fixture', 'GH_TOKEN': '模拟工作流身份', 'NODE_AUTH_TOKEN': '模拟包仓身份',
               'PROTECTION_READ_TOKEN': '模拟一次性身份', 'PROTECTION_READONLY_CONFIRMED': 'true'}
        with patch.dict(os.environ, env, clear=True), patch.object(d, 'command', return_value=b'{}') as command:
            api = d.GitHub(readonly=True)
            api.get('')
            self.assertEqual(command.call_args.args[0][-1], 'repos/' + d.REPOSITORY)
            self.assertEqual(command.call_args.kwargs['env'],
                             {'PATH': '/bin', 'HOME': '/fixture', 'GH_TOKEN': '模拟一次性身份'})
            command.reset_mock()
            api.download_release_asset(7)
            self.assertTrue(any('releases/assets/7' in item for item in command.call_args.args[0]))
            self.assertEqual(command.call_args.kwargs['env']['GH_TOKEN'], '模拟一次性身份')
            self.assertNotIn('NODE_AUTH_TOKEN', command.call_args.kwargs['env'])
            command.reset_mock(); os.environ['PROTECTION_READONLY_CONFIRMED'] = 'false'
            with self.assertRaises(ValueError):
                api.get('')
            command.assert_not_called()

    def test_registry_branch_permissions_and_auth_fail_closed(self):
        value = audit(pack(package_files()))
        d.publication_request(value, "main", False, False, False)
        for branch, execute, approved, enabled in (("master", False, False, False), ("main", True, False, True), ("main", True, True, False)):
            with self.assertRaises(ValueError):
                d.publication_request(value, branch, execute, approved, enabled)
        for registry in ("http://registry.npmjs.org", "https://other.example", d.PUBLIC_REGISTRY + "/"):
            with self.assertRaises(ValueError):
                d.Registry(registry)
        with self.assertRaisesRegex(ValueError, d.BLOCKED_AUTH), patch.object(d, "command") as command:
            d.Registry(d.INTERNAL_REGISTRY).publish(Path("fixture.tgz"))
        command.assert_not_called()

    def test_registry_404_only_and_host_integrity(self):
        registry = d.Registry(d.PUBLIC_REGISTRY)
        for code in (401, 403, 429, 500):
            with patch.object(d.urllib.request, "build_opener") as opener, self.assertRaises(ValueError):
                opener.return_value.open.side_effect = urllib.error.HTTPError("fixture", code, "failure", {}, None)
                registry.package(d.PUBLIC_NAME)
        with patch.object(d.urllib.request, "build_opener") as opener:
            opener.return_value.open.side_effect = urllib.error.HTTPError("fixture", 404, "missing", {}, None)
            self.assertEqual(registry.package(d.PUBLIC_NAME), {"versions": {}, "dist-tags": {}})
        with self.assertRaises(ValueError):
            registry.get("https://registry.anpm.alibaba-inc.com/file")
        with patch.object(registry, "get", return_value=b"tampered"), self.assertRaises(ValueError):
            registry.download({"dist": {"tarball": d.PUBLIC_REGISTRY + "/file", "integrity": "sha512-invalid"}})
        with self.assertRaises(ValueError):
            d.NoRedirect().redirect_request(None, None, 302, "", {}, "https://other.example")

    def test_tag_isolation_and_nonancestor(self):
        d.tag_advance(None, "1.0.0", "latest")
        with self.assertRaises(ValueError):
            d.tag_advance("2.0.0", "1.0.0", "latest")
        old, new = d.preview_version("1.0.0", 100, S), d.preview_version("1.0.0", 200, P)
        d.tag_advance(old, new, "next", lambda a, b: (a, b) == (S, P))
        for ancestor in (None, lambda a, b: False):
            with self.assertRaises(ValueError):
                d.tag_advance(old, new, "next", ancestor)
        with self.assertRaises(ValueError):
            d.tag_advance(new, old, "next", lambda a, b: True)
        with self.assertRaises(ValueError):
            d.tag_advance("unknown", new, "next", lambda a, b: True)

    def test_publish_and_existing_idempotence(self):
        data = pack(package_files())
        for existing in (False, True):
            value, registry, saved = audit(data), FakeRegistry(data, existing=existing), []
            d.publish_and_verify(value, Path("actual.tgz"), registry, lambda v: saved.append(copy.deepcopy(v)))
            self.assertEqual(registry.calls, 0 if existing else 1)
            self.assertEqual(value["status"], "verified-existing" if existing else "verified")
            self.assertEqual(value["remoteSha256"], d.digest(data))
            if not existing:
                self.assertEqual([v["status"] for v in saved], ["publish-requested", "published", "verified"])

    def test_timeout_readback_never_retries(self):
        data = pack(package_files())
        for apply in (False, True):
            value, registry, saved = audit(data), FakeRegistry(data), []
            registry.error, registry.apply = True, apply
            if apply:
                d.publish_and_verify(value, Path("actual.tgz"), registry, lambda v: saved.append(v["status"]))
                self.assertEqual(value["status"], "verified")
            else:
                with self.assertRaises(ValueError):
                    d.publish_and_verify(value, Path("actual.tgz"), registry, lambda v: saved.append(v["status"]))
            self.assertEqual(registry.calls, 1)
            self.assertIn("publish-unconfirmed", saved)

    def test_successful_upload_waits_for_visibility_without_reuploading(self):
        data = pack(package_files())
        registry = FakeRegistry(data); registry.apply = False
        reads = []
        def package(name):
            reads.append(name)
            if len(reads) == 4: registry.install()
            return copy.deepcopy(registry.state)
        with patch.object(registry, 'package', side_effect=package), patch.object(d.time, 'sleep') as sleep:
            value = audit(data)
            d.publish_and_verify(value, Path('actual.tgz'), registry, lambda v: None)
            self.assertEqual(value['status'], 'verified')
            self.assertEqual(registry.calls, 1)
            self.assertEqual(sleep.call_args_list, [unittest.mock.call(15), unittest.mock.call(15)])

    def test_visibility_wait_is_bounded_and_read_errors_stop(self):
        data = pack(package_files())
        registry = FakeRegistry(data); registry.apply = False
        with patch.object(d.time, 'sleep') as sleep:
            with self.assertRaisesRegex(ValueError, '精确版本不可见'):
                d.publish_and_verify(audit(data), Path('actual.tgz'), registry, lambda v: None)
            self.assertEqual(sleep.call_count, 20)
            self.assertEqual(registry.calls, 1)
        registry = FakeRegistry(data)
        with patch.object(registry, 'package', side_effect=[{'versions': {}, 'dist-tags': {}}, ValueError('读取失败')]), \
             patch.object(d.time, 'sleep') as sleep:
            with self.assertRaisesRegex(ValueError, '读取失败'):
                d.publish_and_verify(audit(data), Path('actual.tgz'), registry, lambda v: None)
            sleep.assert_not_called()
            self.assertEqual(registry.calls, 1)

    def test_conflict_or_wrong_tag_stops(self):
        data = pack(package_files())
        registry = FakeRegistry(data, existing=True)
        registry.data = b"different"
        with self.assertRaises(ValueError):
            d.publish_and_verify(audit(data), Path("actual.tgz"), registry, lambda v: None)
        self.assertEqual(registry.calls, 0)
        registry.data = data
        registry.state["dist-tags"] = {}
        with self.assertRaises(ValueError):
            d.publish_and_verify(audit(data), Path("actual.tgz"), registry, lambda v: None)
        self.assertEqual(registry.calls, 0)
        registry = FakeRegistry(data)
        registry.change_other = True
        with self.assertRaises(ValueError):
            d.publish_and_verify(audit(data), Path("actual.tgz"), registry, lambda v: None)

    def test_anpm_remote_repack_checks_files_not_compression(self):
        files = d.derive_internal(package_files(), "1.0.0", "latest")
        data = pack(files)
        registry = FakeRegistry(pack(dict(reversed(list(files.items())))), d.INTERNAL_NAME, existing=True)
        value = audit(data, internal=True)
        d.publish_and_verify(value, Path("actual.tgz"), registry, lambda v: None, internal=True)
        self.assertNotEqual(value["remoteSha256"], value["candidateSha256"])
        self.assertEqual(registry.calls, 0)

    def test_github_full_gate(self):
        mapping = d.github_gate(FakeGitHub(), Q, "100")
        self.assertEqual(mapping["internalCommit"], S)
        self.assertEqual(mapping["sourceRunAttempt"], 1)
        self.assertEqual(mapping["artifactId"], 99)
        self.assertEqual(mapping["publicApprovalMode"], "native-rules-auto-merge")

    def test_github_preflight_uses_independent_readonly_identity(self):
        args = SimpleNamespace(branch='main', commit=Q, run_id='100')
        env = {'GITHUB_REPOSITORY': d.REPOSITORY}
        api = FakeGitHub()
        def git(*items):
            return {('rev-parse', 'HEAD'): Q,
                    ('status', '--porcelain', '--untracked-files=no'): ''}[items]
        with patch.dict(os.environ, env, clear=True), patch.object(d, 'git', side_effect=git), \
                patch.object(d, 'GitHub', return_value=api) as github, \
                patch.object(d, 'github_gate', side_effect=RuntimeError('stop after identity selection')):
            with self.assertRaisesRegex(RuntimeError, 'identity selection'):
                d.preflight_github(args)
        github.assert_called_once_with(readonly=True)

    def test_github_does_not_duplicate_internal_release_approval(self):
        api = FakeGitHub()
        api.lists["pulls/7/reviews"].clear()
        api.objects["pulls/7"]["merged_by"].update(type="Bot")
        self.assertEqual(d.github_gate(api, Q, "100")["publicApprovalMode"], "native-rules-auto-merge")

    def test_github_pr_runs_survive_empty_post_merge_pull_request_links(self):
        api = FakeGitHub()
        for workflow in ("security.yml", "ci.yml"):
            run = api.lists[f"actions/workflows/{workflow}/runs?event=pull_request&head_sha=" + P][0]
            self.assertEqual(run["pull_requests"], [])
        self.assertEqual(d.github_gate(api, Q, "100")["publicSnapshot"], P)

    def test_security_dispatch_on_fixed_main_and_exact_node_names(self):
        api = FakeGitHub()
        api.lists['actions/workflows/security.yml/runs?head_sha=' + Q][0]['event'] = 'workflow_dispatch'
        api.objects['actions/runs/200']['event'] = 'workflow_dispatch'
        self.assertEqual(d.github_gate(api, Q, '100')['securityRunId'], 200)
        for event, branch in [('schedule', 'main'), ('workflow_dispatch', 'feature')]:
            api.lists['actions/workflows/security.yml/runs?head_sha=' + Q][0].update(event=event, head_branch=branch)
            with self.assertRaises(ValueError): d.github_gate(api, Q, '100')
        for version in ('22.12.0', '22.22.2', '24.23.0'):
            api = FakeGitHub()
            name = 'Node SDK / Node ' + version + ' compatibility'
            api.lists['actions/runs/100/attempts/1/jobs'] = [job for job in api.lists['actions/runs/100/attempts/1/jobs'] if job['name'] != name]
            api.lists['actions/runs/100/attempts/1/jobs'].append({'name': 'Node SDK / Node 22 compatibility', 'conclusion': 'success'})
            with self.assertRaises(ValueError): d.github_gate(api, Q, '100')

    def test_github_bad_run_jobs_tree_review_artifact(self):
        mutations = [
            lambda api: api.objects["compare/" + Q + "...main"].update(status="diverged"),
            lambda api: api.objects["actions/runs/100"].update(head_sha=P),
            lambda api: api.objects["actions/runs/100"].update(event="pull_request"),
            lambda api: api.objects["actions/runs/100"].update(conclusion="failure"),
            lambda api: api.lists["actions/runs/100/attempts/1/jobs"][3].update(conclusion="skipped"),
            lambda api: api.lists["actions/runs/100/attempts/1/jobs"].pop(),
            lambda api: api.objects["git/commits/" + P].update(parents=[]),
            lambda api: api.objects["git/commits/" + P]["tree"].update(sha=B),
            lambda api: api.objects["pulls/7"].update(merged=False),
            lambda api: api.lists["actions/runs/100/artifacts"][0].update(expired=True),
            lambda api: api.lists["actions/runs/100/artifacts"][0].update(created_at="2025"),
            lambda api: api.lists["actions/runs/100/artifacts"].clear(),
            lambda api: api.lists["actions/runs/300/attempts/1/jobs"][0].update(conclusion="skipped"),
            lambda api: api.lists["actions/runs/400/attempts/1/jobs"][0].update(conclusion="failure"),
            lambda api: api.lists["actions/workflows/ci.yml/runs?event=pull_request&head_sha=" + P].clear(),
            lambda api: api.lists["actions/workflows/security.yml/runs?event=pull_request&head_sha=" + P][0].update(head_branch="feature/wrong"),
            lambda api: api.lists["actions/workflows/ci.yml/runs?event=pull_request&head_sha=" + P][0]["head_repository"].update(full_name="other/repo"),
        ]
        for index, mutate in enumerate(mutations):
            api = FakeGitHub()
            mutate(api)
            with self.subTest(index=index), self.assertRaises(ValueError):
                d.github_gate(api, Q, "100")

    def test_candidate_tamper_and_filename(self):
        data = pack(package_files())
        with tempfile.TemporaryDirectory() as temporary:
            path, value = Path(temporary), audit(data)
            (path / "actual.tgz").write_bytes(data)
            d.verify_candidate(path, value)
            value["candidateFilename"] = "../outside"
            with self.assertRaises(ValueError):
                d.verify_candidate(path, value)
            value["candidateFilename"] = "actual.tgz"
            value["consumer"] = "skipped"
            with self.assertRaises(ValueError):
                d.verify_candidate(path, value)

    def test_source_manifest_and_public_config(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source_fixture(root)
            d.source_bundle(root, 'github', '100', Q)
            for platform, run_id, commit in [('aone', '100', Q), ('github', '101', Q), ('github', '100', P)]:
                with self.subTest(platform=platform, run=run_id, commit=commit), self.assertRaises(ValueError):
                    d.source_bundle(root, platform, run_id, commit)
            row = d.artifacts.verify_directory(root, 'node', '-', 'github', '100', Q)
            for config in [{'registry': d.INTERNAL_REGISTRY}, {'tag': 'next'}, {'access': 'restricted'}, {'directory': './other'}]:
                files = package_files()
                package = d.metadata(files)
                package['publishConfig'] = config
                files['package.json'] = json.dumps(package).encode()
                (root / 'actual.tgz').write_bytes(pack(files))
                with patch.object(d.artifacts, 'verify_directory', return_value=row), self.assertRaises(ValueError):
                    d.source_bundle(root, 'github', '100', Q)

    def test_plan_fragments_cannot_be_stale_or_links(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            path = plan_fixture(root)
            d.distribution_plan(path, '1.0.0', '20261202.1')
            for version, batch in [('2.0.0', '20261202.1'), ('1.0.0', '20261203.1')]:
                with self.assertRaises(ValueError):
                    d.distribution_plan(path, version, batch)
            fragment = root / '.changes/node-first-release.md'
            fragment.write_text('修改后片段')
            with self.assertRaises(ValueError):
                d.distribution_plan(path, '1.0.0')
            target = root / 'other.md'
            fragment.rename(target)
            fragment.symlink_to(target)
            with self.assertRaises(ValueError):
                d.distribution_plan(path, '1.0.0')

    def test_node_plan_selection_ignores_nonbatch_json_and_sorts_numeric_batches(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            releases = root / 'releases'; releases.mkdir()
            (releases / 'metadata.json').write_text('不应读取的非计划 JSON')
            (releases / '20261203.0.json').write_text('不应读取的非法批次')
            (releases / '20261203.01.json').write_text('不应读取的非法批次')
            for batch, status, required, version in [('20261203.2', 'planned', True, '1.0.0'),
                                                       ('20261203.10', 'planned', True, '1.0.0'),
                                                       ('20261203.11', 'draft', True, '1.0.0'),
                                                       ('20261203.12', 'planned', False, '1.0.0'),
                                                       ('20261203.13', 'planned', True, '2.0.0')]:
                d.write_json(releases / (batch + '.json'), {'batchId': batch, 'status': status,
                             'packages': [{'unit': 'js-sdk', 'version': version, 'publishRequired': required}]})
            with patch.object(d, 'ROOT', root):
                self.assertEqual(d.node_plan_path('1.0.0'), releases / '20261203.10.json')
                self.assertEqual(d.node_plan_path('1.0.0', '20261203.2'), releases / '20261203.2.json')
                for version, batch in [('1.0.0', '20261203.11'), ('1.0.0', '20261203.12'), ('3.0.0', None)]:
                    with self.assertRaises(ValueError): d.node_plan_path(version, batch)

    def test_prepare_anpm_preserves_source_and_rejects_stale_output(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            plan = plan_fixture(root)
            source_fixture(root / 'source', 'aone', S)
            compiler = root / 'packages/js-sdk/node_modules/typescript/bin/tsc'
            compiler.parent.mkdir(parents=True)
            compiler.write_text('离线编译器替身')
            args = SimpleNamespace(branch='master', trigger='PIPELINE_RUN', mode='preview', commit=S,
                                   source=root / 'source', run_id='100', plan=plan, batch='20261202.1',
                                   expected_source_sha='', version='', output=root / 'derived', audit=root / 'audit.json')
            def git(*items):
                return {('rev-parse', 'HEAD'): S, ('status', '--porcelain', '--untracked-files=no'): '',
                        ('show', '-s', '--format=%ct', S): '123', ('rev-parse', S + '^{tree}'): TREE}[items]
            def npm_package(unit, stage, output, start, commit, actual_compiler):
                self.assertEqual(actual_compiler, compiler)
                files = {str(path.relative_to(stage)): path.read_bytes() for path in stage.rglob('*') if path.is_file()}
                archive = output / 'internal-actual.tgz'
                archive.write_bytes(pack(files))
                return archive, d.INTERNAL_NAME, d.metadata(files)['version']
            env = {'AONE_ADMISSION_STATUSES': json.dumps({name: 'SUCCESS' for name in d.AONE_CHECKS}),
                   'AONE_PIPELINE_URL': 'https://code.alibaba-inc.com/ytz/wuying-sdk/ci/pipelines/1/runs/100'}
            before = d.file_index({str(path.relative_to(root / 'source')): path.read_bytes() for path in (root / 'source').iterdir()})
            with patch.dict(os.environ, env, clear=True), patch.object(d, 'ROOT', root), \
                    patch.object(d, 'git', side_effect=git), patch.object(d, 'command') as commands, \
                    patch.object(d.artifacts, 'npm_package', side_effect=npm_package) as consumer:
                d.prepare_anpm(args)
                value = d.read_json(args.audit)
                self.assertEqual(value['version'], d.preview_version('1.0.0', 123, S))
                self.assertEqual(value['sourceRunUrl'], env['AONE_PIPELINE_URL'])
                self.assertEqual(value['status'], 'prepared')
                self.assertEqual(value['candidateFiles'], d.file_index(d.derive_internal(package_files(), value['version'], 'next')))
                self.assertIn(['git', 'merge-base', '--is-ancestor', S, 'FETCH_HEAD'], [call.args[0] for call in commands.call_args_list])
                with self.assertRaises(ValueError):
                    d.prepare_anpm(args)
                self.assertEqual(consumer.call_count, 1)
                args.output, args.mode, args.trigger = root / 'stable', 'stable', 'MANUAL'
                with self.assertRaises(ValueError):
                    d.prepare_anpm(args)
                args.expected_source_sha, args.version = S, '1.0.0'
                d.prepare_anpm(args)
                self.assertEqual(d.read_json(args.audit)['tag'], 'latest')
                args.output, args.commit = root / 'bad-source', P
                with self.assertRaises(ValueError):
                    d.prepare_anpm(args)
            after = d.file_index({str(path.relative_to(root / 'source')): path.read_bytes() for path in (root / 'source').iterdir()})
            self.assertEqual(before, after)

    def test_internal_execute_always_blocked_and_failure_audit_redacted(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            data = pack(d.derive_internal(package_files(), '1.0.0', 'latest'))
            (root / 'actual.tgz').write_bytes(data)
            path = root / 'audit.json'
            value = dict(audit(data, internal=True), internalCommit=S)
            d.write_json(path, value)
            args = SimpleNamespace(source=root, audit=path, commit=S, branch='master', execute=False, approved=False)
            with patch.dict(os.environ, {}, clear=True), patch.object(d, 'git', return_value=S), patch.object(d, 'command') as command:
                d.publish_anpm(args)
                self.assertEqual(d.read_json(path)['status'], 'dry-run-passed')
                argv = ['distribution', 'publish-anpm', '--source', str(root), '--audit', str(path), '--commit', S,
                        '--branch', 'master', '--execute', '--approved']
                with patch.dict(os.environ, ANPM_PUBLISH_ENABLED='true'), patch.object(d.sys, 'argv', argv), self.assertRaisesRegex(ValueError, d.BLOCKED_AUTH):
                    d.main()
                self.assertEqual(d.read_json(path)['status'], 'blocked-authentication')
                self.assertEqual(d.read_json(path)['failureStage'], 'publish-anpm')
                command.assert_not_called()

    def test_npm_auth_approval_and_fresh_gate(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            plan = plan_fixture(root)
            source = root / 'source'
            data = source_fixture(source)
            mapping = d.github_gate(FakeGitHub(), Q, '100')
            value = dict(audit(data), **mapping, batchId='20261202.1', planSha256=d.artifacts.sha(plan), releaseId=7)
            path = root / 'audit.json'
            args = SimpleNamespace(source=source, audit=path, commit=Q, branch='main', execute=True, approved=True, plan=plan)
            registry = FakeRegistry(data)
            env = {'GITHUB_REPOSITORY': d.REPOSITORY, 'NPM_PUBLISH_ENABLED': 'true'}
            with patch.dict(os.environ, env, clear=True), patch.object(d, 'git', side_effect=lambda *items: '' if items[0] == 'status' else Q), \
                    patch.object(d, 'github_gate', return_value=mapping), patch.object(d, 'release_draft', return_value={'id': 7, 'draft': True}), \
                    patch.object(d, 'command', return_value=b'11.5.2'), patch.object(d, 'GitHub', return_value=FakeGitHub()), \
                    patch.object(d, 'Registry', return_value=registry):
                d.write_json(path, value)
                with self.assertRaises(ValueError):
                    d.publish_npm(args)
                self.assertEqual(registry.calls, 0)
                with patch.dict(os.environ, ACTIONS_ID_TOKEN_REQUEST_URL='https://fixture', ACTIONS_ID_TOKEN_REQUEST_TOKEN='synthetic'):
                    with patch.dict(os.environ, NODE_AUTH_TOKEN='synthetic'):
                        with self.assertRaises(ValueError):
                            d.publish_npm(args)
                    args.approved = False
                    with self.assertRaises(ValueError):
                        d.publish_npm(args)
                    args.approved = True
                    for changed in [dict(mapping, artifactId=98), dict(mapping, sourceRunAttempt=2)]:
                        with patch.object(d, 'github_gate', return_value=changed), self.assertRaises(ValueError):
                            d.publish_npm(args)
                    d.publish_npm(args)
                    self.assertEqual(d.read_json(path)['status'], 'verified')
                    self.assertEqual(registry.calls, 1)
                args.execute = False
                d.publish_npm(args)
                self.assertEqual(d.read_json(path)['status'], 'dry-run-passed')

    def test_remote_consumer_without_write_identity(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            data = source_fixture(root)
            value = dict(audit(data), publicCommit=Q, status='verified', remoteSha256=d.digest(data))
            path = root / 'audit.json'
            d.write_json(path, value)
            args = SimpleNamespace(source=root, audit=path, commit=Q, branch='main')
            registry = FakeRegistry(data, existing=True)
            with patch.dict(os.environ, {}, clear=True), patch.object(d, 'Registry', return_value=registry), patch.object(d.artifacts, 'npm_consumer') as consumer:
                with patch.dict(os.environ, NODE_AUTH_TOKEN='synthetic'), self.assertRaises(ValueError):
                    d.verify_remote_npm(args)
                consumer.assert_not_called()
                d.verify_remote_npm(args)
                self.assertEqual(d.read_json(path)['remoteConsumer'], 'passed')
                self.assertEqual(consumer.call_args.args[2]['name'], d.PUBLIC_NAME)

    def test_release_timeout_readback_and_safe_rerun(self):
        for applied in (False, True):
            with self.subTest(applied=applied), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                plan = plan_fixture(root)
                source = root / 'source'
                data = source_fixture(source)
                mapping = d.github_gate(FakeGitHub(), Q, '100')
                value = dict(audit(data), **mapping, batchId='20261202.1', planSha256=d.artifacts.sha(plan), releaseId=7,
                             status='verified-consumer', remoteConsumer='passed')
                path = root / 'audit.json'
                d.write_json(path, value)
                args = SimpleNamespace(source=source, audit=path, commit=Q, branch='main', execute=True, approved=True, plan=plan)
                actual = {'id': 7, 'draft': True, 'prerelease': False, 'html_url': 'https://github.com/fixture/release'}
                def write(*items):
                    if applied:
                        actual['draft'] = False
                    raise TimeoutError('合成敏感响应，不得保存')
                api = SimpleNamespace(get=lambda path: dict(actual))
                with patch.dict(os.environ, {'GITHUB_REPOSITORY': d.REPOSITORY, 'NPM_PUBLISH_ENABLED': 'true'}, clear=True), \
                        patch.object(d, 'git', return_value=Q), patch.object(d, 'GitHub', return_value=api), patch.object(d, 'production_gate'), \
                        patch.object(d, 'github_gate', return_value=mapping), patch.object(d, 'Registry', return_value=FakeRegistry(data, existing=True)), \
                        patch.object(d, 'release_draft', side_effect=lambda *items, **kwargs: dict(actual)), patch.object(d, 'command', side_effect=write) as command:
                    if applied:
                        d.finish_release(args)
                        self.assertEqual(d.read_json(path)['status'], 'npm-and-release-verified')
                        d.write_json(path, value)
                        d.finish_release(args)
                    else:
                        with self.assertRaises(ValueError):
                            d.finish_release(args)
                        self.assertEqual(d.read_json(path)['status'], 'release-requested')
                    self.assertEqual(command.call_count, 1)
                    self.assertNotIn('合成敏感响应', path.read_text())

    def test_release_tag_and_exact_three_asset_bytes(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source_fixture(root)
            files = ['actual.tgz', 'manifest.tsv', 'SHA256SUMS']
            api = FakeGitHub()
            release = {'id': 7, 'draft': True, 'prerelease': False, 'name': 'Wuying Node.js SDK 1.0.0',
                       'tag_name': 'js/v1.0.0',
                       'assets': [{'id': index, 'name': name} for index, name in enumerate(files)]}
            api.lists['releases'] = [release]
            api.objects['git/ref/tags/js/v1.0.0'] = {'object': {'type': 'tag', 'sha': P}}
            api.objects['git/tags/' + P] = {'object': {'type': 'commit', 'sha': Q}}
            api.download_release_asset = lambda asset_id: (root / files[asset_id]).read_bytes()
            d.release_draft(api, '1.0.0', Q, root, files)
            api.objects['git/tags/' + P]['object']['sha'] = B
            with self.assertRaises(ValueError):
                d.release_draft(api, '1.0.0', Q, root, files)
            api.objects['git/tags/' + P]['object']['sha'] = Q
            api.lists['releases'].append(copy.deepcopy(release))
            with self.assertRaises(ValueError):
                d.release_draft(api, '1.0.0', Q, root, files)
            api.lists['releases'].pop()
            release['assets'].append({'id': 4, 'name': 'extra.tgz'})
            with self.assertRaises(ValueError):
                d.release_draft(api, '1.0.0', Q, root, files)

    def test_publish_command_exact_archive_no_rebuild(self):
        with patch.object(d, "command") as command:
            d.Registry(d.PUBLIC_REGISTRY).publish(Path("/tmp/actual-name.tgz"))
            args, cwd = command.call_args.args
            self.assertIn("./actual-name.tgz", args)
            self.assertIn("--ignore-scripts", args)
            self.assertEqual(cwd, Path("/tmp"))
            self.assertIn("--access", args)
            self.assertNotIn("install", args)


if __name__ == "__main__":
    unittest.main()
