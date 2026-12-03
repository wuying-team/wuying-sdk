#!/usr/bin/env python3
"""包与流水线归档契约离线测试；不需要云身份，不访问网络。"""
import csv
import importlib.util
import io
import os
import re
import subprocess
import tarfile
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import package_artifacts as pkg

COMMIT = "a" * 40
FAILURE_ONLY = "${{failure() && !cancelled()}}"


def artifact_steps(text):
    # 只提取本仓命名步骤中的上传契约；完整 YAML 语法仍交由 a1 lint 验证。
    result = []
    for match in re.finditer(r"(?m)^([ ]*)- name:[^\n]*\n((?:\1  [^\n]*\n|\n)*)", text):
        body = match.group(2)
        if "uses: upload-artifact@1.1.4" not in body:
            continue
        fields = dict(re.findall(r"(?m)^ +(name|when|retention-days|if-no-files-found): (.+)$", body))
        result.append({"name": fields["name"].strip('"'), "when": fields.get("when"),
                       "days": int(fields["retention-days"]), "missing": fields["if-no-files-found"],
                       "body": body})
    return result


def candidate(path, unit="node", runtime="-", run_id="100"):
    path.mkdir(parents=True, exist_ok=True)
    name = "candidate.tgz" if unit in ("node", "cli") else "candidate.tar.gz"
    (path / name).write_bytes(b"package fixture")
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

    def test_valid_units_and_invalid_paths(self):
        for value in ("../node", "node/go", "", "$(echo nope)", "a\nb"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                pkg.token(value)
        for unit, runtime in (("python", "-"), ("node", "8"), ("java", "17")):
            with self.subTest(unit=unit), self.assertRaises(ValueError):
                pkg.slot(unit, runtime)
        self.assertEqual(pkg.slot("java", "8"), "java-runtime-8")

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
        text = (pkg.ROOT / ".aoneci/pipeline-ci.yml").read_text()
        ids = re.findall(r"^  ([a-z][a-z0-9-]+):$", text.split("jobs:\n", 1)[1], re.M)
        self.assertEqual(len(ids), 10)
        self.assertFalse(any("oss" in item for item in ids))
        self.assertNotIn("oss_distribution_enabled", text)
        gate = text.split("  admission-gate:\n", 1)[1]
        needs = re.findall(r"^      - (\S+)$", gate, re.M)
        self.assertEqual(len(needs), 9)
        self.assertIn("fast-fail: false", text)
        # 下载入口是语言任务内的平台制品；交付包保留 30 天，失败日志另存 7 天。
        packages = {"node-sdk-check": "name: node-sdk-package",
                    "cli-check": "name: cli-package",
                    "java-sdk-check": 'name: "java-sdk-jar-runtime-${{matrix.runtime}}"',
                    "go-sdk-check": "name: go-sdk-source"}
        for job, name in packages.items():
            job_text = (pkg.ROOT / ".aoneci/include/jobs" / (job + ".yaml")).read_text()
            tail = job_text[job_text.index(name):].split("if-no-files-found", 1)[0]
            self.assertIn("retention-days: 30", tail)
            self.assertEqual(job_text.count("retention-days: 30"), 1)
            self.assertIn("if-no-files-found: error", job_text)
            self.assertNotIn("oss-bucket", job_text)
            self.assertNotIn("OSS_ACCESS_KEY", job_text)
        # GitHub 工作流不接入平台制品以外的存储，保留期保持原值。
        for file in (pkg.ROOT / ".github/workflows").glob("*.yml"):
            content = file.read_text()
            self.assertNotIn("OSS_ACCESS_KEY", content)
            self.assertNotIn("retention-days: 30", content)
        for file in (pkg.ROOT / ".aoneci").rglob("*.y*ml"):
            content = file.read_text()
            self.assertNotIn("upload-oss", content)
            self.assertNotIn("oss-distribute", content)

    def test_aone_artifact_upload_policy(self):
        packages = {
            "node-sdk-check": ("node-sdk-package", "_output/ci-artifacts/node/**"),
            "cli-check": ("cli-package", "_output/ci-artifacts/cli/**"),
            "go-sdk-check": ("go-sdk-source", "_output/ci-artifacts/go/**"),
            "java-sdk-check": ("java-sdk-jar-runtime-${{matrix.runtime}}",
                               "_output/ci-artifacts/java-runtime-${{matrix.runtime}}/**"),
        }
        jobs = list(packages) + ["android-host-check", "local-contract-check", "docs-check",
                                 "docs-site-check", "changelog-check"]
        for job in jobs:
            with self.subTest(job=job):
                text = (pkg.ROOT / ".aoneci/include/jobs" / (job + ".yaml")).read_text()
                uploads = artifact_steps(text)
                # 防止提取器遗漏步骤后误判制品数量。
                self.assertEqual(len(uploads), text.count("uses: upload-artifact@"))
                self.assertEqual(len(uploads), 2 if job in packages else 1)
                expected_log = ("java-sdk-check-runtime-${{matrix.runtime}}" if job == "java-sdk-check"
                                else job + "-logs")
                self.assertEqual(uploads[-1]["name"], expected_log)
                self.assertEqual(uploads[-1]["when"], FAILURE_ONLY)
                self.assertEqual(uploads[-1]["days"], 7)
                self.assertEqual(uploads[-1]["missing"], "error")
                log_path = (".ci-results/java-sdk-check-${{matrix.runtime}}/**" if job == "java-sdk-check"
                            else ".ci-results/" + job + "/**")
                self.assertIn(log_path, uploads[-1]["body"])
                if job in packages:
                    name, path = packages[job]
                    self.assertEqual(uploads[0]["name"], name)
                    self.assertIsNone(uploads[0]["when"])
                    self.assertEqual(uploads[0]["days"], 30)
                    self.assertEqual(uploads[0]["missing"], "error")
                    self.assertIn("path: " + path, uploads[0]["body"])
                if job == "java-sdk-check":
                    for reports in ("surefire", "failsafe"):
                        self.assertIn("packages/java-sdk/target/" + reports + "-reports/**", uploads[-1]["body"])
                if job == "cli-check":
                    self.assertIn("test -s packages/cli/src/sdk-build.json", text)

    def test_admission_gate_keeps_commit_and_dependencies(self):
        gate = (pkg.ROOT / ".aoneci/include/jobs/admission-gate.yaml").read_text()
        self.assertIn('test "$actual" = "$EXPECTED_COMMIT"', gate)
        self.assertIn("EXPECTED_COMMIT: \"${{git.commitId}}\"", gate)
        self.assertIn("printf '准入提交：%s\\n' \"$actual\"", gate)
        self.assertNotIn(".ci-results/admission-gate", gate)
        self.assertNotIn("upload-artifact", gate)
        expected = {"node-sdk-check", "go-sdk-check", "java-sdk-check", "cli-check", "android-host-check",
                    "local-contract-check", "docs-check", "docs-site-check", "changelog-check"}
        for entry in ("pipeline-ci.yml", "promote-github.yml", "bootstrap-github.yml"):
            text = (pkg.ROOT / ".aoneci" / entry).read_text()
            section = text.split("  admission-gate:\n", 1)[1].split("    <<:", 1)[0]
            needs = re.findall(r"^      - (\S+)$", section, re.M)
            required = expected | ({"yy-sensitive-scan"} if entry != "pipeline-ci.yml" else set())
            self.assertEqual(set(needs), required)
            self.assertEqual(len(needs), len(required))
            if entry != "pipeline-ci.yml":
                final_job = "bootstrap-github" if entry == "bootstrap-github.yml" else "promote-github"
                self.assertIn("    needs: [admission-gate]", text.split("  " + final_job + ":\n", 1)[1])
            if entry == "bootstrap-github.yml":
                self.assertNotRegex(text, r"(?m)^triggers:")
                self.assertIn("group: github-promotion", text)
                job = (pkg.ROOT / ".aoneci/include/jobs/bootstrap-github.yaml").read_text()
                self.assertIn("PROMOTION_DRY_RUN=true bash scripts/ci/bootstrap-github-docs.sh", job)
                self.assertIn('if [ "$EXECUTE_BOOTSTRAP" = "true" ]', job)
                self.assertIn("PROMOTION_DRY_RUN=false bash scripts/ci/bootstrap-github-docs.sh", job)
                self.assertNotIn("GITHUB_APP_PRIVATE_KEY", job.split('  - name: "经授权创建', 1)[0])
                self.assertNotIn("allow_initial_import", job)

    def test_node_publication_entry_contracts(self):
        entry = (pkg.ROOT / ".aoneci/publish-node-anpm.yml").read_text()
        self.assertIn('pipelines: ["pipeline-ci.yml"]', entry)
        for field in ("status: [success]", "trigger-modes: [push]", "branches: [master]", "cancel-in-progress: false"):
            self.assertIn(field, entry)
        self.assertNotRegex(entry, r"(?m)^ +target-branch:")
        self.assertNotRegex(entry, r"(?m)^  (push|merge_request|schedule):")
        self.assertIn("default: false", entry)
        self.assertIn("ANPM_PUBLISH_ENABLED", entry)
        self.assertNotIn("secrets.", entry.split('  publish-node-anpm:\n', 1)[0])
        self.assertIn('ANPM_AUTH_CONFIRMED:', entry)
        self.assertIn('ANPM_AUTH_CONFIG:', entry)
        prepare = (pkg.ROOT / ".aoneci/include/jobs/publish-node-anpm.yaml").read_text()
        self.assertIn("AONE_ADMISSION_STATUSES:", prepare)
        for job in ("node-sdk-check", "go-sdk-check", "java-sdk-check", "cli-check", "android-host-check",
                    "local-contract-check", "docs-check", "docs-site-check", "changelog-check", "yy-sensitive-scan", "admission-gate"):
            self.assertIn("${{jobs." + job + ".status}}", prepare)
        self.assertIn("download-artifact@0.1.7", prepare)
        self.assertIn('run-id: "${{pipeline.inst.id}}"', prepare)
        self.assertNotIn("tnpm login", entry + prepare)
        self.assertNotIn("secrets.", prepare)
        self.assertNotIn("npm run build", prepare)
        section = entry.split("  publish-node-anpm:\n", 1)[1].split('  verify-node-anpm:\n', 1)[0]
        consumer_anpm = entry.split('  verify-node-anpm:\n', 1)[1]
        self.assertNotIn('secrets.', consumer_anpm)
        self.assertIn('verify-remote-anpm', consumer_anpm)
        self.assertNotIn("npm ci", section)
        self.assertNotIn("npm run", section)
        github = (pkg.ROOT / ".github/workflows/publish-node.yml").read_text()
        self.assertIn("workflow_dispatch:", github)
        self.assertNotRegex(github.split("permissions:\n", 1)[0], r"(?m)^  (push|pull_request|release):")
        self.assertIn("github.ref == 'refs/heads/main'", github)
        self.assertIn("environment: npm-production", github)
        self.assertIn("npm@11.5.2", github)
        self.assertIn("id-token: write", github)
        publish = github.split("  publish:\n", 1)[1].split("  consumer:\n", 1)[0]
        self.assertNotIn("npm ci", publish)
        self.assertNotIn("npm run build", publish)
        self.assertNotIn("npm_consumer", publish)
        self.assertNotIn("WUYING_NPM_INITIAL_TOKEN", github.split("  publish:\n", 1)[0])
        consumer = github.split("  consumer:\n", 1)[1].split("  release:\n", 1)[0]
        self.assertNotIn("secrets.", consumer)
        self.assertIn("verify-remote-npm", consumer)
        self.assertIn("needs: consumer", github)
        self.assertNotIn("contents: write", publish)
        self.assertIn("--name node-npm-preflight-audit", publish)
        self.assertNotIn("preflight-github", publish)
        self.assertEqual(github.count('git merge-base --is-ancestor "$SOURCE_SHA" FETCH_HEAD'), 4)
        scripts = re.findall(r"(?m)^        run: \|\n((?:          [^\n]*\n|\n)+)", github)
        self.assertEqual(len(scripts), github.count("        run: |"))
        for script in scripts:
            body = '\n'.join(line[10:] for line in script.splitlines())
            result = subprocess.run(['bash', '-n'], input=body, text=True, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)

    def test_mobile_source_delivery_and_rejection_of_links(self):
        import json
        root = self.root.resolve()
        (root / 'packages/go-sdk').mkdir(parents=True)
        (root / 'packages/go-sdk/VERSION').write_text('0.1.0\n')
        output = root / 'output'; output.mkdir()
        def source(link=False):
            data = io.BytesIO()
            with tarfile.open(fileobj=data, mode='w') as archive:
                for name in ('packages/go-sdk/go.mod', 'packages/android-sdk/README.md', 'scripts/generate-mobile/main.py'):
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

    def test_batch_preparation_and_publication_isolation(self):
        prepare = (pkg.ROOT / '.aoneci/release-prepare.yml').read_text()
        self.assertNotRegex(prepare, r'(?m)^triggers:')
        self.assertIn('default: false', prepare)
        self.assertIn('RELEASE_REPO_WRITER_CONFIRMED:', prepare)
        self.assertNotIn('RELEASE_REPO_WRITER_HOME', prepare.split('  request:\n', 1)[0])
        self.assertIn('fetch-completion', prepare)
        self.assertIn('release-request.py', prepare)
        batch = (pkg.ROOT / '.github/workflows/release.yml').read_text()
        self.assertIn('workflow_dispatch:', batch)
        self.assertIn('test "$GITHUB_SHA" = "$SOURCE_SHA"', batch)
        self.assertIn('batch-public-acceptance', batch)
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

    def test_anpm_local_include_expansion(self):
        spec = importlib.util.spec_from_file_location("expand", pkg.ROOT / "scripts/ci/expand-aone-includes.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        expanded = module.expand(pkg.ROOT / ".aoneci/publish-node-anpm.yml")
        self.assertNotIn("!include", expanded)
        self.assertNotIn("upload-oss", expanded)
        uploads = artifact_steps(expanded)
        audits = [item for item in uploads if item["when"] == "${{always()}}"]
        self.assertEqual({item["name"] for item in audits}, {"node-anpm-preparation-audit", "node-anpm-publication-audit"})
        self.assertTrue(all(item["days"] == 365 for item in audits))
        self.assertIn("node-anpm-candidate", {item["name"] for item in uploads})

    def test_local_include_expansion(self):
        spec = importlib.util.spec_from_file_location("expand", pkg.ROOT / "scripts/ci/expand-aone-includes.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        expected_packages = {"node-sdk-package", "cli-package", "go-sdk-source",
                             "java-sdk-jar-runtime-8", "java-sdk-jar-runtime-11"}
        expected_logs = {job + "-logs" for job in ("node-sdk-check", "go-sdk-check", "cli-check",
                         "android-host-check", "local-contract-check", "docs-check", "docs-site-check",
                         "changelog-check")} | {"java-sdk-check-runtime-8", "java-sdk-check-runtime-11"}
        for entry in ("pipeline-ci.yml", "promote-github.yml", "bootstrap-github.yml"):
            with self.subTest(entry=entry):
                expanded = module.expand(pkg.ROOT / ".aoneci" / entry)
                self.assertNotIn("!include", expanded)
                self.assertNotIn("upload-oss", expanded)
                self.assertNotIn("oss-distribute", expanded)
                self.assertNotIn("node-sdk-dist", expanded)
                self.assertNotIn("cli-sdk-build-identity", expanded)
                uploads = artifact_steps(expanded)
                self.assertEqual(len(uploads), expanded.count("uses: upload-artifact@"))
                self.assertEqual(len(uploads), 13 if entry == "pipeline-ci.yml" else 14)
                # 只展开已知 Java 8/11 名称以检查配置集合，不模拟平台表达式执行。
                resolved = []
                for upload in uploads:
                    runtimes = ("8", "11") if "${{matrix.runtime}}" in upload["name"] else ("",)
                    for runtime in runtimes:
                        resolved.append(dict(upload, name=upload["name"].replace("${{matrix.runtime}}", runtime)))
                packages = [upload for upload in resolved if upload["when"] is None]
                logs = [upload for upload in resolved if upload["when"] == FAILURE_ONLY]
                self.assertEqual({upload["name"] for upload in packages}, expected_packages)
                self.assertEqual(len(packages), 5)
                self.assertEqual({upload["name"] for upload in logs}, expected_logs)
                self.assertEqual(len(logs), 10)
                audit = [upload for upload in resolved if upload["when"] not in (None, FAILURE_ONLY)]
                if entry != "pipeline-ci.yml":
                    bootstrap = entry == "bootstrap-github.yml"
                    self.assertEqual(len(audit), 1)
                    self.assertEqual(audit[0]["name"], "github-bootstrap-mapping" if bootstrap else "github-promotion-mapping")
                    self.assertEqual(audit[0]["when"], "${{always()}}")
                    self.assertEqual(audit[0]["days"], 90 if bootstrap else 365)
                    self.assertIn("path: .ci-results/" + ("bootstrap" if bootstrap else "promotion") + "/**", audit[0]["body"])
                else:
                    self.assertEqual(audit, [])


if __name__ == "__main__":
    unittest.main()
