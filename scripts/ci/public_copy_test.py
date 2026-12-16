import io
import tarfile
import unittest

import public_copy


class PublicCopyTests(unittest.TestCase):
    def test_all_shipped_copy_is_checked(self):
        for name in ("package/README.md", "package/CHANGELOG.md", "package/docs/install.mdx", "package/package.json"):
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, "内部安装"):
                public_copy.check_files({name: b"tnpm install @ali/wuying-sdk"})
        public_copy.check_files({"README.md": b"npm install @wuying-team/wuying-sdk"})

    def test_archive_is_checked_not_a_source_report(self):
        for content in (b"public installation", b"anpm installation"):
            output = io.BytesIO()
            with tarfile.open(fileobj=output, mode="w:gz") as archive:
                entry = tarfile.TarInfo("package/README.md")
                entry.size = len(content)
                archive.addfile(entry, io.BytesIO(content))
            if content.startswith(b"anpm"):
                with self.assertRaisesRegex(ValueError, "README.md"):
                    public_copy.check_archive(output.getvalue())
            else:
                public_copy.check_archive(output.getvalue())
                self.assertEqual(len(public_copy.check_published_readme(content.decode(), output.getvalue())), 64)
                with self.assertRaisesRegex(ValueError, "尚未"):
                    public_copy.check_published_readme("previous README", output.getvalue())


if __name__ == "__main__":
    unittest.main()
