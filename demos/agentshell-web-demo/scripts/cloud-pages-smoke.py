"""Read original cloud pages in an isolated authorized Chrome, retaining metadata only.

--live-password reuses browser-smoke's no-echo stdin credential reader, launches a
new temporary Chrome and logs in through the unchanged enterprise form. Existing
Chrome can be selected explicitly with --port. No asset mutations are performed.
Only reviewed action literals, real HTTP status, closed error codes, known schema
types/counts and route booleans are retained. No response body, dynamic key list,
URLs, credentials, DOM text or screenshots are written.
"""
import argparse
import asyncio
import base64
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
from urllib.parse import parse_qs, urlsplit
import urllib.request

import websockets

ROOT = Path(__file__).resolve().parent.parent
SPEC = importlib.util.spec_from_file_location('safe_login_smoke', ROOT / 'scripts/browser-smoke.py')
LOGIN = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(LOGIN)
SOURCE = (ROOT / 'sdk-compat/cloud-pages-contract.mjs').read_text()
ACTIONS = frozenset(action for group in re.findall(r'actions:\s*\[([^]]*)\]', SOURCE)
                    for action in re.findall(r"'([A-Za-z][A-Za-z0-9]+)'", group))
if len(ACTIONS) != 54:
    raise RuntimeError('The reviewed cloud action contract changed')
ROUTES = ('/agent-kit/', '/skills/marketplace', '/skills/my-skills',
          '/knowledge/personal-space', '/knowledge/team-space', '/knowledge/my-files',
          '/knowledge/enterprise', '/enterprise-apps')
USAGE_ROUTES = ('/settings/usage', '/settings/personal-usage')
CODES = frozenset(('200', 'Success', 'SUCCESS', 'NOT_LOGIN', 'NotLoginUser',
                   'InvalidLoginToken', 'IllegalLoginToken', 'ExpiredLoginToken',
                   'InvalidSession', 'InvalidSessionToken', 'ExpiredSessionToken',
                   'IllegalSessionToken', 'Forbidden', 'Forbidden.TemplatePolicy',
                   'NoPermission', 'AccessDenied', 'InvalidAccessKeyId',
                   'InvalidAction', 'InvalidAction.NotFound', 'InvalidParameter',
                   'MissingParameter', 'InternalError', 'ServiceUnavailable',
                   'Throttling', 'Throttling.User', 'TemplateNotFound',
                   'ResourceNotFound', 'UnsupportedOperation', 'PermissionDenied',
                   'CloudDisk.InvalidFileResponse'))
SCHEMA = ('Data', 'Items', 'Files', 'Categories', 'KnowledgeSpaces', 'Spaces', 'Skills',
          'InstalledSkills', 'WyDrives', 'CdsDriveModels', 'Tasks', 'TotalCount', 'Count',
          'NextToken', 'NextCursor', 'PartialResult', 'AllowUserCreateAvatar', 'SkillList',
          'Skill', 'List', 'Records', 'Result', 'Groups', 'PackageBills',
          'Deductions', 'PointsConsumptionList')
COMMANDS = ('pop_proxy', 'pop_list_agent_instances', 'wydrive_get_drive',
            'get_installation_id', 'cds_is_physical_cloud_desktop', 'detect_desktop_id',
            'detect_cloud_agent_instance_id', 'wydrive_list_transfer_spaces',
            'wydrive_list_knowledge_categories')


def kind(value):
    if value is None: return 'null'
    if isinstance(value, bool): return 'boolean'
    if isinstance(value, list): return 'array'
    if isinstance(value, dict): return 'object'
    if isinstance(value, str): return 'string'
    if isinstance(value, (int, float)): return 'number'
    return 'unknown'


