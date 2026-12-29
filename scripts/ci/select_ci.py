#!/usr/bin/env python3
"""Resolve a fixed Git range once and emit the same selection to Aone and GitHub."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess

import cicd_v2 as ci

MANUAL_TRIGGERS = {"MANUAL", "API", "AGENT"}


def git(*args):
    result = subprocess.run(["git", *args], cwd=ci.ROOT, text=True, capture_output=True)
    ci.require(result.returncode == 0, "无法解析 CI Git 范围：" + " ".join(args[:2]))
    return result.stdout.strip()


def resolve_range(environment):
    head = git("rev-parse", "HEAD")
    ci.require(ci.is_hex(head, 40), "CI HEAD 非法")
    expected = environment.get("CI_EXPECTED_HEAD", "")
    if expected:
        ci.require(expected == head, "CI 检出提交与事件提交不一致")
    if environment.get('CI_MANUAL_PROMOTION') == 'true':
        ci.require(environment.get('CI_MODE') == 'certification'
                   and environment.get('CI_CERTIFICATION_ISSUER') == 'ci-certify'
                   and environment.get('CI_TRIGGER_MODE') == 'MANUAL'
                   and environment.get('CI_FORCE_FULL') == 'true'
                   and environment.get('CI_PROMOTION_EXPECTED_SHA') == expected == head,
                   '手动晋级需要确认当前 master 完整 SHA 并做全量认证')
        ci.require(git('ls-remote', '--exit-code', 'origin', 'refs/heads/master') == head + '\trefs/heads/master',
                   'master 已变化，请重新确认晋级范围')
        base = git('rev-parse', head + '^1')
    elif environment.get('CI_CERTIFICATION_ISSUER') == 'request-github-promotion':
        import promotion_project as project
        ci.require(environment.get('CI_MODE') == 'certification' and environment.get('CI_FORCE_FULL') == 'true'
                   and environment.get('CI_PROMOTION_REPO') == project.INTERNAL_REPOSITORY
                   and environment.get('CI_PROMOTION_BRANCH') == 'master' and expected == head,
                   '晋级只接受本仓 master 的固定提交和全量认证')
        ci.require(project.authorized_request(environment.get('CI_TRIGGER_MODE'), head,
                                             environment.get('CI_PROMOTION_EXPECTED_SHA'),
                                             environment.get('CI_AGENT_TASK_APPROVED')),
                   '晋级须人工发起或由本次获授权的 Agent 发起，且 SHA 必须一致')
        ci.require(git('ls-remote', '--exit-code', 'origin', 'refs/heads/master') == head + '\trefs/heads/master',
                   'master 已变化，请重新确认晋级范围')
        # 此基线仅用于本次合入的格式检查；全量任务不依赖路径选择，公开差异由晋级子任务计算。
        base = git('rev-parse', head + '^1')
    elif environment.get("GITHUB_EVENT_PATH"):
        event = json.loads(Path(environment["GITHUB_EVENT_PATH"]).read_text())
        kind = environment["GITHUB_EVENT_NAME"]
        if kind == "pull_request":
            base = git("merge-base", event["pull_request"]["base"]["sha"], head)
        elif kind == "push":
            base = event.get("before", "")
        else:
            base = environment.get("CI_BASE") or git("rev-parse", head + "^1")
    elif environment.get("CI_MODE") == "change" and environment.get("CI_TRIGGER_MODE") not in MANUAL_TRIGGERS:
        base = environment.get("CI_MR_BASE", "")
        if not base:
            git("fetch", "--no-tags", "origin", "refs/heads/master:refs/remotes/origin/master")
            base = git("merge-base", "refs/remotes/origin/master", head)
    else:
        base = environment.get("CI_BASE", "")
    ci.require(ci.is_hex(base, 40) and base != "0" * 40 and base != head, "缺少可靠的 CI 比较基线")
    git("cat-file", "-e", base + "^{commit}")
    return base, head


def select(base, head, *, full=False, certification=False):
    result = ci.impact(ci.git_paths(base, head))
    result["range"] = {"base": base, "head": head}
    result["scope"] = "documentation" if result["documentationOnly"] and not full else "full"
    if full or (certification and result["scope"] == "full"):
        config = ci.load_tasks()
        result["aoneParams"] = dict.fromkeys(result["aoneParams"], True)
        result["selected"] = [{"task": task, "owner": definition["owner"],
                               "responsibility": definition["responsibility"],
                               "commands": definition["commands"], "reasons": ["full-certification"]}
                              for task, definition in config["tasks"].items() if definition["change"]]
        result["skipped"] = []
        result["github"] = dict.fromkeys(result["github"], True)
        result["security"] = dict.fromkeys(result["security"], True)
    elif certification:
        # 覆盖自全量基线以来的累计文档变化，不只检查最后一次 push。
        for parameter in ("run_docs", "run_docs_site", "run_changelog"):
            result["aoneParams"][parameter] = True
    synchronize_tasks(result)
    # Release plans can require an artifact even when only version/docs changed.
    for path in result["changedPaths"]:
        renewal = re.fullmatch(r'releases/reauthorizations/(\d{8}\.[1-9]\d*)/[a-f0-9]{40}\.json', path)
        if re.fullmatch(r"releases/\d{8}\.\d+\.json", path) or renewal:
            plan_path = 'releases/' + renewal[1] + '.json' if renewal else path
            shown = subprocess.run(["git", "show", head + ":" + plan_path], cwd=ci.ROOT, capture_output=True)
            if shown.returncode:  # A deleted plan has no publishable candidate.
                continue
            plan = json.loads(shown.stdout)
            ci.require(plan.get("status") == "planned" and isinstance(plan.get("packages"), list), "Release Plan 选择非法")
            areas = {"js-sdk": ["node"], "cli": ["cli", "node"], "java-sdk": ["java"], "go-mobile": ["go", "android", "ios"]}
            for package in plan["packages"]:
                ci.require(package.get("unit") in areas and isinstance(package.get("publishRequired"), bool), "发布单元选择非法")
                if package["publishRequired"]:
                    for area in areas[package["unit"]]:
                        result["github"][area] = True
            result["github"]["release"] = True
            # The release gate requires all three fixed-source CodeQL results.
            result['security'] = dict.fromkeys(result['security'], True)
    return result


def synchronize_tasks(result):
    config = ci.load_tasks()
    existing = {item['task']: item for item in result['selected']}
    selected = []
    skipped = []
    for task, definition in config['tasks'].items():
        if not definition['change']:
            continue
        if result['aoneParams'][definition['aoneParam']]:
            selected.append(existing.get(task, {'task': task, 'owner': definition['owner'],
                            'responsibility': definition['responsibility'], 'commands': definition['commands'],
                            'reasons': ['explicit-pipeline-selection']}))
        else:
            skipped.append(task)
    result['selected'], result['skipped'] = selected, skipped


def emit(result, environment):
    values = {**result["aoneParams"], **result["github"], "scope": result["scope"],
              "base_sha": result["range"]["base"], "head_sha": result["range"]["head"],
              "selection": json.dumps(result, ensure_ascii=True, separators=(",", ":"))}
    values.update({"security_" + language.replace("-", "_"): flag for language, flag in result["security"].items()})
    for key, value in values.items():
        value = str(value).lower() if isinstance(value, bool) else str(value)
        ci.require("\n" not in value, "CI output 不允许换行")
        if environment.get("AONE_CI_OUTPUTS"):
            destination = Path(environment["AONE_CI_OUTPUTS"])
            destination.mkdir(parents=True, exist_ok=True)
            (destination / key).write_text(value)
        if environment.get("GITHUB_OUTPUT"):
            with open(environment["GITHUB_OUTPUT"], "a") as stream:
                stream.write(key + "=" + value + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base"); parser.add_argument("--head")
    parser.add_argument("--full", action="store_true")
    parser.add_argument("--output", default=".ci-results/selection.json")
    args = parser.parse_args()
    try:
        ci.require(bool(args.base) == bool(args.head), "base/head 必须同时提供")
        base, head = (args.base, args.head) if args.base else resolve_range(os.environ)
        full = args.full or os.environ.get("CI_FORCE_FULL", "false").lower() == "true"
        result = select(base, head, full=full, certification=os.environ.get("CI_MODE") == "certification")
        if os.environ.get("CI_MODE") == "change" and os.environ.get("CI_TRIGGER_MODE") in MANUAL_TRIGGERS:
            for parameter in result["aoneParams"]:
                result["aoneParams"][parameter] = ci.normalize_aone_bool(os.environ["MANUAL_" + parameter.upper()])
            synchronize_tasks(result)
        ci.write_json(result, args.output)
        emit(result, os.environ)
    except (ci.ContractError, KeyError, ValueError) as error:
        raise SystemExit("CI selection failed: " + str(error)) from error


if __name__ == "__main__":
    main()
