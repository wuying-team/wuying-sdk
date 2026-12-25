#!/usr/bin/env python3
"""Exercise hosted-JDK validation and atomic environment publication offline."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).with_name('use-hosted-java.sh')


class HostedJavaTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.env = {**os.environ, 'GITHUB_ENV': str(self.root / 'env'), 'GITHUB_PATH': str(self.root / 'path')}
        for name in ('GITHUB_ENV', 'GITHUB_PATH'):
            Path(self.env[name]).write_text('before\n')
        self.homes = {}
        for major in ('8', '11'):
            home = self.root / ('jdk ' + major)
            (home / 'bin').mkdir(parents=True)
            self.homes[major] = home
            self.env['JAVA_HOME_' + major + '_X64'] = str(home)
            version = '1.8.0_514' if major == '8' else '11.0.33'
            self.command(major, 'java', 'openjdk version "' + version + '"')
            self.command(major, 'javac', 'javac ' + version)

    def command(self, major, name, output, status=0):
        path = self.homes[major] / 'bin' / name
        path.write_text('#!/bin/sh\nprintf \'%s\\n\' \'' + output + '\' >&2\nexit ' + str(status) + '\n')
        path.chmod(0o755)

    def run_script(self):
        return subprocess.run(['bash', str(SCRIPT)], env=self.env, capture_output=True, text=True)

    def assert_rejected(self):
        result = self.run_script()
        self.assertNotEqual(result.returncode, 0)
        for name in ('GITHUB_ENV', 'GITHUB_PATH'):
            self.assertEqual(Path(self.env[name]).read_text(), 'before\n')

    def test_complete_jdks_with_spaces_select_11_for_build_and_preserve_8(self):
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(Path(self.env['GITHUB_ENV']).read_text(), 'before\n'
                         + 'WY_JDK8_HOME=' + str(self.homes['8']) + '\n'
                         + 'WY_JDK11_HOME=' + str(self.homes['11']) + '\n'
                         + 'JAVA_HOME=' + str(self.homes['11']) + '\n')
        self.assertEqual(Path(self.env['GITHUB_PATH']).read_text(), 'before\n' + str(self.homes['11'] / 'bin') + '\n')
        self.assertIn('Hosted JDK 8:', result.stdout)
        self.assertIn('Hosted JDK 11:', result.stdout)

    def test_missing_jdk_fails_before_publishing_any_paths(self):
        for major in ('8', '11'):
            with self.subTest(major=major):
                name = 'JAVA_HOME_' + major + '_X64'
                value = self.env.pop(name)
                self.assert_rejected()
                self.env[name] = value

    def test_wrong_runtime_or_compiler_major_is_rejected(self):
        for major in ('8', '11'):
            for name in ('java', 'javac'):
                with self.subTest(major=major, command=name):
                    path = self.homes[major] / 'bin' / name
                    original = path.read_text()
                    self.command(major, name, 'openjdk version "17.0.1"' if name == 'java' else 'javac 17.0.1')
                    self.assert_rejected()
                    path.write_text(original)

    def test_missing_compiler_is_rejected(self):
        (self.homes['11'] / 'bin' / 'javac').unlink()
        self.assert_rejected()

    def test_failed_java_command_cannot_pass_by_printing_a_version(self):
        self.command('11', 'java', 'openjdk version "11.0.33"', status=1)
        self.assert_rejected()

    def test_multiline_path_cannot_inject_environment_values(self):
        self.env['JAVA_HOME_11_X64'] += '\nINJECTED=value'
        self.assert_rejected()


if __name__ == '__main__':
    unittest.main()
