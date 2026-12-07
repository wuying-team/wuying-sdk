#!/usr/bin/env python3
"""显式基线空白门禁；普通变更检查祖先范围，首迁检查完整导入树。"""
import argparse
import json
from pathlib import Path
import re
import subprocess


def check(root, base, head='HEAD', mode='changed'):
    if mode not in ('changed', 'import') or not re.fullmatch(r'[0-9a-f]{40}', base or '') or base == '0' * 40:
        raise ValueError('空白检查缺少有效的显式完整基线 SHA')
    for ref in (base, head):
        if subprocess.run(['git', 'cat-file', '-e', ref + '^{commit}'], cwd=root,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode:
            raise ValueError('空白检查提交不存在；必须取得确认过的基线，禁止猜测')
    if mode == 'changed' and subprocess.run(['git', 'merge-base', '--is-ancestor', base, head], cwd=root,
                                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode:
        raise ValueError('普通空白检查基线必须是来源提交的祖先')
    result = subprocess.run(['git', 'diff', '--check', base, head], cwd=root, capture_output=True)
    if result.returncode:
        # 不回显源码行：其中可能包含尚未通过敏感扫描的内容。
        raise ValueError('显式基线范围存在空白错误；git diff --check 未通过')


def commit_id(root, head):
    return subprocess.check_output(['git', 'rev-parse', '--verify', head + '^{commit}'],
                                   cwd=root, text=True, stderr=subprocess.DEVNULL).strip()


def validate_run_id(run_id):
    if not re.fullmatch(r'[1-9][0-9]*', run_id or ''):
        raise ValueError('基线制品必须绑定明确的运行 ID')


def load_record(root, path, head, run_id):
    validate_run_id(run_id)
    try:
        record = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        raise ValueError('无法读取父运行的空白基线制品') from None
    if (not isinstance(record, dict)
            or set(record) != {'schemaVersion', 'baseSha', 'headSha', 'runId'}
            or record['schemaVersion'] != 1 or record['runId'] != run_id
            or record['headSha'] != commit_id(root, head)
            or not isinstance(record['baseSha'], str)):
        raise ValueError('父运行空白基线制品的来源或运行 ID 不一致')
    return record['baseSha']


def write_record(root, path, base, head, run_id):
    validate_run_id(run_id)
    check(root, base, head)
    destination = Path(path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps({'schemaVersion': 1, 'baseSha': base,
                                      'headSha': commit_id(root, head), 'runId': run_id}) + '\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--base')
    source.add_argument('--from-record')
    parser.add_argument('--record')
    parser.add_argument('--run-id')
    parser.add_argument('--head', default='HEAD')
    parser.add_argument('--mode', choices=('changed', 'import'), default='changed')
    parser.add_argument('--fetch-origin', action='store_true')
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    base = load_record(root, args.from_record, args.head, args.run_id) if args.from_record else args.base
    if args.record and args.mode != 'changed':
        raise ValueError('只允许归档已通过的内网日常变更基线')
    if args.fetch_origin:
        if not re.fullmatch(r'[0-9a-f]{40}', base) or base == '0' * 40:
            raise ValueError('空白检查缺少有效的显式完整基线 SHA')
        shallow = subprocess.check_output(['git', 'rev-parse', '--is-shallow-repository'], cwd=root, text=True).strip()
        fetch = ['git', 'fetch', '--quiet', '--no-tags']
        if shallow == 'true':
            fetch.append('--unshallow')
        fetch.extend(['origin', base])
        if subprocess.run(fetch, cwd=root, capture_output=True).returncode:
            raise ValueError('空白检查无法取得显式内网基线；禁止猜测')
    check(root, base, args.head, args.mode)
    if args.record:
        write_record(root, args.record, base, args.head, args.run_id)
    print('显式基线空白检查通过：' + args.mode)


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        raise SystemExit('空白检查失败：' + str(error)) from None
