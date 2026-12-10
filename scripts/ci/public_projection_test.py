#!/usr/bin/env python3
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("public_projection", Path(__file__).with_name("public_projection.py"))
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)


class ProjectionTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="wuying-projection-test-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.git("init", "-q", "-b", "master")
        self.git("config", "user.name", "Fixture")
        self.git("config", "user.email", "fixture@example.com")
        (self.root / "config").mkdir()
        (self.root / p.MANIFEST).write_text("private/\nsecret.txt\n")
        (self.root / "private").mkdir()
        (self.root / "private/internal.txt").write_text("internal\n")
        (self.root / "secret.txt").write_text("secret\n")
        (self.root / "public.txt").write_text("public\n")
        (self.root / "executable.sh").write_text("#!/bin/sh\n")
        (self.root / "executable.sh").chmod(0o755)
        self.git("add", "--all")
        self.git("commit", "-qm", "fixture")
        self.source = self.git("rev-parse", "HEAD")

    def git(self, *args):
        return subprocess.check_output(["git", "-C", str(self.root), *args], text=True).strip()

    def test_projects_exact_files_and_directories_and_preserves_modes(self):
        output = self.root.parent / (self.root.name + "-output")
        result = p.project(self.root, self.source, self.source, output)
        self.assertEqual(result["excludedPathCount"], 2)
        self.assertEqual(result["excludedFileCount"], 2)
        self.assertFalse((output / "private").exists())
        self.assertFalse((output / "secret.txt").exists())
        self.assertFalse((output / p.MANIFEST).exists())
        self.assertEqual((output / "public.txt").read_text(), "public\n")
        self.assertTrue(os.access(output / "executable.sh", os.X_OK))
        self.assertEqual(len(result["projectionPolicySha256"]), 64)

    def test_excluded_only_change_keeps_public_tree(self):
        first = p.project(self.root, self.source, self.source)
        (self.root / "private/internal.txt").write_text("changed\n")
        self.git("add", "--all")
        self.git("commit", "-qm", "private change")
        second = p.project(self.root, "HEAD", "HEAD")
        self.assertNotEqual(first["internalTree"], second["internalTree"])
        self.assertEqual(first["publicTree"], second["publicTree"])

    def test_rejects_invalid_duplicate_traversal_glob_and_symlink(self):
        invalid = ["", "private/\nprivate/\n", "../outside\n", "private/*\n", "/absolute\n", "private\n"]
        for index, value in enumerate(invalid):
            with self.subTest(value=value):
                (self.root / p.MANIFEST).write_text(value)
                self.git("add", p.MANIFEST)
                self.git("commit", "-qm", f"invalid {index}")
                with self.assertRaises(p.ProjectionError):
                    p.project(self.root, "HEAD", "HEAD")
        (self.root / p.MANIFEST).write_text("link\n")
        (self.root / "link").symlink_to("public.txt")
        self.git("add", "--all")
        self.git("commit", "-qm", "symlink")
        with self.assertRaises(p.ProjectionError):
            p.project(self.root, "HEAD", "HEAD")

    def test_cli_emits_audit_json_without_excluded_contents(self):
        output = self.root.parent / (self.root.name + "-cli")
        raw = subprocess.check_output([
            "python3", str(Path(p.__file__)), "--repo", str(self.root), "--source", self.source,
            "--policy", self.source, "--output", str(output),
        ], text=True)
        value = json.loads(raw)
        self.assertEqual(value["internalCommit"], self.source)
        self.assertNotIn("private", raw)
        self.assertNotIn("secret.txt", raw)


if __name__ == "__main__":
    unittest.main()
