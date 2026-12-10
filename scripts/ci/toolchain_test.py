#!/usr/bin/env python3
import copy
import hashlib
import importlib.util
import io
import json
import tarfile
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).with_name("toolchain.py")
SPEC = importlib.util.spec_from_file_location("toolchain", SCRIPT)
t = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(t)


class ToolchainTests(unittest.TestCase):
    def setUp(self):
        self.policies = t.validate_policies(t.load(t.DEFAULT_POLICIES))
        self.lock = t.validate_lock(t.load(t.DEFAULT_LOCK), self.policies)

    def bootstrap(self):
        value = copy.deepcopy(self.lock)
        value["state"] = "bootstrap"
        value["artifactStorageMode"] = "external-only"
        value["externalArtifacts"]["mintlifyFramework"]["internalObject"] = None
        value["images"] = {}
        value["profiles"]["docs"]["image"] = None
        value["profiles"]["docs"]["externalRuntimeDownloads"] = ["mintlifyFramework"]
        return value

    def internal_object_active(self):
        value = copy.deepcopy(self.lock)
        value["artifactStorageMode"] = "internal-object"
        artifact = value["externalArtifacts"]["mintlifyFramework"]
        artifact["internalObject"] = f"wuying-sdk/toolchains/mintlify/0.0.4475/{artifact['sha256']}/mint.tar.gz"
        return value

    def test_registry_only_active_is_strict_and_bootstrap_is_honest(self):
        self.assertEqual(self.lock["state"], "active")
        self.assertEqual(self.lock["artifactStorageMode"], "registry-only")
        self.assertEqual(t.validate_lock(self.lock, self.policies, require_active=True), self.lock)
        bootstrap = self.bootstrap()
        with self.assertRaisesRegex(t.ToolchainError, "尚未激活"):
            t.validate_lock(bootstrap, self.policies, require_active=True)
        active = copy.deepcopy(self.lock)
        active["profiles"]["docs"]["externalRuntimeDownloads"] = ["mintlifyFramework"]
        with self.assertRaisesRegex(t.ToolchainError, "禁止运行时外网下载"):
            t.validate_lock(active, self.policies)
        active = copy.deepcopy(self.lock)
        active["externalArtifacts"]["mintlifyFramework"]["internalObject"] = "wuying-sdk/toolchains/object"
        with self.assertRaisesRegex(t.ToolchainError, "不能声明内网对象"):
            t.validate_lock(active, self.policies)

    def test_ci_image_binding_must_match_state_and_digest(self):
        with tempfile.TemporaryDirectory() as directory:
            job = Path(directory) / "docs-site-check.yaml"
            job.write_text('name: "docs"\nimage: alios-8u\n', encoding="utf-8")
            with self.assertRaisesRegex(t.ToolchainError, "未使用 lock 中的镜像 digest"):
                t.validate_ci_binding(self.lock, job)
            docs = self.lock["images"]["docs"]
            job.write_text(f'image: {docs["repository"]}@{docs["digest"]}\n', encoding="utf-8")
            t.validate_ci_binding(self.lock, job)
            job.write_text('image: alios-8u\n', encoding="utf-8")
            t.validate_ci_binding(self.bootstrap(), job)

    def test_rejects_unknown_source_mutable_image_and_bad_internal_path(self):
        value = copy.deepcopy(self.lock)
        value["externalArtifacts"]["mintlifyFramework"]["source"] = "https://example.com/mint-0.0.4475.tar.gz"
        with self.assertRaisesRegex(t.ToolchainError, "不在白名单"):
            t.validate_lock(value, self.policies)
        value = copy.deepcopy(self.lock); value["images"]["docs"]["tag"] = "latest"
        with self.assertRaisesRegex(t.ToolchainError, "tag 非法"):
            t.validate_lock(value, self.policies)
        value = self.internal_object_active(); value["externalArtifacts"]["mintlifyFramework"]["internalObject"] = "../object"
        with self.assertRaisesRegex(t.ToolchainError, "内网对象非法"):
            t.validate_lock(value, self.policies)

    def archive(self, path: Path, *, unsafe=False, version="0.0.4475", package_name="@mintlify/client"):
        data = io.BytesIO()
        with tarfile.open(fileobj=data, mode="w:gz") as bundle:
            package = json.dumps({"name": package_name, "version": version}).encode()
            info = tarfile.TarInfo("mint/apps/client/package.json"); info.size = len(package)
            bundle.addfile(info, io.BytesIO(package))
            payload = b"runtime"
            info = tarfile.TarInfo("mint/apps/client/runtime.txt"); info.size = len(payload)
            bundle.addfile(info, io.BytesIO(payload))
            if unsafe:
                info = tarfile.TarInfo("../escape"); info.size = 1
                bundle.addfile(info, io.BytesIO(b"x"))
        path.write_bytes(data.getvalue())
        return data.getvalue()

    def local_lock(self, data: bytes):
        value = copy.deepcopy(self.lock)
        artifact = value["externalArtifacts"]["mintlifyFramework"]
        artifact["size"] = len(data); artifact["sha256"] = hashlib.sha256(data).hexdigest()
        return value

    def test_verify_and_prepare_offline_runtime(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); archive = root / "mint.tar.gz"
            data = self.archive(archive); lock = self.local_lock(data)
            target = root / "runtime"
            result = t.prepare_mintlify(lock, archive, target)
            self.assertTrue(result["verified"])
            self.assertEqual((target / "mint-version.txt").read_text().strip(), "0.0.4475")
            self.assertEqual(json.loads((target / "apps/client/package.json").read_text())["version"], "0.0.4475")
            archive.write_bytes(data + b"tampered")
            with self.assertRaisesRegex(t.ToolchainError, "大小不匹配"):
                t.verify_artifact(lock, "mintlifyFramework", archive)

    def test_prepare_rejects_wrong_embedded_client_identity(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); archive = root / "mint.tar.gz"
            data = self.archive(archive, version="0.0.4474"); lock = self.local_lock(data)
            with self.assertRaisesRegex(t.ToolchainError, "版本不匹配"):
                t.prepare_mintlify(lock, archive, root / "wrong-version")
            data = self.archive(archive, package_name="@example/client"); lock = self.local_lock(data)
            with self.assertRaisesRegex(t.ToolchainError, "名称非法"):
                t.prepare_mintlify(lock, archive, root / "wrong-name")

    def test_safe_extract_rejects_traversal(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); archive = root / "mint.tar.gz"
            data = self.archive(archive, unsafe=True); lock = self.local_lock(data)
            with self.assertRaisesRegex(t.ToolchainError, "不安全条目"):
                t.prepare_mintlify(lock, archive, root / "runtime")
            self.assertFalse((root / "escape").exists())


if __name__ == "__main__":
    unittest.main()
