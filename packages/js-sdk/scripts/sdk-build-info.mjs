import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { basename, dirname, resolve } from 'node:path';
// 在 SDK 构建机读取自身仓库；Git 缺失/源码归档时明确 unknown，不读取任何凭据。
export function sdkBuildInfo(run = execFileSync) {
  const cwd = fileURLToPath(new URL('..', import.meta.url));
  try {
    const root = run('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim();
    // npm 安装/源码拷贝落入宿主仓库时，禁止把宿主应用的提交号当成 SDK 构建号。
    // monorepo 布局为 <仓库根>/packages/js-sdk，只有父目录名为 packages 时才额外接受祖父目录。
    const sdk = resolve(cwd), owners = [sdk, dirname(sdk)];
    if (basename(dirname(sdk)) === 'packages') owners.push(dirname(dirname(sdk)));
    if (!owners.includes(resolve(root))) return 'unknown';
    // 路径关系不足以证明仓库归属：SDK 被直接拷入 App 子目录时也可能恰好位于父仓库下一层。
    // 只对明确的 SDK 仓库自动取提交号，其他源码归档/重命名 fork 保守记 unknown。
    const origin = run('git', ['config', '--get', 'remote.origin.url'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim();
    if (!/(?:[:/])(?:wuying-sdk|wuying-sdk-nodejs)(?:\.git)?\/?$/.test(origin)) return 'unknown';
    const head = run('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim();
    // 只检查当前 SDK 子目录，但包含未跟踪源码；不让其他语言 SDK 或本地诊断产物污染构建标识。
    const dirty = run('git', ['status', '--porcelain', '--untracked-files=normal', '--', '.'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim();
    return /^[0-9a-f]{40}$/.test(head) ? head + (dirty ? '-dirty' : '') : 'unknown';
  } catch { return 'unknown'; }
}
