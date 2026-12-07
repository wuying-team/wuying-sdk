#!/usr/bin/env python3
"""Read-only frozen Node public-source inventory check, never a behavior verdict.

Run from any directory. --repo can point at a separate checkout for audit probes.
The reviewed JSON owns explicit JVM bindings; this script cannot infer parity from
matching names, run tests, or turn source coverage into service acceptance.
"""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import sys


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def java_code(text):
    """Blank comments and literals while preserving line numbers for declarations."""
    token = re.compile(r'//[^\n]*|/\*[\s\S]*?\*/|"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'')
    return token.sub(lambda match: re.sub(r'[^\n]', ' ', match.group()), text)


def public_declaration(code, anchor):
    symbol = re.escape(anchor['symbol'])
    if anchor['kind'] == 'type':
        pattern = r'\bpublic\s+(?:(?:final|abstract|static)\s+)*(?:class|interface|enum)\s+' + symbol + r'\b'
    elif anchor['kind'] == 'method':
        pattern = r'\bpublic\b[^;{}]*?\b' + symbol + r'\s*\('
    elif anchor['kind'] == 'field':
        pattern = r'\bpublic\b[^;{}()]*?\b' + symbol + r'\b[^;{}()]*;'
    else:
        raise ValueError('unknown Java anchor kind: ' + str(anchor['kind']))
    return re.search(pattern, code)


def disk_path(repo, name):
    # 清单保留历史路径；默认映射到新目录，另行指定的旧 checkout 仍可校验。
    legacy = repo / name
    if legacy.exists():
        return legacy
    prefix, _, suffix = name.partition('/')
    current = {'wuying-sdk-nodejs': 'js-sdk', 'wuying-sdk-java': 'java-sdk',
               'wuying-sdk-go': 'go-sdk'}.get(prefix, prefix)
    return repo / current / suffix


def root_export_names(repo):
    """Expand the frozen root's named exports and its three direct type barrels.

    Their complete source set is separately SHA-checked, so an unsupported future
    TypeScript export syntax cannot silently move the frozen baseline forward.
    """
    root = disk_path(repo, 'wuying-sdk-nodejs/src')
    source = (root / 'index.ts').read_text()
    names = []
    for body in re.findall(r'export\s+(?:type\s+)?\{([^}]+)\}\s+from', source):
        names.extend(re.split(r'\s+as\s+', item.strip())[-1]
                     for item in body.split(',') if item.strip())
    for module in re.findall(r'export\s+(?:type\s+)?\*\s+from\s+[\'"]([^\'"]+)', source):
        module_source = (root / (module + '.ts')).read_text()
        names.extend(re.findall(r'^export\s+(?:declare\s+)?(?:interface|type|class|enum|function|const)\s+(\w+)',
                                module_source, re.M))
    return names


def verify(repo, ledger):
    errors, java_cache = [], {}
    expected = ledger['nodeSourceSha256']
    source_root = disk_path(repo, 'wuying-sdk-nodejs/src')
    actual = {'wuying-sdk-nodejs/src/' + path.relative_to(source_root).as_posix()
              for path in source_root.rglob('*') if path.is_file()}
    if actual != set(expected):
        errors.append('Node source set changed: added=%s removed=%s' %
                      (sorted(actual-set(expected)), sorted(set(expected)-actual)))
    for name, sha in expected.items():
        path = disk_path(repo, name)
        if not path.is_file() or digest(path) != sha:
            errors.append('Node frozen source changed/missing: ' + name)

    root_names = root_export_names(repo)
    listed_names = [entry['name'] for entry in ledger['surfaces']['rootExports']]
    if len(root_names) != len(set(root_names)) or set(root_names) != set(listed_names):
        errors.append('Root export inventory differs from Node index.ts/type barrels')

    counts = {}
    for group, entries in ledger['surfaces'].items():
        if len(entries) != ledger['expectedEntryCounts'].get(group):
            errors.append('Inventory count changed without reviewed scope: ' + group)
        names = [entry['name'] for entry in entries]
        if len(names) != len(set(names)):
            errors.append('Duplicate inventory key in ' + group)
        counts[group] = dict(Counter(entry['classification'] for entry in entries))
        for entry in entries:
            key = group + '.' + entry['name']
            if entry['classification'] == 'missing':
                errors.append('Unresolved Java binding: ' + key)
            if entry['classification'] in ('jvm-binding', 'not-applicable-pure-jvm', 'internal-node-helper') and not entry.get('binding'):
                errors.append('Missing binding/scope explanation: ' + key)
            if entry['classification'] in ('mapped-source', 'jvm-binding') and not entry.get('java'):
                errors.append('Missing Java declaration anchors: ' + key)
            for anchor in entry.get('java', []):
                path = disk_path(repo, anchor['file'])
                if not path.is_file():
                    errors.append('Missing Java source: ' + key + ': ' + anchor['file'])
                    continue
                if anchor['file'] not in java_cache:
                    java_cache[anchor['file']] = java_code(path.read_text())
                if not public_declaration(java_cache[anchor['file']], anchor):
                    errors.append('Missing public Java %s %s: %s (%s)' %
                                  (anchor['kind'], anchor['symbol'], key, anchor['file']))
            for evidence in entry.get('evidenceReferences', []):
                if not disk_path(repo, evidence).is_file():
                    errors.append('Missing referenced evidence source: ' + key + ': ' + evidence)
    if ledger['sourceMappingOnly'] is not True:
        errors.append('Inventory must not claim behavior verification')
    return {'result': 'FAIL' if errors else 'SOURCE_MAPPING_OK',
            'sourceMappingOnly': True,
            'meaning': 'Frozen Node source and reviewed Java declarations only; no test execution or service-acceptance inference.',
            'counts': counts, 'errors': errors}


def main():
    module = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', type=Path, default=module.parent)
    parser.add_argument('--ledger', type=Path, default=module/'docs/node-public-surface.json')
    args = parser.parse_args()
    try:
        result = verify(args.repo.resolve(), json.loads(args.ledger.read_text()))
    except (OSError, ValueError, KeyError) as exc:
        print(json.dumps({'result': 'FAIL', 'error': str(exc)}))
        return 1
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return int(bool(result['errors']))


if __name__ == '__main__':
    sys.exit(main())
