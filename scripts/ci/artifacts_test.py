#!/usr/bin/env python3
"""包与流水线归档契约离线测试；不需要云身份，不访问网络。"""
import csv
import glob
import importlib.util
import io
import json
import os
import re
import subprocess
import shutil
import tarfile
import tempfile
import time
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import package_artifacts as pkg
import cicd_v2 as ci

COMMIT = "a" * 40
FAILURE_ONLY = "${{failure() && !cancelled()}}"
LEGACY_AONE = pkg.ROOT / "docs/archive/cicd/legacy-aoneci"


def aone_entry(name):
    return LEGACY_AONE / name if name in {"pipeline-ci.yml", "bootstrap-github.yml"} else pkg.ROOT / ".aoneci" / name


def validate_aone_retention(text):
    # 官方 upload-artifact@1.1.4 的运行时枚举；strict YAML lint 不校验此约束。
    for value in re.findall(r"(?m)^ +retention-days: ([^\n]+)$", text):
        if value.strip() not in ('1', '7', '30', '60', '90'):
            raise ValueError('Aone 托管制品保留期不受支持：' + value)


def artifact_steps(text, component="upload-artifact@1.1.4"):
    # 提取本仓上传/下载步骤的标量参数；完整 YAML 语法仍交由 a1 lint 验证。
    result = []
    for match in re.finditer(r"(?m)^([ ]*)- (?:name|uses|id):[^\n]*\n((?:\1  [^\n]*\n|\n)*)", text):
        body = match.group(0)
        if "uses: " + component not in body:
            continue
        fields = dict(re.findall(r"(?m)^ +(name|when|retention-days|if-no-files-found|workspace|path): (.+)$", body))
        result.append({"name": fields["name"].strip('"'), "when": fields.get("when"),
                       "days": int(fields.get("retention-days", 30)), "missing": fields.get("if-no-files-found", "warn"),
                       "workspace": fields.get("workspace", "").strip('"'), "path": fields["path"].strip('"'),
                       "body": body})
    return result


def artifact_zip(upload, source):
    # 使用官方组件的 workspace + glob 相对路径语义，离线生成真正的 ZIP。
    workspace = Path(upload["workspace"].replace("$AONE_CI_SOURCE", str(source)))
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for relative in sorted(glob.glob(upload["path"], root_dir=workspace, recursive=True)):
            file = workspace / relative
            if file.is_file():
                archive.write(file, file.relative_to(workspace).as_posix())
    return buffer.getvalue()


def extract_artifact(data, destination):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        archive.extractall(destination)


def candidate(path, unit="node", runtime="-", run_id="100", payload=b"package fixture"):
    path.mkdir(parents=True, exist_ok=True)
    name = "candidate.tgz" if unit in ("node", "cli") else "candidate.tar.gz"
    (path / name).write_bytes(payload)
    row = ["1", unit, runtime, "fixture", "1.0.0", COMMIT, "-", "aone", run_id, "linux", "x86_64",
           "passed", name, str((path / name).stat().st_size), pkg.sha(path / name)]
    with (path / "manifest.tsv").open("w", newline="") as stream:
        writer = csv.writer(stream, delimiter="\t", lineterminator="\n")
        writer.writerow(pkg.COLUMNS)
        writer.writerow(row)
    pkg.checksums(path, [name, "manifest.tsv"])
    return path


class ArtifactsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="wuying-ci-test-")
        self.root = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def test_only_active_yaml_entries_are_visible(self):
        expected = {
            "ci-change.yml", "ci-certify.yml", "promote-github.yml", "import-github-pr.yml",
            "publish-node-anpm.yml", "toolchain-sync.yml",
            "promotion-admission.yml", "request-github-promotion.yml",
        }
        actual = {path.name for path in (pkg.ROOT / ".aoneci").glob("*.yml")}
        self.assertEqual(actual, expected)
        self.assertEqual(
            {path.name for path in LEGACY_AONE.glob("*.yml")},
            {"pipeline-ci.yml", "security-scan.yml", "bootstrap-github.yml", "promote-github-v2.yml",
             "release-plan-v2.yml", "result-archive-v2.yml", "toolchain-acceptance.yml"},
        )

    def test_valid_units_and_invalid_paths(self):
        for value in ("../node", "node/go", "", "$(echo nope)", "a\nb"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                pkg.token(value)
        for unit, runtime in (("python", "-"), ("node", "8"), ("java", "17")):
            with self.subTest(unit=unit), self.assertRaises(ValueError):
                pkg.slot(unit, runtime)
        self.assertEqual(pkg.slot("java", "8"), "java-runtime-8")

    def test_internal_mapping_from_real_shallow_merge_checkout(self):
        source = self.root / 'provenance-source'
        source.mkdir()
        env = dict(os.environ, GIT_AUTHOR_NAME='Fixture', GIT_AUTHOR_EMAIL='fixture@example.invalid',
                   GIT_COMMITTER_NAME='Fixture', GIT_COMMITTER_EMAIL='fixture@example.invalid')

        def git(*args, data=None):
            return subprocess.check_output(['git', '-C', str(source), *args], input=data, env=env).decode().strip()

        git('init', '-q')
        tree = git('mktree', data=b'')
        base = git('commit-tree', tree, '-m', 'base')
        snapshot = git('commit-tree', tree, '-p', base, '-m', 'Internal-Commit: ' + COMMIT)
        merged = git('commit-tree', tree, '-p', base, '-p', snapshot, '-m', 'Merge pull request #7')
        git('update-ref', 'refs/heads/main', merged)
        for depth in (1, 2, 3):
            clone = self.root / ('depth-' + str(depth))
            subprocess.run(['git', 'clone', '-q', '--depth', str(depth), '--branch', 'main',
                            source.as_uri(), str(clone)], check=True, env=env)
            with self.subTest(depth=depth), patch.object(pkg, 'ROOT', clone):
                if depth == 2:
                    with self.assertRaisesRegex(ValueError, '公开合并提交与来源快照不一致'):
                        pkg.internal_commit()
                else:
                    self.assertEqual(pkg.internal_commit(), COMMIT if depth == 3 else '-')

    def test_internal_mapping_from_snapshot_or_plain_commit(self):
        base, snapshot, tree = ('b' * 40, 'c' * 40, 'd' * 40)
        values = {
            ('log', '-1', '--format=%B'): 'Merge pull request #7',
            ('show', '-s', '--format=%P', 'HEAD'): base + ' ' + snapshot,
            ('log', '-1', '--format=%B', snapshot): 'Internal-Commit: ' + COMMIT,
            ('show', '-s', '--format=%P', snapshot): base,
            ('rev-parse', snapshot + '^{tree}'): tree,
            ('rev-parse', 'HEAD^{tree}'): tree,
        }
        with patch.object(pkg, 'git', side_effect=lambda *items: values[items]):
            self.assertEqual(pkg.internal_commit(), COMMIT)
            values[('rev-parse', 'HEAD^{tree}')] = base
            with self.assertRaises(ValueError):
                pkg.internal_commit()
            values[('log', '-1', '--format=%B')] = 'Internal-Commit: ' + COMMIT
            self.assertEqual(pkg.internal_commit(), COMMIT)
            values[('log', '-1', '--format=%B')] += '\nInternal-Commit: ' + COMMIT
            with self.assertRaises(ValueError):
                pkg.internal_commit()
            values[('log', '-1', '--format=%B')] = '普通提交'
            values[('show', '-s', '--format=%P', 'HEAD')] = base
            self.assertEqual(pkg.internal_commit(), '-')

    def test_checksums_and_source(self):
        path = candidate(self.root / "node")
        row = pkg.verify_directory(path, "node", "-", "aone", "100", COMMIT)
        self.assertEqual(row["consumer"], "passed")
        for key, value in (("unit", "go"), ("platform", "github"), ("run_id", "101"), ("commit", "b" * 40)):
            args = {"unit": "node", "runtime": "-", "ci_platform": "aone", "run_id": "100", "commit": COMMIT}
            args["ci_platform" if key == "platform" else key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                pkg.verify_directory(path, **args)
        (path / row["file"]).write_bytes(b"tampered")
        with self.assertRaises(ValueError):
            pkg.verify_directory(path, "node", "-", "aone", "100", COMMIT)

    def test_empty_and_extra_output(self):
        path = candidate(self.root / "node")
        (path / "old.tgz").write_bytes(b"stale")
        with self.assertRaises(ValueError):
            pkg.verify_directory(path, "node", "-", "aone", "100", COMMIT)
        (path / "old.tgz").unlink()
        (path / "candidate.tgz").write_bytes(b"")
        with self.assertRaises(ValueError):
            pkg.verify_directory(path, "node", "-", "aone", "100", COMMIT)

    def test_stale_and_symlink(self):
        file = self.root / "index.mjs"
        file.write_bytes(b"built")
        with self.assertRaises(ValueError):
            pkg.fresh(file, time.time() + 10)
        link = self.root / "link"
        link.symlink_to(file)
        with self.assertRaises(ValueError):
            pkg.fresh(link, 0)

    def test_tar_traversal_and_links(self):
        for name, link in (("../escape", False), ("/escape", False), ("package/link", True), ("package/.git/config", False)):
            archive = self.root / "bad.tgz"
            with tarfile.open(archive, "w:gz") as target:
                info = tarfile.TarInfo(name)
                if link:
                    info.type = tarfile.SYMTYPE
                    info.linkname = "/escape"
                    target.addfile(info)
                else:
                    info.size = 1
                    target.addfile(info, io.BytesIO(b"x"))
            with self.subTest(name=name), self.assertRaises(ValueError):
                pkg.safe_tar(archive, self.root / "extract")

    def test_run_reports_stderr_tail(self):
        # 失败的命令必须带回 stderr 末尾，否则 CI 只能看到“命令失败”而无从定位。
        with self.assertRaises(ValueError) as caught:
            pkg.run(["bash", "-c", "echo boom >&2; exit 3"], self.root)
        self.assertIn("boom", str(caught.exception))

    def test_node_headers_root_falls_back_to_active_node_toolchain(self):
        configured = self.root / "configured"
        fallback = self.root / "fallback"
        for prefix in (configured, fallback):
            (prefix / "include/node").mkdir(parents=True)
            (prefix / "include/node/common.gypi").write_text("fixture")
        (fallback / "bin").mkdir()
        node = fallback / "bin/node"
        node.write_text("#!/bin/sh\n")
        node.chmod(0o755)
        env = {"npm_config_nodedir": str(configured), "PATH": str(fallback / "bin")}
        self.assertEqual(pkg.node_headers_root(env), configured)
        env.pop("npm_config_nodedir")
        self.assertEqual(pkg.node_headers_root(env), fallback)
        (fallback / "include/node/common.gypi").unlink()
        with self.assertRaises(ValueError):
            pkg.node_headers_root(env)

    def test_java_consumer_uses_real_entry_class(self):
        # 示例必须引用真实公开入口，否则消费者验证会在 javac 阶段恒失败。
        entry = pkg.ROOT / "packages/java-sdk/src/main/java/com/aliyun/wuying/sdk/WuyingClient.java"
        self.assertIn("public final class WuyingClient", entry.read_text())
        source = (pkg.ROOT / "scripts/ci/package_artifacts.py").read_text()
        self.assertIn("com.aliyun.wuying.sdk.WuyingClient", source)

    def test_java_consumer_command_contract_without_jdk(self):
        # 只验证命令编排与包完整性，替身不能作为双 JDK 运行通过的证据。
        package = self.root / "java-sdk"
        (package / "target").mkdir(parents=True)
        (package / "pom.xml").write_text('<project xmlns="http://maven.apache.org/POM/4.0.0">'
                                         '<groupId>fixture</groupId><artifactId>sdk</artifactId><version>1</version></project>')
        for suffix in (".jar", "-sources.jar", "-javadoc.jar"):
            (package / "target" / ("sdk-1" + suffix)).write_bytes(b"jar fixture")
        jdk = self.root / "jdk11"
        jdk.mkdir()
        output = self.root / "output"
        output.mkdir()
        calls = []

        def fake_run(args, cwd, env=None):
            args = [str(arg) for arg in args]
            calls.append((args, cwd, env))
            if "org.apache.maven.plugins:maven-dependency-plugin:3.8.1:build-classpath" in args:
                (cwd / "classpath.txt").write_text(str(cwd / "m2/fixture.jar"))
            return ""

        with patch.dict(os.environ, WY_JDK11_HOME=str(jdk)), \
                patch.object(pkg.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "javac 11.0.1", "")), \
                patch.object(pkg, "run", side_effect=fake_run), patch.object(pkg, "git", return_value=COMMIT):
            archive, name, version = pkg.java_package(package, output, 0, "11")
        self.assertEqual((name, version), ("fixture:sdk", "1"))
        maven_calls = [call for call in calls if call[0][0] == "bash"]
        self.assertEqual(len(maven_calls), 4)
        for args, cwd, env in maven_calls:
            self.assertNotEqual(cwd, package)
            self.assertEqual(args[args.index("--settings") + 1], str(package / ".mvn/settings.xml"))
            self.assertIn("--strict-checksums", args)
            self.assertIn("-Dmaven.repo.local=" + str(cwd / "m2"), args)
            self.assertEqual(env["JAVA_HOME"], str(jdk))
        extracted = self.root / "extracted"
        pkg.safe_tar(archive, extracted)
        names = {path.name for path in extracted.iterdir()}
        self.assertEqual(names, {"sdk-1.jar", "sdk-1-sources.jar", "sdk-1-javadoc.jar", "pom.xml", "manifest.tsv", "SHA256SUMS"})
        expected = "".join(pkg.sha(extracted / name) + "  " + name + "\n" for name in sorted(names - {"SHA256SUMS"}))
        self.assertEqual((extracted / "SHA256SUMS").read_text(), expected)

    def test_yaml_language_isolation(self):
        text = aone_entry("pipeline-ci.yml").read_text()
        ids = re.findall(r"^  ([a-z][a-z0-9-]+):$", text.split("jobs:\n", 1)[1], re.M)
        self.assertEqual(len(ids), 13)
        self.assertFalse(any("oss" in item for item in ids))
        self.assertNotIn("oss_distribution_enabled", text)
        gate = text.split("  admission-gate:\n", 1)[1]
        needs = re.findall(r"^      - (\S+)$", gate, re.M)
        self.assertEqual(len(needs), 12)
        self.assertIn("fast-fail: false", text)
        # 下载入口是语言任务内的平台制品；交付包保留 30 天，失败日志另存 7 天。
        packages = {"node-sdk-check": "name: node-sdk-package",
                    "cli-check": "name: cli-package",
                    "java-sdk-check": "name: java-sdk-jar-runtime-8",
                    "java-sdk-check-11": "name: java-sdk-jar-runtime-11",
                    "go-sdk-check": "name: go-sdk-source"}
        for job, name in packages.items():
            job_text = (pkg.ROOT / ".aoneci/include/jobs" / (job + ".yaml")).read_text()
            tail = job_text[job_text.index(name):].split("if-no-files-found", 1)[0]
            self.assertIn("retention-days: 30", tail)
            self.assertEqual(job_text.count("retention-days: 30"), 3 if job == 'go-sdk-check' else 1)
            self.assertIn("if-no-files-found: error", job_text)
            self.assertNotIn("oss-bucket", job_text)
            self.assertNotIn("OSS_ACCESS_KEY", job_text)
        # GitHub 工作流不接入平台制品以外的存储，保留期保持原值。
        for file in (pkg.ROOT / ".github/workflows").glob("*.yml"):
            content = file.read_text()
            self.assertNotIn("OSS_ACCESS_KEY", content)
            self.assertNotIn("retention-days: 30", content)
        for file in list((pkg.ROOT / ".aoneci").rglob("*.y*ml")) + list(LEGACY_AONE.rglob("*.y*ml")):
            content = file.read_text()
            self.assertNotIn("upload-oss", content)
            self.assertNotIn("oss-distribute", content)

    def test_all_aone_retention_values_match_official_runtime_choices(self):
        files = list((pkg.ROOT / '.aoneci').rglob('*.y*ml')) + list(LEGACY_AONE.rglob('*.y*ml'))
        for file in sorted(files):
            with self.subTest(file=file.relative_to(pkg.ROOT)):
                validate_aone_retention(file.read_text())
        for days in ('1', '7', '30', '60', '90'):
            validate_aone_retention('  retention-days: ' + days + '\n')
        for days in ('0', '91', '365', 'true', '"90"', '${{params.days}}'):
            with self.subTest(days=days), self.assertRaisesRegex(ValueError, '保留期不受支持'):
                validate_aone_retention('  retention-days: ' + days + '\n')

    def test_aone_artifact_upload_policy(self):
        packages = {
            "node-sdk-check": ("node-sdk-package", "_output/ci-artifacts/node/**"),
            "cli-check": ("cli-package", "_output/ci-artifacts/cli/**"),
            "go-sdk-check": ("go-sdk-source", "_output/ci-artifacts/go/**"),
            "java-sdk-check": ("java-sdk-jar-runtime-8", "_output/ci-artifacts/java-runtime-8/**"),
            "java-sdk-check-11": ("java-sdk-jar-runtime-11", "_output/ci-artifacts/java-runtime-11/**"),
        }
        jobs = list(packages) + ["android-host-check", "local-contract-check", "docs-check",
                                 "docs-site-check", "changelog-check"]
        for job in jobs:
            with self.subTest(job=job):
                text = (pkg.ROOT / ".aoneci/include/jobs" / (job + ".yaml")).read_text()
                uploads = artifact_steps(text)
                # 防止提取器遗漏步骤后误判制品数量。
                self.assertEqual(len(uploads), text.count("uses: upload-artifact@"))
                self.assertEqual(len(uploads), 4 if job == 'go-sdk-check' else 2 if job in packages or job == 'docs-check' else 1)
                if job == 'go-sdk-check':
                    for upload, unit in zip(uploads[1:3], ('android', 'ios')):
                        self.assertEqual(upload['name'], unit + '-sdk-source')
                        self.assertIsNone(upload['when'])
                        self.assertEqual(upload['days'], 30)
                        self.assertEqual(upload['missing'], 'error')
                        self.assertEqual(upload['workspace'], '$AONE_CI_SOURCE/_output/ci-artifacts/' + unit)
                        self.assertEqual(upload['path'], '**')
                expected_log = (job + "-runtime-8" if job == "java-sdk-check"
                                else "java-sdk-check-runtime-11" if job == "java-sdk-check-11"
                                else job + "-logs")
                self.assertEqual(uploads[-1]["name"], expected_log)
                self.assertEqual(uploads[-1]["when"], FAILURE_ONLY)
                self.assertEqual(uploads[-1]["days"], 7)
                self.assertEqual(uploads[-1]["missing"], "error")
                log_path = (".ci-results/java-sdk-check-8/**" if job == "java-sdk-check"
                            else ".ci-results/java-sdk-check-11/**" if job == "java-sdk-check-11"
                            else ".ci-results/" + job + "/**")
                self.assertEqual(uploads[-1]["workspace"], "$AONE_CI_SOURCE/" + log_path.removesuffix('/**'))
                self.assertEqual(uploads[-1]["path"], '**')
                if job in packages:
                    name, path = packages[job]
                    self.assertEqual(uploads[0]["name"], name)
                    self.assertIsNone(uploads[0]["when"])
                    self.assertEqual(uploads[0]["days"], 30)
                    self.assertEqual(uploads[0]["missing"], "error")
                    self.assertEqual(uploads[0]["workspace"], "$AONE_CI_SOURCE/" + path.removesuffix('/**'))
                    self.assertEqual(uploads[0]["path"], '**')
                if job == 'docs-check':
                    self.assertEqual(uploads[0]['name'], 'whitespace-baseline')
                    self.assertEqual(uploads[0]['when'], "${{success() && pipeline.inst.triggerMode != 'PIPELINE_RUN'}}")
                    self.assertEqual(uploads[0]['days'], 7)
                    self.assertEqual(uploads[0]['missing'], 'error')
                    self.assertEqual(uploads[0]['workspace'], '$AONE_CI_SOURCE/.ci-results/docs-check')
                    self.assertEqual(uploads[0]['path'], 'whitespace-baseline.json')
                    self.assertIn('run-id: "${{pipeline.inst.parent?.id ?: \'\'}}"', text)
                    self.assertIn('--from-record .ci-results/whitespace-upstream/whitespace-baseline.json', text)
                    self.assertIn('--run-id "$WHITESPACE_PARENT_RUN_ID"', text)
                if job in {"java-sdk-check", "java-sdk-check-11"}:
                    self.assertNotIn("packages/java-sdk/target/", uploads[-1]["body"])
                if job == "cli-check":
                    self.assertIn("test -s packages/cli/src/sdk-build.json", text)

    def test_all_active_aone_uploads_use_payload_roots(self):
        count = 0
        for file in sorted((pkg.ROOT / '.aoneci').rglob('*.y*ml')):
            text = file.read_text()
            uploads = artifact_steps(text)
            self.assertEqual(len(uploads), text.count('uses: upload-artifact@'), str(file))
            for upload in uploads:
                with self.subTest(file=file.name, artifact=upload['name']):
                    self.assertRegex(upload['workspace'], r'^\$AONE_CI_SOURCE/(?:_output|\.ci-results)(?:/[a-zA-Z0-9._-]+)*$')
                    self.assertFalse(upload['path'].startswith(('_output/', '.ci-results/', '/')))
                    self.assertNotIn('..', upload['path'].split('/'))
                    self.assertNotIn('compress: false', upload['body'])
            count += len(uploads)
        self.assertGreater(count, 25)

    def test_sdk_zip_roots_round_trip_into_certification(self):
        source, downloaded = self.root / 'source', self.root / 'downloaded'
        uploads = {upload['name']: upload for file in (pkg.ROOT / '.aoneci/include/jobs').glob('*.yaml')
                   for upload in artifact_steps(file.read_text())}
        units = [('node', '-', 'node-sdk-package'), ('cli', '-', 'cli-package'),
                 ('go', '-', 'go-sdk-source'), ('android', '-', 'android-sdk-source'),
                 ('ios', '-', 'ios-sdk-source'), ('java', '8', 'java-sdk-jar-runtime-8'),
                 ('java', '11', 'java-sdk-jar-runtime-11')]
        for unit, runtime, name in units:
            with self.subTest(artifact=name):
                upload = uploads[name]
                directory = Path(upload['workspace'].replace('$AONE_CI_SOURCE', str(source)))
                candidate(directory, unit, runtime)
                data = artifact_zip(upload, source)
                with zipfile.ZipFile(io.BytesIO(data)) as archive:
                    self.assertEqual(set(archive.namelist()), {file.name for file in directory.iterdir()})
                target = downloaded / pkg.slot(unit, runtime)
                extract_artifact(data, target)
                pkg.verify_directory(target, unit, runtime, 'aone', '100', COMMIT)
        flat = ci.collect_artifacts(downloaded, COMMIT, '100')
        self.assertEqual(len(flat), 7)
        legacy = self.root / 'legacy'
        for directory in downloaded.iterdir():
            shutil.copytree(directory, legacy / directory.name / '_output/ci-artifacts' / directory.name)
        self.assertEqual(ci.collect_artifacts(legacy, COMMIT, '100'), flat)

    def test_anpm_downloads_preserve_original_candidate_and_audit(self):
        source, target = self.root / 'source', self.root / 'target'
        node_upload = artifact_steps((pkg.ROOT / '.aoneci/include/jobs/node-sdk-check.yaml').read_text())[0]
        prepare = (pkg.ROOT / '.aoneci/include/jobs/publish-node-anpm.yaml').read_text()
        candidate_upload = next(item for item in artifact_steps(prepare) if item['name'] == 'node-anpm-candidate')
        entry = (pkg.ROOT / '.aoneci/publish-node-anpm.yml').read_text()
        audit_upload = next(item for item in artifact_steps(entry) if item['name'] == 'node-anpm-publication-audit')
        original = candidate(source / '_output/ci-artifacts/node')
        derived = candidate(source / '_output/node-anpm-candidate', payload=b'derived package fixture')
        (derived / 'candidate.json').write_text(json.dumps({'status': 'prepared'}))
        original_zip, candidate_zip = artifact_zip(node_upload, source), artifact_zip(candidate_upload, source)
        (derived / 'candidate.json').write_text(json.dumps({'status': 'published'}))
        audit_zip = artifact_zip(audit_upload, source)
        with zipfile.ZipFile(io.BytesIO(audit_zip)) as archive:
            self.assertEqual(archive.namelist(), ['candidate.json'])
        archives = {'node-sdk-package': original_zip, 'node-anpm-candidate': candidate_zip,
                    'node-anpm-publication-audit': audit_zip}
        for download in artifact_steps(entry, 'download-artifact@0.1.7'):
            extract_artifact(archives[download['name']], target / download['path'])
        self.assertEqual((target / '_output/node-anpm-candidate/candidate.tgz').read_bytes(), (derived / 'candidate.tgz').read_bytes())
        self.assertEqual(json.loads((target / '_output/node-anpm-candidate/candidate.json').read_text()), {'status': 'published'})
        self.assertEqual((target / '_output/ci-artifacts/node/manifest.tsv').read_bytes(), (original / 'manifest.tsv').read_bytes())
        self.assertFalse((target / '_output/ci-artifacts/node/candidate.json').exists())

    def test_multi_version_logs_keep_distinct_payload_paths(self):
        source = self.root / 'source'
        upload = artifact_steps((pkg.ROOT / '.aoneci/include/jobs/node-sdk-compatibility.yaml').read_text())[0]
        expected = {}
        for version in ('22.12.0', '24.23.0'):
            name = f'node-sdk-compatibility-{version}/check.log'
            file = source / '.ci-results' / name
            file.parent.mkdir(parents=True)
            file.write_text(version)
            expected[name] = version.encode()
        with zipfile.ZipFile(io.BytesIO(artifact_zip(upload, source))) as archive:
            self.assertEqual({name: archive.read(name) for name in archive.namelist()}, expected)

    def test_single_file_metadata_archives_only_include_the_selected_file(self):
        for job, artifact, filename in [('impact-selection', 'ci-selection', 'selection.json'),
                                        ('docs-check', 'whitespace-baseline', 'whitespace-baseline.json')]:
            with self.subTest(artifact=artifact):
                upload = next(item for item in artifact_steps((pkg.ROOT / f'.aoneci/include/jobs/{job}.yaml').read_text())
                              if item['name'] == artifact)
                source = self.root / job
                directory = Path(upload['workspace'].replace('$AONE_CI_SOURCE', str(source)))
                directory.mkdir(parents=True)
                (directory / filename).write_text('{}')
                (directory / 'unrelated.json').write_text('{}')
                with zipfile.ZipFile(io.BytesIO(artifact_zip(upload, source))) as archive:
                    self.assertEqual(archive.namelist(), [filename])

    def test_master_certification_archive_keeps_certificate_and_checksum_at_payload_root(self):
        environment = os.environ.copy()
        if not shutil.which('sha256sum'):
            if not shutil.which('shasum'):
                self.skipTest('sha256sum or shasum is required for checksum verification')
            # macOS 自带 shasum；仅为离线测试提供等价的 sha256sum 命令名。
            binary = self.root / 'bin'
            binary.mkdir()
            checksum_command = binary / 'sha256sum'
            checksum_command.write_text('#!/bin/sh\nexec shasum -a 256 "$@"\n')
            checksum_command.chmod(0o755)
            environment['PATH'] = str(binary) + os.pathsep + environment['PATH']
        source, target = self.root / 'source', self.root / 'target'
        directory = source / '.ci-results/certification'
        directory.mkdir(parents=True)
        (directory / 'certification.json').write_text('{}')
        job = (pkg.ROOT / '.aoneci/include/jobs/certification.yaml').read_text()
        checksum = next(line.strip() for line in job.splitlines() if line.strip().startswith('(cd '))
        subprocess.run(['bash', '-ec', checksum], cwd=source, env=environment, check=True, capture_output=True)
        upload, = artifact_steps(job)
        promotion = aone_entry('promote-github.yml').read_text()
        plan = promotion.split('  promotion-plan:\n', 1)[1].split('  promotion-preflight:\n', 1)[0]
        download, = artifact_steps(plan, 'download-artifact@0.1.7')
        self.assertEqual(download['name'], upload['name'])
        destination = target / download['path']
        extract_artifact(artifact_zip(upload, source), destination)
        self.assertEqual({item.name for item in destination.iterdir()}, {'certification.json', 'SHA256SUMS'})
        self.assertEqual((destination / 'certification.json').read_bytes(), (directory / 'certification.json').read_bytes())
        subprocess.run(['sha256sum', '-c', 'SHA256SUMS'], cwd=destination, env=environment, check=True, capture_output=True)

    def test_promotion_plan_archive_keeps_verification_proof_at_payload_root(self):
        promotion = aone_entry('promote-github.yml').read_text()
        plan = promotion.split('  promotion-plan:\n', 1)[1].split('  promotion-preflight:\n', 1)[0]
        upload, = artifact_steps(plan)
        self.assertEqual(upload['name'], 'github-promotion-plan')
        self.assertEqual(upload['workspace'], '$AONE_CI_SOURCE/.ci-results/promotion-v2')
        self.assertEqual(upload['missing'], 'error')
        self.assertEqual(upload['days'], 90)
        self.assertIsNone(upload['when'])
        source, target = self.root / 'source', self.root / 'target'
        directory = source / '.ci-results/promotion-v2'
        directory.mkdir(parents=True)
        proof = {'schemaVersion': 1, 'valid': True, 'sha256': 'a' * 64,
                 'certification': {'pipeline': {'runId': '100'}, 'manualPromotion': COMMIT}}
        filename = 'certification-verification.json'
        (directory / filename).write_text(json.dumps(proof))
        extract_artifact(artifact_zip(upload, source), target)
        self.assertEqual({item.name for item in target.iterdir()}, {filename})
        self.assertEqual(json.loads((target / filename).read_text()), proof)

    def test_old_and_new_certification_baselines_resolve_uniquely(self):
        job = (pkg.ROOT / '.aoneci/include/jobs/certification.yaml').read_text()
        selection = next(line.strip() for line in job.splitlines() if 'mapfile -t baseline_files' in line)
        find = re.search(r'\(find ([^)]+)\)', selection).group(1).split()
        self.assertIn('test "${#baseline_files[@]}" -eq 1', job)
        for layout in ('certification.json', '.ci-results/certification/certification.json'):
            with self.subTest(layout=layout):
                root = self.root / ('flat' if layout == 'certification.json' else 'legacy')
                baseline = root / '.ci-results/baseline' / layout
                baseline.parent.mkdir(parents=True)
                baseline.write_text('{}')
                found = subprocess.check_output(['find', *find], cwd=root, text=True).splitlines()
                self.assertEqual(found, [str(baseline.relative_to(root))])
                duplicate = root / '.ci-results/baseline/duplicate/certification.json'
                duplicate.parent.mkdir()
                duplicate.write_text('{}')
                self.assertEqual(len(subprocess.check_output(['find', *find], cwd=root, text=True).splitlines()), 2)

    def test_admission_gate_keeps_commit_and_dependencies(self):
        gate = (pkg.ROOT / ".aoneci/include/jobs/admission-gate.yaml").read_text()
        self.assertIn('test "$actual" = "$EXPECTED_COMMIT"', gate)
        self.assertIn("EXPECTED_COMMIT: \"${{git.commitId}}\"", gate)
        self.assertIn("printf '准入提交：%s\\n' \"$actual\"", gate)
        self.assertNotIn(".ci-results/admission-gate", gate)
        self.assertNotIn("upload-artifact", gate)

    def test_aone_java_jobs_use_isolated_pods_and_shared_runner(self):
        java_8 = (pkg.ROOT / ".aoneci/include/jobs/java-sdk-check.yaml").read_text()
        java_11 = (pkg.ROOT / ".aoneci/include/jobs/java-sdk-check-11.yaml").read_text()
        runner = (pkg.ROOT / "scripts/ci/run-java-sdk-check.sh").read_text()
        self.assertIn('JAVA_SDK_RUNTIME: "8"', java_8)
        self.assertIn('JAVA_SDK_RUNTIME: "11"', java_11)
        self.assertNotIn("matrix:", java_8 + java_11)
        self.assertIn("run-java-sdk-check.sh", java_8)
        self.assertIn("run-java-sdk-check.sh", java_11)
        for reports in ("surefire", "failsafe"):
            self.assertIn("packages/java-sdk/target/" + reports + "-reports", runner)
        self.assertIn('cp -a "$source/." "$target/"', runner)
        expected = {"node-sdk-check", "go-sdk-check", "node-sdk-compatibility", "go-sdk-compatibility",
                    "java-sdk-check", "java-sdk-check-11", "cli-check", "android-host-check",
                    "local-contract-check", "docs-check", "docs-site-check", "changelog-check"}
        for entry in ("pipeline-ci.yml", "bootstrap-github.yml"):
            text = aone_entry(entry).read_text()
            section = text.split("  admission-gate:\n", 1)[1].split("    <<:", 1)[0]
            needs = re.findall(r"^      - (\S+)$", section, re.M)
            required = expected | ({"yy-sensitive-scan"} if entry != "pipeline-ci.yml" else set())
            self.assertEqual(set(needs), required)
            self.assertEqual(len(needs), len(required))
            if entry == "bootstrap-github.yml":
                self.assertNotRegex(text, r"(?m)^triggers:")
                self.assertIn("group: github-promotion", text)
                job = (pkg.ROOT / ".aoneci/include/jobs/bootstrap-github.yaml").read_text()
                self.assertIn("PROMOTION_DRY_RUN=true bash scripts/ci/bootstrap-github-docs.sh", job)
                self.assertIn('if [ "$EXECUTE_BOOTSTRAP" = "true" ]', job)
                self.assertIn("PROMOTION_DRY_RUN=false bash scripts/ci/bootstrap-github-docs.sh", job)
                self.assertNotIn("GITHUB_APP_PRIVATE_KEY", job.split('  - name: "经授权创建', 1)[0])
                self.assertNotIn("allow_initial_import", job)

    def test_promotion_evidence_precedes_credential_isolated_writer(self):
        promotion = aone_entry("promote-github.yml").read_text()
        self.assertNotRegex(promotion, r"(?m)^triggers:")
        self.assertEqual(re.findall(r'(?m)^  ([a-z-]+):$', promotion.split('\njobs:\n', 1)[1]),
                         ['promotion-plan', 'promotion-preflight', 'promote-github'])
        self.assertNotIn("approval-card", promotion)
        self.assertIn("needs: [promotion-plan]", promotion)
        writer = promotion.split("  promote-github:\n", 1)[1]
        self.assertIn("needs: [promotion-preflight]", writer)
        self.assertIn('EXECUTE_PROMOTION: "true"', writer)
        self.assertIn('ENABLE_AUTO_MERGE: "true"', writer)
        self.assertNotIn("secrets.", writer.split('      - name: "创建 Bot PR', 1)[0])
        preflight = (pkg.ROOT / ".aoneci/include/jobs/promote-github.yaml").read_text()
        self.assertNotIn("secrets.", preflight)
        self.assertIn('EXECUTE_PROMOTION: "false"', preflight)
        self.assertIn('ENABLE_AUTO_MERGE: "false"', preflight)
        self.assertIn("when: ${{always()}}", preflight)
        self.assertIn("retention-days: 90", writer)

    def test_node_publication_entry_contracts(self):
        entry = (pkg.ROOT / ".aoneci/publish-node-anpm.yml").read_text()
        self.assertNotRegex(entry, r"(?m)^triggers:")
        self.assertIn("cancel-in-progress: false", entry)
        self.assertNotRegex(entry, r"(?m)^ +target-branch:")
        self.assertNotRegex(entry, r"(?m)^  (push|merge_request|schedule):")
        self.assertIn("default: false", entry)
        self.assertIn("ANPM_PUBLISH_ENABLED", entry)
        self.assertNotIn("secrets.", entry.split('  publish-node-anpm:\n', 1)[0])
        self.assertIn('ANPM_AUTH_CONFIRMED:', entry)
        self.assertIn('ANPM_AUTH_CONFIG:', entry)
        prepare = (pkg.ROOT / ".aoneci/include/jobs/publish-node-anpm.yaml").read_text()
        self.assertIn("AONE_ADMISSION_STATUSES:", prepare)
        for job in ("node-sdk-check", "go-sdk-check", "node-sdk-compatibility", "go-sdk-compatibility",
                    "java-sdk-check", "cli-check", "android-host-check",
                    "local-contract-check", "docs-check", "docs-site-check", "changelog-check", "yy-sensitive-scan", "admission-gate"):
            self.assertIn("${{jobs." + job + ".status}}", prepare)
        self.assertIn("download-artifact@0.1.7", prepare)
        self.assertIn('run-id: "${{pipeline.inst.id}}"', prepare)
        self.assertNotIn('path: "."', prepare + entry)
        downloads = artifact_steps(prepare + entry, 'download-artifact@0.1.7')
        self.assertEqual(len(downloads), 5)
        for download in downloads:
            expected = '_output/ci-artifacts/node' if download['name'] == 'node-sdk-package' else '_output/node-anpm-candidate'
            self.assertEqual(download['path'], expected)
        self.assertIn("--audit _output/node-anpm-candidate/candidate.json", entry)
        self.assertNotIn("_output/node-anpm-audit", entry)
        self.assertNotIn("tnpm login", entry + prepare)
        self.assertNotIn("secrets.", prepare)
        self.assertNotIn("npm run build", prepare)
        section = entry.split("  publish-node-anpm:\n", 1)[1].split('  verify-node-anpm:\n', 1)[0]
        consumer_anpm = entry.split('  verify-node-anpm:\n', 1)[1]
        self.assertIn('when: ${{params.execute_publish}}', section.split("    steps:", 1)[0])
        self.assertIn('when: ${{params.execute_publish}}', consumer_anpm.split("    steps:", 1)[0])
        self.assertNotIn('secrets.', consumer_anpm)
        self.assertIn('verify-remote-anpm', consumer_anpm)
        self.assertNotIn("npm ci", section)
        self.assertNotIn("npm run", section)
        github = (pkg.ROOT / ".github/workflows/release.yml").read_text()
        self.assertIn("workflow_dispatch:", github)
        self.assertIn("workflow_run:", github)
        self.assertIn("workflows: [CI]", github)
        self.assertNotRegex(github.split("permissions:\n", 1)[0], r"(?m)^  (push|pull_request|release):")
        self.assertIn("github.event.workflow_run.conclusion == 'success'", github)
        self.assertIn('release-authorization.py detect --commit "$source_sha"', github)
        self.assertIn('if [ "$request_kind" = none ]; then', github)
        self.assertIn('print(json.load(sys.stdin)["batchId"])', github)
        self.assertIn("needs.resolve.outputs.has_release == 'true'", github)
        self.assertIn("environment: npm-production", github)
        self.assertIn("environment: release-production", github)
        self.assertIn("npm@11.5.2", github)
        self.assertIn("id-token: write", github)
        publish = github.split("  publish-node:\n", 1)[1].split("  consumer:\n", 1)[0]
        self.assertNotIn("npm ci", publish)
        self.assertNotIn("npm run build", publish)
        self.assertNotIn("npm_consumer", publish)
        self.assertNotIn("WUYING_NPM_INITIAL_TOKEN", github)
        consumer = github.split("  consumer:\n", 1)[1].split("  finish:\n", 1)[0]
        self.assertNotIn("secrets.", consumer)
        self.assertIn("batch-release.py verify-npm", consumer)
        self.assertIn("--node-audit .ci-results/batch-publication/node-audit.json", consumer)
        self.assertIn("--cli-audit .ci-results/batch-publication/cli-audit.json", consumer)
        self.assertIn("path: .ci-results/batch-publication/*-audit.json", consumer)
        self.assertNotIn("contents: write", publish)
        self.assertNotIn("--draft", github)
        self.assertNotIn("WUYING_ARCHIVE_GH_READ_TOKEN", github)
        scripts = re.findall(r"(?m)^        run: \|\n((?:          [^\n]*\n|\n)+)", github)
        self.assertEqual(len(scripts), github.count("        run: |"))
        for script in scripts:
            body = '\n'.join(line[10:] for line in script.splitlines())
            result = subprocess.run(['bash', '-n'], input=body, text=True, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)

        # 旧首发 workflow 已随 1.0.0 归档删除，活动配置不得再出现。
        self.assertFalse((pkg.ROOT / ".github/workflows/publish-node.yml").exists())

    def test_agent_import_boundaries(self):
        importing = (pkg.ROOT / '.aoneci/include/jobs/import-github-pr.yaml').read_text()
        preview, writer = importing.split('  - name: "授权执行后', 1)
        self.assertNotIn('secrets.', preview)
        self.assertIn('EXECUTE_IMPORT: "false"', preview)
        self.assertIn('when: ${{params.execute_import}}', writer)
        self.assertIn('when: ${{always()}}', writer)
        self.assertIn('retention-days: 90', writer)

    def test_mobile_source_delivery_and_rejection_of_links(self):
        import json
        root = self.root.resolve()
        (root / 'packages/go-sdk').mkdir(parents=True)
        (root / 'packages/go-sdk/VERSION').write_text('0.1.0\n')
        output = root / 'output'; output.mkdir()
        def source(link=False):
            data = io.BytesIO()
            with tarfile.open(fileobj=data, mode='w') as archive:
                for name in ('packages/go-sdk/go.mod', 'packages/go-sdk/go.sum',
                             'packages/android-sdk/README.md', 'packages/go-sdk/scripts/generate-mobile/main.go'):
                    member = tarfile.TarInfo(name); member.size = 1
                    archive.addfile(member, io.BytesIO(b'x'))
                if link:
                    member = tarfile.TarInfo('packages/go-sdk/unsafe'); member.type = tarfile.SYMTYPE; member.linkname = '/outside'
                    archive.addfile(member)
            return data.getvalue()
        with patch.object(pkg, 'ROOT', root), patch.object(pkg, 'git', return_value=''), \
             patch.object(pkg.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, source(), b'')):
            archive, name, version = pkg.mobile_source_package('android', output, COMMIT)
            self.assertEqual(version, '0.1.0')
            with tarfile.open(archive) as content:
                delivery = json.load(content.extractfile('SOURCE-DELIVERY.json'))
                self.assertFalse(delivery['nativeBinaryVerified'])
                self.assertEqual(delivery['commit'], COMMIT)
        with patch.object(pkg, 'ROOT', root), patch.object(pkg, 'git', return_value=''), \
             patch.object(pkg.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, source(True), b'')):
            with self.assertRaises(ValueError): pkg.mobile_source_package('android', output, COMMIT)

    def test_mobile_source_real_git_archive_and_incomplete_inputs(self):
        import json
        # 不替换 Git/subprocess：真实路径必须能被 git archive 解析。
        git_env = dict(os.environ, GIT_AUTHOR_NAME='fixture', GIT_AUTHOR_EMAIL='fixture@example.invalid',
                       GIT_COMMITTER_NAME='fixture', GIT_COMMITTER_EMAIL='fixture@example.invalid')
        required = ('packages/go-sdk/go.mod', 'packages/go-sdk/go.sum',
                    'packages/go-sdk/scripts/generate-mobile/main.go')
        for unit in ('android', 'ios'):
            for missing in (None, *required, 'platform'):
                with self.subTest(unit=unit, missing=missing):
                    root = self.root / (unit + '-' + str(missing).replace('/', '-'))
                    root.mkdir()
                    subprocess.run(['git', 'init', '-q', str(root)], check=True)
                    platform_file = 'packages/' + pkg.PACKAGES[unit] + '/README.md'
                    for name in (*required, platform_file):
                        if name == missing or (missing == 'platform' and name == platform_file):
                            continue
                        file = root / name
                        file.parent.mkdir(parents=True, exist_ok=True)
                        file.write_text('fixture\n')
                    version_file = root / 'packages/go-sdk/VERSION'
                    version_file.parent.mkdir(parents=True, exist_ok=True)
                    version_file.write_text('0.1.0\n')
                    subprocess.run(['git', 'add', 'packages'], cwd=root, check=True)
                    subprocess.run(['git', 'commit', '-qm', 'fixture'],
                                   cwd=root, env=git_env, check=True)
                    commit = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=root, text=True).strip()
                    output = root / 'output'
                    output.mkdir()
                    with patch.object(pkg, 'ROOT', root):
                        if missing:
                            with self.assertRaises((ValueError, subprocess.CalledProcessError)):
                                pkg.mobile_source_package(unit, output, commit)
                            continue
                        archive, name, version = pkg.mobile_source_package(unit, output, commit)
                    self.assertEqual((name, version), ('wuying-' + unit + '-sdk-source', '0.1.0'))
                    with tarfile.open(archive) as content:
                        files = {entry.name for entry in content if entry.isfile()}
                        self.assertTrue(set(required).issubset(files))
                        self.assertIn(platform_file, files)
                        self.assertFalse(any(file.startswith('scripts/generate-mobile/') for file in files))
                        delivery = json.load(content.extractfile('SOURCE-DELIVERY.json'))
                        self.assertEqual(delivery, {'schemaVersion': 1, 'version': '0.1.0', 'commit': commit,
                                                   'delivery': 'source-only-no-native-binary', 'nativeBinaryVerified': False})

    def test_go_artifact_checkout_retains_promotion_history(self):
        text = (pkg.ROOT / '.github/workflows/reusable-go.yml').read_text()
        self.assertRegex(text, r'uses: actions/checkout@[^\n]+\n +with:\n +fetch-depth: 3\n')

    def test_go_tidy_compatibility_contract(self):
        for file in ('.github/workflows/reusable-go.yml', '.aoneci/include/jobs/go-sdk-check.yaml',
                     '.aoneci/include/jobs/go-sdk-compatibility.yaml'):
            text = (pkg.ROOT / file).read_text()
            self.assertNotIn('go mod tidy -diff', text)
            self.assertRegex(text, r'go mod tidy\n +git diff --exit-code -- go.mod go.sum')

    def test_public_lock_and_workflow_policy_rejects_regressions(self):
        # 在隔离目录修改配置，不能改真实工作区来试错。
        import json
        root = self.root / 'policy'
        workflows = root / '.github/workflows'
        inputs = [file.relative_to(pkg.ROOT) for file in (pkg.ROOT / '.github/workflows').glob('*.y*ml')]
        inputs += [
            '.tool-versions', 'packages/js-sdk/package.json', 'packages/js-sdk/package-lock.json',
            'packages/cli/package-lock.json', 'scripts/ci/run-java-sdk-check.sh',
        ]
        inputs += [file.relative_to(pkg.ROOT) for file in (pkg.ROOT / '.aoneci').rglob('*.y*ml')]
        inputs += [file.relative_to(pkg.ROOT) for file in LEGACY_AONE.rglob('*.y*ml')]
        for file in inputs:
            target = root / file
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes((pkg.ROOT / file).read_bytes())
        lock = root / 'packages/js-sdk/package-lock.json'
        data = json.loads(lock.read_text())
        data['packages'].update({
            'node_modules/policy-fixture': {'resolved': 'https://registry.npmjs.org/fixture/-/fixture-1.tgz'},
            'node_modules/policy-local-fixture': {'resolved': 'file:../js-sdk'},
        })
        lock.write_text(json.dumps(data))
        script = str(pkg.ROOT / 'scripts/ci/check-github-actions.mjs')
        def run_policy():
            return subprocess.run(['node', script], cwd=root, capture_output=True, text=True)
        result = run_policy()
        self.assertEqual(result.returncode, 0, result.stderr)
        original_lock = lock.read_text()
        for bad in ('https://registry.anpm.alibaba-inc.com/fixture.tgz', 'http://registry.npmjs.org/fixture.tgz',
                    'https://registry.npmjs.org.example.invalid/fixture.tgz'):
            with self.subTest(registry=bad):
                lock.write_text(original_lock.replace('https://registry.npmjs.org/fixture/-/fixture-1.tgz', bad))
                result = run_policy()
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertIn('node_modules/policy-fixture: resolved must use the public npm HTTPS registry', result.stderr)
        lock.write_text(original_lock)
        for name, old, new, diagnostic in (
                ('security.yml', "'manual'", "'none'", 'Go CodeQL must use fixed Go'),
                ('security.yml', 'run: go build ./...', 'run: true', 'Go CodeQL must use fixed Go'),
                ('reusable-go.yml', 'go mod tidy\n', 'go mod tidy -diff\n', 'Go 1.22 requires tidy'),
                ('reusable-cli.yml', '--set-enabled powertools', '--set-enabled unavailable', 'require official powertools'),
                ('reusable-ios.yml', 'runs-on: macos-15', 'runs-on: macos-14', 'fixed macos-15 label')):
            with self.subTest(workflow=name, change=new):
                file = workflows / name
                original = file.read_text()
                self.assertIn(old, original)
                file.write_text(original.replace(old, new))
                result = run_policy()
                file.write_text(original)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertIn(diagnostic, result.stderr)

    def test_explicit_whitespace_baseline_and_crlf_policy(self):
        import json
        import check_whitespace as whitespace
        root = self.root / 'whitespace'
        root.mkdir()
        env = dict(os.environ, GIT_AUTHOR_NAME='fixture', GIT_AUTHOR_EMAIL='fixture@example.invalid',
                   GIT_COMMITTER_NAME='fixture', GIT_COMMITTER_EMAIL='fixture@example.invalid')
        def git(*args):
            return subprocess.check_output(['git', *args], cwd=root, env=env, stderr=subprocess.DEVNULL, text=True).strip()
        def commit():
            git('add', '--all')
            git('commit', '-qm', 'fixture')
            return git('rev-parse', 'HEAD')
        git('init', '-q')
        (root / '.gitattributes').write_text((pkg.ROOT / '.gitattributes').read_text())
        base = commit()
        (root / 'wrapper.cmd').write_bytes(b'@echo off\r\necho fixture\r\n')
        (root / 'README.md').write_text('保留硬换行\\\n下一行\n')
        head = commit()
        whitespace.check(root, base, head)
        record = root / 'upstream/whitespace-baseline.json'
        whitespace.write_record(root, record, base, head, '123')
        original = record.read_text()
        self.assertEqual(json.loads(original), {'schemaVersion': 1, 'baseSha': base, 'headSha': head, 'runId': '123'})
        self.assertEqual(whitespace.load_record(root, record, head, '123'), base)
        with self.assertRaisesRegex(ValueError, '来源或运行 ID'):
            whitespace.load_record(root, record, head, '124')
        with self.assertRaisesRegex(ValueError, '来源或运行 ID'):
            whitespace.load_record(root, record, base, '123')
        with self.assertRaisesRegex(ValueError, '无法读取'):
            whitespace.load_record(root, root / 'missing.json', head, '123')
        for value in ('', '0', '123/../other', 'not-a-run'):
            with self.subTest(run_id=value), self.assertRaises(ValueError):
                whitespace.load_record(root, record, head, value)
        for value in ('null', '[]', '{}', '{broken', original.replace(base, '0' * 40),
                      original.replace('"schemaVersion": 1', '"schemaVersion": 2'),
                      original.replace('"baseSha": "' + base + '"', '"baseSha": []')):
            record.write_text(value)
            with self.subTest(record=value), self.assertRaises(ValueError):
                whitespace.check(root, whitespace.load_record(root, record, head, '123'), head)
        record.write_text(original)
        for value in ('', '0' * 40, 'origin/master', 'a' * 40):
            with self.subTest(base=value), self.assertRaises(ValueError):
                whitespace.check(root, value, head)
        with self.assertRaisesRegex(ValueError, '祖先'):
            whitespace.check(root, head, base)
        for name, data in (('wrapper.cmd', b'echo fixture \r\n'), ('bad.ts', b'export const x = 1; \n'),
                           ('bad.md', b'bad \n'), ('eof.txt', b'line\n\n')):
            (root / name).write_bytes(data)
            bad = commit()
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, '空白错误'):
                whitespace.check(root, base, bad)
            rejected = root / 'rejected.json'
            with self.assertRaisesRegex(ValueError, '空白错误'):
                whitespace.write_record(root, rejected, base, bad, '123')
            self.assertFalse(rejected.exists())
        # 日常只检查指定祖先后的改动；首迁必须检查整个新导入的树。
        previous = git('rev-parse', 'HEAD')
        (root / 'clean.txt').write_text('clean\n')
        clean = commit()
        whitespace.check(root, previous, clean)
        with self.assertRaisesRegex(ValueError, '空白错误'):
            whitespace.check(root, base, clean, mode='import')

    def test_batch_preparation_and_publication_isolation(self):
        batch = (pkg.ROOT / '.github/workflows/release.yml').read_text()
        self.assertIn('workflow_dispatch:', batch)
        self.assertIn('workflow_run:', batch)
        self.assertIn('test "$(git rev-parse HEAD)" = "$source_sha"', batch)
        self.assertIn('needs.resolve.outputs.has_release', batch)
        self.assertIn('batch-public-acceptance', batch)
        self.assertNotIn('batch-release.py draft', batch)
        self.assertNotIn('inputs.execute', batch)
        publisher = batch.split('  publish-node:\n', 1)[1].split('  consumer:\n', 1)[0]
        self.assertNotIn('npm ci', publisher)
        consumer = batch.split('  consumer:\n', 1)[1].split('  finish:\n', 1)[0]
        self.assertNotIn('secrets.', consumer)
        self.assertNotIn('id-token: write', consumer)
        for file in ('release.yml',):
            content = (pkg.ROOT / '.github/workflows' / file).read_text()
            for script in re.findall(r'(?m)^        run: \|\n((?:          [^\n]*\n|\n)+)', content):
                body = '\n'.join(line[10:] for line in script.splitlines())
                result = subprocess.run(['bash', '-n'], input=body, text=True, capture_output=True)
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_node_consumer_uses_actual_package_name(self):
        source = (pkg.ROOT / "scripts/ci/package_artifacts.py").read_text()
        self.assertIn("json.dumps(metadata['name'])", source)
        self.assertIn("def npm_consumer", source)
        self.assertIn("compiler=None", source)
        self.assertIn('"--build-from-source", "--nodedir=" + str(node_prefix)', source)
        self.assertIn('shutil.which("node", path=env.get("PATH"))', source)
        self.assertIn('include/node/common.gypi', source)

    def test_anpm_local_include_expansion(self):
        spec = importlib.util.spec_from_file_location("expand", pkg.ROOT / "scripts/ci/expand-aone-includes.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        expanded = module.expand(pkg.ROOT / ".aoneci/publish-node-anpm.yml")
        self.assertNotIn("!include", expanded)
        self.assertNotIn("upload-oss", expanded)
        uploads = artifact_steps(expanded)
        audits = [item for item in uploads if item["when"] == "${{always()}}"]
        self.assertEqual({item["name"] for item in audits}, {"node-anpm-preparation-audit", "node-anpm-publication-audit", "node-anpm-consumer-audit"})
        self.assertTrue(all(item["days"] == 90 for item in audits))
        self.assertIn("node-anpm-candidate", {item["name"] for item in uploads})

    def test_local_include_expansion(self):
        spec = importlib.util.spec_from_file_location("expand", pkg.ROOT / "scripts/ci/expand-aone-includes.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        expected_packages = {"node-sdk-package", "cli-package", "go-sdk-source", "android-sdk-source", "ios-sdk-source",
                             "java-sdk-jar-runtime-8", "java-sdk-jar-runtime-11"}
        expected_logs = {job + "-logs" for job in ("node-sdk-check", "go-sdk-check", "cli-check",
                         "android-host-check", "local-contract-check", "docs-check", "docs-site-check",
                         "changelog-check")} | {"java-sdk-check-runtime-8", "java-sdk-check-runtime-11",
                         "node-sdk-compatibility-logs", "go-sdk-compatibility-1.22.12-logs"}
        promotion = module.expand(aone_entry("promote-github.yml"))
        self.assertNotIn("!include", promotion)
        promotion_uploads = artifact_steps(promotion)
        self.assertEqual(len(promotion_uploads), 3)
        self.assertEqual({item["name"] for item in promotion_uploads},
                         {"github-promotion-plan", "github-promotion-preflight-mapping", "github-promotion-mapping"})
        self.assertEqual(next(item for item in promotion_uploads if item["name"] == "github-promotion-plan")["days"], 90)
        self.assertTrue(all(item["days"] == 90 for item in promotion_uploads))
        self.assertTrue(all(item["when"] == "${{always()}}" for item in promotion_uploads
                            if item["name"] != "github-promotion-plan"))
        for entry in ("pipeline-ci.yml", "bootstrap-github.yml"):
            with self.subTest(entry=entry):
                expanded = module.expand(aone_entry(entry))
                self.assertNotIn("!include", expanded)
                self.assertNotIn("upload-oss", expanded)
                self.assertNotIn("oss-distribute", expanded)
                self.assertNotIn("node-sdk-dist", expanded)
                self.assertNotIn("cli-sdk-build-identity", expanded)
                self.assertNotIn("${{matrix.node}}", expanded)
                self.assertEqual(expanded.count('test "$(node --version)" = "v$NODE_COMPATIBILITY_VERSION"'), 2)
                for node in ('22.12.0', '24.23.0'):
                    self.assertIn(f'NODE_COMPATIBILITY_VERSION: "{node}"', expanded)
                uploads = artifact_steps(expanded)
                self.assertEqual(len(uploads), expanded.count("uses: upload-artifact@"))
                self.assertEqual(len(uploads), {"pipeline-ci.yml": 20, "bootstrap-github.yml": 21}[entry])
                baselines = [upload for upload in uploads if upload['name'] == 'whitespace-baseline']
                self.assertEqual(len(baselines), 1)
                self.assertEqual(baselines[0]['when'], "${{success() && pipeline.inst.triggerMode != 'PIPELINE_RUN'}}")
                self.assertEqual(baselines[0]['days'], 7)
                resolved = uploads
                packages = [upload for upload in resolved if upload["when"] is None
                            and upload["name"] != "github-promotion-plan"]
                logs = [upload for upload in resolved if upload["when"] == FAILURE_ONLY]
                self.assertEqual({upload["name"] for upload in packages}, expected_packages)
                self.assertEqual(len(packages), 7)
                self.assertEqual({upload["name"] for upload in logs}, expected_logs)
                self.assertEqual(len(logs), 12)
                node_logs = next(upload for upload in logs if upload['name'] == 'node-sdk-compatibility-logs')
                self.assertEqual(node_logs['workspace'], '$AONE_CI_SOURCE/.ci-results')
                self.assertEqual(node_logs['path'], 'node-sdk-compatibility-*/**')
                self.assertEqual(node_logs['days'], 7)
                audit = [upload for upload in resolved if upload["when"] not in (None, FAILURE_ONLY)
                         and upload['name'] != 'whitespace-baseline']
                if entry != "pipeline-ci.yml":
                    bootstrap = entry == "bootstrap-github.yml"
                    self.assertEqual({item['name'] for item in audit}, {'github-bootstrap-mapping'})
                    for item in audit:
                        self.assertEqual(item['when'], '${{always()}}')
                        self.assertEqual(item['days'], 90)
                        self.assertEqual(item['workspace'], '$AONE_CI_SOURCE/.ci-results/' + ('bootstrap' if bootstrap else 'promotion'))
                        self.assertEqual(item['path'], '**')
                else:
                    self.assertEqual(audit, [])


if __name__ == "__main__":
    unittest.main()
