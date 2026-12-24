import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, symlink, access, readdir, lstat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installCodex } from '../src/codex.mjs';

test('installs all complete Skills in user and project scope and updates managed copies', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wuying-skills-home-'));
  const project = await mkdtemp(join(tmpdir(), 'wuying-skills-project-'));
  for (const options of [{ scope: 'user' }, { scope: 'project', projectDir: project }]) {
    const result = await installCodex(options, home);
    assert.deepEqual(result.skills.map(s => s.name), ['wuying-remote-desktop', 'wuying-cloud-resources', 'wuying-cli']);
    assert.equal(result.skillPath, result.skills[0].skillPath);
    const parent = join(options.scope === 'user' ? home : project, '.agents/skills');
    for (const skill of result.skills) {
      assert.equal(await readFile(skill.skillPath, 'utf8'), await readFile(new URL(`../skills/${skill.name}/SKILL.md`, import.meta.url), 'utf8'));
      const fallback = await readFile(join(parent, skill.name, 'references/installation.md'), 'utf8');
      assert.ok(fallback.includes(result.executable));
    }
    const source = fileURLToPath(new URL('../skills/wuying-cli/', import.meta.url));
    for (const file of await readdir(source, { recursive: true })) {
      if (!(await lstat(join(source, file))).isFile() || file === 'references/installation.md') continue;
      assert.equal(await readFile(join(parent, 'wuying-cli', file), 'utf8'), await readFile(join(source, file), 'utf8'), file);
    }
    assert.equal(await readFile(join(parent, 'wuying-remote-desktop/references/cloud-operations.md'), 'utf8'), await readFile(new URL('../skills/wuying-remote-desktop/references/cloud-operations.md', import.meta.url), 'utf8'));
    const target = join(parent, 'wuying-cloud-resources');
    assert.equal(await readFile(join(target, 'references/desktop-operations.md'), 'utf8'), await readFile(new URL('../skills/wuying-cloud-resources/references/desktop-operations.md', import.meta.url), 'utf8'));
    await writeFile(join(target, 'SKILL.md'), 'old managed version');
    await writeFile(join(target, 'customer-notes.md'), 'keep');
    await installCodex(options, home);
    assert.ok((await readFile(join(target, 'SKILL.md'), 'utf8')).includes('name: wuying-cloud-resources'));
    assert.equal(await readFile(join(target, 'customer-notes.md'), 'utf8'), 'keep');
  }
});

test('preflights the generic CLI Skill before updating any managed Skill', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wuying-skills-generic-conflict-'));
  const result = await installCodex({ scope: 'user' }, home);
  const target = join(home, '.agents/skills/wuying-cli');
  await writeFile(result.skills[0].skillPath, 'keep old managed instructions');
  await unlink(join(target, '.wuying-cli-managed'));
  await writeFile(join(target, 'SKILL.md'), 'customer CLI Skill');
  await assert.rejects(installCodex({ scope: 'user' }, home), { code: 'CONFLICT' });
  assert.equal(await readFile(result.skills[0].skillPath, 'utf8'), 'keep old managed instructions');
  assert.equal(await readFile(join(target, 'SKILL.md'), 'utf8'), 'customer CLI Skill');
});

test('preflights both destinations before modifying an existing installation', async () => {
  const home = await mkdtemp(join(tmpdir(), 'wuying-skills-conflict-'));
  const parent = join(home, '.agents/skills');
  await mkdir(join(parent, 'wuying-cloud-resources'), { recursive: true });
  await writeFile(join(parent, 'wuying-cloud-resources/SKILL.md'), 'customer version');
  await assert.rejects(installCodex({ scope: 'user' }, home), { code: 'CONFLICT' });
  await assert.rejects(access(join(parent, 'wuying-remote-desktop')), { code: 'ENOENT' });
  assert.equal(await readFile(join(parent, 'wuying-cloud-resources/SKILL.md'), 'utf8'), 'customer version');
});

test('refuses linked managed files and reference directories without following them', async () => {
  for (const linked of ['SKILL.md', 'references', '.wuying-cli-managed']) {
    const home = await mkdtemp(join(tmpdir(), 'wuying-skills-link-'));
    const target = join(home, '.agents/skills/wuying-cloud-resources');
    const outside = join(home, 'outside');
    await mkdir(target, { recursive: true });
    await writeFile(join(target, '.wuying-cli-managed'), 'wuying-cli-v1\n');
    if (linked === 'references') await mkdir(outside);
    else await writeFile(outside, linked === '.wuying-cli-managed' ? 'wuying-cli-v1\n' : 'keep');
    if (linked === '.wuying-cli-managed') await (await import('node:fs/promises')).unlink(join(target, linked));
    await symlink(outside, join(target, linked));
    await assert.rejects(installCodex({ scope: 'user' }, home), { code: 'CONFLICT' });
    if (linked !== 'references') assert.equal(await readFile(outside, 'utf8'), linked === '.wuying-cli-managed' ? 'wuying-cli-v1\n' : 'keep');
  }
});