def semantic_schema(body, action):
    def field(obj, name):
        return obj.get(name, obj.get(name[0].lower() + name[1:])) if isinstance(obj, dict) else None
    if action == 'GetAgentTemplatePolicy':
        return {'schemaVerified': any(isinstance(field(obj, 'AllowUserCreateAvatar'), bool)
                                     for obj in (body, field(body, 'Data')))}
    if action in ('QueryAgentWyUserPointsConsumptionInfo', 'QueryAgentWyUserPointsConsumptionReportData',
                  'AnonymousDescribeRunIdDeductions', 'DescribeDeductionSummary', 'DescribePackageBills'):
        result = field(body, 'Result')
        if not isinstance(result, dict): result = body
        data = field(result, 'Data')
        if action == 'QueryAgentWyUserPointsConsumptionReportData': rows = data
        else:
            key = {'QueryAgentWyUserPointsConsumptionInfo': 'PointsConsumptionList',
                   'AnonymousDescribeRunIdDeductions': 'Deductions',
                   'DescribeDeductionSummary': 'Groups', 'DescribePackageBills': 'PackageBills'}[action]
            rows = field(data if isinstance(data, dict) else result, key)
        return {'schemaVerified': isinstance(rows, list),
                **({'schemaRowCount': len(rows)} if isinstance(rows, list) else {})}
    direct = {'ListAgentTemplates': 'Data', 'ListAgentTemplateCategories': 'Data',
              'DescribeUserPdsDrives': 'CdsDriveModels', 'DescribeUserCdsDrives': 'CdsDriveModels',
              'DescribeWyDrives': 'WyDrives', 'DescribeWyDriveFiles': 'Files',
              'AnonymousListAgentKnowledgeSpaces': 'Data', 'AnonymousListKnowledgeFiles': 'Data',
              'DescribeMindCenterCloudDiskFiles': 'Files'}
    if action in direct:
        rows = field(body, direct[action])
        return {'schemaVerified': isinstance(rows, list), **({'schemaRowCount': len(rows)} if isinstance(rows, list) else {})}
    if action == 'ListCategories':
        rows = field(body, 'Categories')
        if isinstance(rows, dict): rows = field(rows, 'Category')
        return {'schemaVerified': isinstance(rows, list), **({'schemaRowCount': len(rows)} if isinstance(rows, list) else {})}
    if action in ('ListSkills', 'ListPersonalSkills', 'ListInstalledSkills', 'ListAgentAuthedSkills'):
        queue = [(body, 0)]
        while queue:
            value, depth = queue.pop(0)
            if isinstance(value, list): return {'schemaVerified': True, 'schemaRowCount': len(value)}
            if isinstance(value, dict) and depth < 3:
                for key in ('Skills', 'InstalledSkills', 'SkillList', 'Skill', 'Items', 'Data', 'List', 'Records', 'Result'):
                    child = field(value, key)
                    if isinstance(child, (dict, list)): queue.append((child, depth + 1))
        return {'schemaVerified': False}
    return {'schemaVerified': None}


def response_metadata(response, action=None):
    raw = body = None
    try:
        raw = base64.b64decode(response['body']) if response.get('base64Encoded') else response['body']
        if len(raw) > 2 * 1024 * 1024:
            return {'state': 'size-limit'}
        body = json.loads(raw)
        if not isinstance(body, dict):
            return {'state': 'invalid-shape', 'rootType': kind(body)}
        code = body.get('Code', body.get('code'))
        if code is None or code == '': code_state = 'absent'
        elif isinstance(code, str) and code in CODES: code_state = code
        else: code_state = 'unrecognized'
        result = {'state': 'decoded', 'code': code_state, 'codeType': kind(code),
                  'businessSucceeded': code is None or code == '' or code in ('200', 'Success', 'SUCCESS'),
                  'shape': {}, 'counts': {}}
        result.update(semantic_schema(body, action))
        for slot, container in [('root', body), ('data', body.get('Data', body.get('data')))]:
            if not isinstance(container, dict):
                result['shape'][slot] = kind(container)
                if isinstance(container, list): result['counts'][slot] = len(container)
                continue
            for known in SCHEMA:
                value = container.get(known, container.get(known[0].lower() + known[1:]))
                if value is None: continue
                label = slot + '.' + known
                result['shape'][label] = kind(value)
                if isinstance(value, list): result['counts'][label] = len(value)
                elif known in ('TotalCount', 'Count'):
                    if isinstance(value, str) and re.fullmatch(r'[0-9]{1,15}', value): value = int(value)
                    if isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 2**53 - 1:
                        result['counts'][label] = value
        return result
    except (ValueError, TypeError, KeyError):
        return {'state': 'decode-error'}
    finally:
        del raw, body


