import { mkdir, readFile, writeFile, lstat } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { CliError } from './errors.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const skills = [
  { name: 'wuying-remote-desktop', files: ['SKILL.md', 'references/installation.md', 'references/cloud-operations.md'] },
  { name: 'wuying-cloud-resources', files: ['SKILL.md', 'references/installation.md', 'references/desktop-operations.md'] },
  { name: 'wuying-cli', files: ['SKILL.md', 'agents/openai.yaml', 'references/installation.md',
    'references/setup.md', 'references/conversations.md', 'references/capabilities.md',
    'references/troubleshooting.md', 'references/compatibility.md', 'references/distribution.json'] },
];
const conflict = () => new CliError('CONFLICT', 'The skill destination contains an unrelated directory or a symbolic link.');

async function inspect(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function preflight(target, files) {
  const stat = await inspect(target);
  if (!stat) return;
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw conflict();
  const markerPath = join(target, '.wuying-cli-managed'), marker = await inspect(markerPath);
  if (!marker?.isFile() || marker.isSymbolicLink() || await readFile(markerPath, 'utf8') !== 'wuying-cli-v1\n') throw conflict();
  for (const file of files) {
    const parts = file.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const existing = await inspect(join(target, ...parts.slice(0, i)));
      if (existing && (existing.isSymbolicLink() || (i === parts.length ? !existing.isFile() : !existing.isDirectory()))) throw conflict();
    }
  }
}

export async function installCodex({ scope = 'user', projectDir }, home = homedir()) {
  if (!['user', 'project'].includes(scope)) throw new CliError('INVALID_ARGUMENT', 'Skill scope must be user or project.');
  if (scope === 'project' && !projectDir) throw new CliError('INVALID_ARGUMENT', '--project-dir is required for project scope.');
  const parent = scope === 'user' ? join(home, '.agents', 'skills') : join(resolve(projectDir), '.agents', 'skills');
  await mkdir(parent, { recursive: true });
  // Check every destination before updating any Skill; never overwrite an unrelated installation.
  for (const skill of skills) await preflight(join(parent, skill.name), skill.files);
  const installed = [];
  for (const skill of skills) {
    const target = join(parent, skill.name);
    await mkdir(target, { recursive: true });
    for (const file of skill.files) {
      const destination = join(target, file);
      await mkdir(dirname(destination), { recursive: true });
      const content = file === 'references/installation.md'
        ? `Local CLI fallback (if wuying is not on PATH):\n\n\`\`\`sh\n${quote(process.execPath)} ${quote(join(root, 'bin', 'wuying.mjs'))} --help\n\`\`\`\n\nUse the same executable prefix for all wuying subcommands.\n`
        : await readFile(join(root, 'skills', skill.name, file));
      await writeFile(destination, content);
    }
    await writeFile(join(target, '.wuying-cli-managed'), 'wuying-cli-v1\n');
    installed.push({ name: skill.name, skillPath: join(target, 'SKILL.md') });
  }
  return { skillPath: installed[0].skillPath, skills: installed, executable: join(root, 'bin', 'wuying.mjs'), discovery: 'Codex discovers ~/.agents/skills and project .agents/skills; start a new chat if it is not visible.' };
}
