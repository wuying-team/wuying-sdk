import {readFileSync, readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, '../js-sdk/package.json'));
const ts = require('typescript');
const go = readdirSync(path.join(root, 'manager')).filter(p => p.endsWith('.go') && !p.endsWith('_test.go'))
  .map(p => readFileSync(path.join(root, 'manager', p), 'utf8')).join('\n');
let total = 0;
// Current cross-platform root Client managers; AspManager owns browser DOM/ASP
// integration and deliberately has no Go counterpart.
for (const kind of ['agent', 'conversation', 'attachment', 'workspace', 'runtime', 'skill', 'credit']) {
  const js = readFileSync(path.join(root, `../js-sdk/src/manager/${kind}-manager.ts`), 'utf8');
  const type = kind.split('-').map(n => n[0].toUpperCase() + n.slice(1)).join('') + 'Manager';
  const source = ts.createSourceFile(kind + '.ts', js, ts.ScriptTarget.Latest, true);
  const manager = source.statements.find(n => ts.isClassDeclaration(n) && n.name?.text === type);
  if (!manager) throw Error('No Node class found for ' + type);
  const wanted = [...new Set(manager.members.filter(n => ts.isMethodDeclaration(n) &&
    !n.modifiers?.some(m => [ts.SyntaxKind.PrivateKeyword, ts.SyntaxKind.ProtectedKeyword, ts.SyntaxKind.StaticKeyword].includes(m.kind)))
    .map(n => n.name.getText(source)))];
  const actual = [...go.matchAll(new RegExp(`func\\s+\\([^)]*\\*${type}\\)\\s+(\\w+)\\s*\\(`, 'g'))].map(m => m[1].toLowerCase());
  if (!wanted.length) throw Error('No Node methods found for ' + type);
  const missing = wanted.filter(n => !actual.includes(n.toLowerCase()));
  if (missing.length) throw Error(kind + ' Manager missing: ' + missing.join(', '));
  console.log(`${type}: ${wanted.length} JS methods covered`);
  total += wanted.length;
}
console.log(`PASS: ${total} methods (name coverage; behavior is verified separately)`);