async def inspect(port, evidence, live_password=False, hold_seconds=3600, routes=ROUTES):
    with urllib.request.urlopen(f'http://127.0.0.1:{port}/json', timeout=5) as response:
        pages = json.load(response)
    page = next(p for p in pages if p['type'] == 'page')
    report = {'mode': 'original_ui_cloud_read_only', 'loginSucceeded': None,
              'mutationsSubmitted': 0, 'routes': [], 'transactions': [],
              'browserExceptions': 0, 'browserErrorCount': 0}
    login_input = LOGIN.LoginInput()
    try:
        async with websockets.connect(page['webSocketDebuggerUrl'], max_size=6 * 1024 * 1024, max_queue=64) as socket:
            sequence, phase = 0, 'login'
            requests, pending, ready = {}, {}, []

            def observe(event):
                method, params = event.get('method'), event.get('params', {})
                if method == 'Runtime.exceptionThrown': report['browserExceptions'] += 1
                elif method == 'Runtime.consoleAPICalled' and params.get('type') == 'error': report['browserErrorCount'] += 1
                elif method == 'Network.requestWillBeSent':
                    request = params.get('request', {})
                    parts = urlsplit(request.get('url', ''))
                    action = parse_qs(parts.query).get('Action', [''])[0]
                    if action not in ACTIONS and request.get('postData'):
                        action = parse_qs(request['postData']).get('Action', [''])[0]
                    if action in ACTIONS and parts.scheme in ('https', 'http'):
                        requests[params['requestId']] = {'action': action, 'phase': phase}
                        if len(requests) > 64: requests.pop(next(iter(requests)))
                elif method == 'Network.responseReceived':
                    metadata = requests.pop(params['requestId'], None)
                    if metadata:
                        pending[params['requestId']] = {**metadata, 'httpStatus': params['response']['status']}
                elif method == 'Network.loadingFinished':
                    metadata = pending.pop(params['requestId'], None)
                    if metadata: ready.append((params['requestId'], metadata))
                elif method == 'Network.loadingFailed':
                    metadata = requests.pop(params['requestId'], pending.pop(params['requestId'], None))
                    if metadata:
                        report['transactions'].append({**metadata, 'state': 'network-failed',
                            'corsFailure': bool(params.get('corsErrorStatus')),
                            'blocked': bool(params.get('blockedReason'))})

            async def call(method, params=None):
                nonlocal sequence
                sequence += 1
                current = sequence
                await socket.send(json.dumps({'id': current, 'method': method, 'params': params or {}}))
                while True:
                    event = json.loads(await asyncio.wait_for(socket.recv(), 30))
                    observe(event)
                    if event.get('id') == current:
                        if 'error' in event: raise LOGIN.SmokeFailure('Cloud inspection CDP command failed')
                        return event.get('result', {})

            async def evaluate(expression):
                result = await call('Runtime.evaluate', {'expression': expression,
                    'awaitPromise': True, 'returnByValue': True, 'timeout': 20000})
                if result.get('exceptionDetails'): raise LOGIN.SmokeFailure('Cloud inspection expression failed')
                return result.get('result', {}).get('value')

            async def drain():
                await evaluate('true')
                while ready:
                    request_id, metadata = ready.pop(0)
                    try:
                        body = await call('Network.getResponseBody', {'requestId': request_id})
                        metadata.update(response_metadata(body, metadata['action']))
                        del body
                    except LOGIN.SmokeFailure:
                        metadata['state'] = 'body-unavailable'
                    report['transactions'].append(metadata)
                    del report['transactions'][:-256]

            async def until(expression, seconds=60):
                deadline = time.monotonic() + seconds
                while time.monotonic() < deadline:
                    result = await evaluate(expression)
                    if result: return result
                    await asyncio.sleep(.25)
                raise LOGIN.SmokeFailure('Original cloud page readiness deadline')

            async def fill(selector, value):
                await evaluate('document.querySelector(' + json.dumps(selector) + ').focus()')
                await call('Input.insertText', {'text': value})

            await call('Runtime.enable')
            await call('Page.enable')
            await call('Network.enable', {'maxPostDataSize': 0, 'maxResourceBufferSize': 3 * 1024 * 1024})
            if live_password:
                credentials = login_input.credentials()
                try:
                    # Stagger independent logins without writing or printing credentials.
                    await asyncio.sleep(3.5)
                    await call('Page.navigate', {'url': 'http://127.0.0.1:3016/'})
                    await until("!!document.querySelector('#enterprise-domain')")
                    await fill('#enterprise-domain', credentials['loginIdentifier'])
                    await evaluate("document.querySelector('#enterprise-domain').closest('form').requestSubmit()")
                    await until("!!document.querySelector('#enterprise-password')")
                    await fill('#enterprise-user', credentials['endUserId'])
                    await fill('#enterprise-password', credentials['password'])
                finally:
                    credentials.clear()
                await until("!document.querySelector('#enterprise-password').closest('form').querySelector('button[type=submit]').disabled")
                await evaluate("document.querySelector('#enterprise-password').closest('form').requestSubmit()")
                await until("!document.querySelector('#enterprise-password') && !!document.querySelector('[data-conversation-composer-input],[data-testid=message-composer]')", 90)
                report['loginSucceeded'] = True
                print(json.dumps({'event': 'READY_FOR_CLOUD_PAGE_INSPECTION', 'chromeDebugPort': port,
                                  'expiresAfterSeconds': hold_seconds}), flush=True)
            else:
                report['loginSucceeded'] = await evaluate("!document.querySelector('#enterprise-password') && !document.querySelector('#enterprise-domain')")
                if not report['loginSucceeded']: raise LOGIN.SmokeFailure('An authenticated isolated browser is required')
            await drain()
            for route in routes:
                phase = route
                before = len(report['transactions'])
                errors_before = report['browserErrorCount']
                await evaluate("history.pushState(null,''," + json.dumps(route) + ");dispatchEvent(new PopStateEvent('popstate'));true")
                # Wait through asynchronous data hooks; never count rendering as business success.
                for _ in range(20):
                    await asyncio.sleep(.5)
                    await drain()
                state = await evaluate("(()=>{const text=document.body.innerText;return {routeMatched:location.pathname===" + json.dumps(route) + ",loginVisible:!!document.querySelector('#enterprise-password'),rendered:!!document.querySelector('main')&&text.length>40,errorBoundary:/Something went wrong|Minified React error|发生了意外错误/.test(text),errorNotice:/加载失败|请求失败|无法加载|failed to load|not supported|SDK_UNSUPPORTED/i.test(text)}})()")
                report['routes'].append({'route': route, **state, 'observedCloudResponses': len(report['transactions']) - before,
                    'verifiedBusinessResponses': sum(row.get('httpStatus') == 200 and row.get('businessSucceeded') is True and row.get('schemaVerified') is True for row in report['transactions'][before:]),
                    'browserErrors': report['browserErrorCount'] - errors_before})
                evidence.joinpath('cloud-pages.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
                print(json.dumps({'route': route, 'cloudResponses': len(report['transactions']) - before,
                                  'errorNotice': state['errorNotice']}), flush=True)
            phase = 'hold'
            await evaluate("history.pushState(null,'','/');dispatchEvent(new PopStateEvent('popstate'));true")
            await drain()
            report['commands'] = await evaluate("(async()=>{const allowed=" + json.dumps(COMMANDS) + ";const d=await window.__AGENTSHELL_DEMO_DIAGNOSTICS__({commandsOnly:true});return d.commands.filter(x=>allowed.includes(x.command)).map(({command,started,resolved,rejected,lastCode})=>({command,started,resolved,rejected,lastCode}))})()")
            evidence.joinpath('cloud-pages.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
            print(json.dumps({'event': 'CLOUD_PAGE_SWEEP_COMPLETED', 'routeCount': len(report['routes']),
                              'cloudResponses': len(report['transactions']), 'mutationsSubmitted': 0}), flush=True)
            if live_password:
                await LOGIN.hold_with_event_drain(login_input.hold(hold_seconds), drain)
    finally:
        login_input.restore()
        evidence.joinpath('cloud-pages.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')


async def main(args):
    evidence = Path(args.evidence_dir).resolve()
    evidence.mkdir(parents=True, exist_ok=True)
    if args.port:
        await inspect(args.port, evidence, routes=USAGE_ROUTES if args.usage_only else ROUTES)
        return
    profile = Path(tempfile.mkdtemp(prefix='agentshell-cloud-pages-'))
    process = None
    try:
        process = subprocess.Popen([LOGIN.CHROME, '--headless=new', '--disable-gpu', '--no-first-run',
            '--no-default-browser-check', '--disable-background-networking', '--disable-sync',
            '--disable-save-password-bubble', '--disable-features=PasswordManager,PasswordLeakDetection,AutofillServerCommunication',
            '--remote-debugging-port=0', f'--user-data-dir={profile}', 'about:blank'],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        deadline = time.monotonic() + 20
        while not profile.joinpath('DevToolsActivePort').exists():
            if process.poll() is not None or time.monotonic() > deadline:
                raise LOGIN.SmokeFailure('Isolated cloud Chrome did not start')
            await asyncio.sleep(.1)
        port = int(profile.joinpath('DevToolsActivePort').read_text().splitlines()[0])
        await inspect(port, evidence, live_password=True, hold_seconds=args.hold_seconds,
                      routes=USAGE_ROUTES if args.usage_only else ROUTES)
    finally:
        if process:
            process.terminate()
            try: process.wait(timeout=5)
            except subprocess.TimeoutExpired: process.kill(); process.wait()
        shutil.rmtree(profile, ignore_errors=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    entry = parser.add_mutually_exclusive_group(required=True)
    entry.add_argument('--port', type=int)
    entry.add_argument('--live-password', action='store_true')
    parser.add_argument('--evidence-dir', default=str(ROOT / 'evidence/cloud-pages-isolated'))
    parser.add_argument('--hold-seconds', type=int, default=3600, choices=range(60, 3601), metavar='60..3600')
    parser.add_argument('--usage-only', action='store_true', help='Read only the two unchanged usage pages')
    arguments = parser.parse_args()
    if arguments.port in (53843, 56120): parser.error('Reserved concurrent test browser')
    try:
        asyncio.run(main(arguments))
    except LOGIN.SmokeFailure as failure:
        print('Cloud page smoke failed: ' + str(failure), file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        sys.exit(130)
    except Exception as failure:
        print(json.dumps(LOGIN.unexpected_failure_metadata(failure)), file=sys.stderr)
        sys.exit(1)
