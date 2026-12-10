// 固定 framework 并隔离缓存，避免下载失败时 CLI 静默复用旧版本。
const { spawnSync } = require('node:child_process');
const { cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const metadata = require('../package.json');

function validateSite({ spawn = spawnSync, cli, frameworkDir = process.env.WUYING_MINTLIFY_FRAMEWORK_DIR,
  offlineRequired = process.env.WUYING_TOOLCHAIN_OFFLINE_REQUIRED === 'true',
  output = text => process.stdout.write(text) } = {}) {
  const version = metadata.config.mintlifyFrameworkVersion;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('framework 必须固定为具体版本');
  const executable = cli || require.resolve('mint/index.js');
  const home = mkdtempSync(path.join(tmpdir(), 'wuying-docs-validate-'));
  try {
    if (frameworkDir) {
      const source = path.resolve(frameworkDir);
      const versionFile = path.join(source, 'mint-version.txt');
      if (!existsSync(versionFile) || lstatSync(source).isSymbolicLink() || lstatSync(versionFile).isSymbolicLink()
          || readFileSync(versionFile, 'utf8').trim() !== version) {
        throw new Error('本地 Mintlify framework 与锁定版本不匹配');
      }
      cpSync(source, path.join(home, '.mintlify', 'previews', 'shared', 'mint'), {
        recursive: true, dereference: false, errorOnExist: true,
      });
    } else if (offlineRequired) {
      throw new Error('离线 Toolchain 已要求启用，但未提供本地 Mintlify framework');
    }
    const result = spawn(process.execPath, [executable, 'validate', '--client-version', version, '--format', 'json'], {
      cwd: path.resolve(__dirname, '../docs'),
      env: { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config') },
      encoding: 'utf8', maxBuffer: 10 * 1024 * 1024, timeout: 15 * 60 * 1000,
    });
    output(result.stdout || '');
    output(result.stderr || '');
    if (result.error) output(`文档验证无法运行：${result.error.message}\n`);
    if (result.status !== 0) return result.status || 1;
    try {
      const report = JSON.parse(result.stdout);
      if (report.passed === true && report.build?.ran === true && report.build?.passed === true) return 0;
    } catch {}
    output('文档验证未证明完整严格构建通过\n');
    return 1;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

module.exports = { validateSite };
if (require.main === module) {
  if (process.argv.length !== 2) throw new Error('使用 npm run docs:validate；不接受关闭检查或覆盖版本的参数');
  process.exitCode = validateSite();
}
