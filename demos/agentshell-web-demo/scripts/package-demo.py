"""Package the built loopback demo without source repos, dependencies or credentials."""
import hashlib
import json
from pathlib import Path
import zipfile


ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / 'evidence' / 'agentshell-web-demo.zip'
RUNTIME_README = '''AgentShell 浏览器 Demo

1. 安装 Node.js 20.19 或更高版本。
2. 解压后，在此目录执行：node scripts/serve.mjs
3. 浏览器打开 http://127.0.0.1:3016/ 。
4. 使用原 AgentShell 登录页输入组织 ID、用户名和密码。

无需 Rust、源码仓库、node_modules 或 AK/SK。服务只监听本机。
登录由本机服务限时保管，刷新可恢复；退出、到期或服务重启后重新登录。密码不保存。
DEMO_PORT 可调整监听端口。请通过 HTTP 访问，不要直接打开 HTML 文件。
固定前端和 SDK 版本见 upstream.lock.json；SDK 公开扩展的来源摘要见 sdk-compat.manifest.json。
验证范围与原生能力边界见 VALIDATION.md。
此便携包固定使用 Node SDK；Go/Java 启动须使用源码目录中的 npm run start:go / start:java。
'''


def main():
    files = [path for path in (ROOT / 'dist').rglob('*') if path.is_file()]
    files += [ROOT / path for path in (
        'dist-server/password-provider.cjs',
        'scripts/serve.mjs', 'scripts/native-backend-server.mjs', 'scripts/password-auth-service.mjs', 'scripts/auth-sessions.mjs', 'scripts/preview-resource-service.mjs', 'upstream.lock.json')]
    if not files or not (ROOT / 'dist' / 'index.html').is_file():
        raise SystemExit('Build the demo before packaging')
    entries = {}
    for path in sorted(files):
        if path.is_symlink() or not path.is_file():
            raise SystemExit('Runtime package inputs must be regular files')
        entries[path.relative_to(ROOT).as_posix()] = path.read_bytes()
    entries['README.txt'] = RUNTIME_README.encode()
    entries['VALIDATION.md'] = (ROOT / 'VALIDATION.md').read_bytes()
    entries['sdk-compat.manifest.json'] = (ROOT / '.cache/sdk-compat/manifest.json').read_bytes()
    for component in ('web', 'canvas-fonts'):
        entries[f'licenses/{component}-NOTICE.txt'] = (ROOT / '.cache/shell/src-tauri/resources/third-party' / component / 'NOTICE.txt').read_bytes()
    # Fixed source metadata is not an auth store. No environment, browser profile,
    # evidence screenshots, local cache or dependencies enter the archive.
    manifest = {name: {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
                for name, data in entries.items()}
    entries['runtime.manifest.json'] = (json.dumps(manifest, indent=2, sort_keys=True) + '\n').encode()
    OUTPUT.parent.mkdir(exist_ok=True)
    temporary = OUTPUT.with_suffix('.zip.tmp')
    try:
        with zipfile.ZipFile(temporary, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
            for name, data in sorted(entries.items()):
                archive.writestr(name, data)
        with zipfile.ZipFile(temporary) as archive:
            if archive.testzip() is not None:
                raise SystemExit('Archive verification failed')
            for name, metadata in manifest.items():
                if hashlib.sha256(archive.read(name)).hexdigest() != metadata['sha256']:
                    raise SystemExit('Archive content does not match its runtime manifest')
        temporary.replace(OUTPUT)
    finally:
        temporary.unlink(missing_ok=True)
    print(json.dumps({'file': str(OUTPUT), 'entries': len(entries),
                      'bytes': OUTPUT.stat().st_size,
                      'sha256': hashlib.sha256(OUTPUT.read_bytes()).hexdigest()}))


if __name__ == '__main__':
    main()
