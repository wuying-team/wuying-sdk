"""Check the pinned original Shell login in isolated Chrome without real auth by default.

--live-password reads exactly one stdin JSON line: loginIdentifier, endUserId,
password. A TTY has ECHO disabled before READY_FOR_LOGIN_INPUT is printed;
echo stays off until process cleanup, including interruption. Non-TTY input is
read directly. Authentication bodies, tokens, populated password-form screenshots
and raw DOM dumps are never recorded. Only four known SDK Action names are
extracted transiently from POST forms. Only successful ListAgentInstances
responses may be read transiently, retaining Data length and TotalCount alone.
--hold-after-login optionally exposes the temporary Chrome debug port after a
successful login and waits for stdin 'close' or 600 seconds before reload/exit.
The hold drains CDP events once a second to keep the bounded socket queue live.
"""
import argparse
import asyncio
import base64
import json
import os
from pathlib import Path
import re
import select
import shutil
import signal
import subprocess
import sys
import tempfile
import termios
import time
from urllib.parse import parse_qs, urlsplit
import urllib.request

import websockets

ROOT = Path(__file__).resolve().parent.parent
CHROME = os.environ.get('CHROME_PATH', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
BASE_URL = os.environ.get('DEMO_URL', 'http://127.0.0.1:3016')
EVIDENCE = Path(os.environ.get('DEMO_EVIDENCE_DIR', str(ROOT / 'evidence')))
SOURCE = ROOT / '.cache' / 'shell' / 'src'
COMPOSER = '[data-conversation-composer-input],[data-testid="message-composer"]'
SAFE_ACTIONS = frozenset(('GetUserInfo', 'RefreshLoginToken', 'ConsumerUserGetExtToken', 'ListAgentInstances'))
FORM_ACTION = re.compile(r'(?:^|&)Action=(GetUserInfo|RefreshLoginToken|ConsumerUserGetExtToken|ListAgentInstances)(?:&|$)')


class SmokeFailure(RuntimeError):
    """A fixed credential-free diagnostic safe to print."""


class LoginInput:
    def __init__(self):
        self.fd = sys.stdin.fileno()
        self.terminal_state = None
        self.handlers = {}

    def restore(self):
        if self.terminal_state is not None:
            termios.tcsetattr(self.fd, termios.TCSANOW, self.terminal_state)
            self.terminal_state = None
        for signum, handler in self.handlers.items():
            signal.signal(signum, handler)
        self.handlers.clear()

    def interrupted(self, signum, _frame):
        self.restore()
        raise SystemExit(128 + signum)

    def credentials(self):
        if sys.stdin.isatty():
            self.terminal_state = termios.tcgetattr(self.fd)
            no_echo = self.terminal_state.copy()
            no_echo[3] &= ~(termios.ECHO | termios.ECHONL)
            termios.tcsetattr(self.fd, termios.TCSANOW, no_echo)
            for signum in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
                self.handlers[signum] = signal.signal(signum, self.interrupted)
            print('READY_FOR_LOGIN_INPUT', flush=True)
        # Read only this line, without a buffered read consuming hold-mode controls.
        line = bytearray()
        try:
            while len(line) <= 16384:
                byte = os.read(self.fd, 1)
                if not byte:
                    raise ValueError
                line.extend(byte)
                if byte == b'\n':
                    break
            if len(line) > 16384 or not line.endswith(b'\n'):
                raise ValueError
            value = json.loads(line)
            fields = {'loginIdentifier', 'endUserId', 'password'}
            if not isinstance(value, dict) or set(value) != fields:
                raise ValueError
            if any(not isinstance(value[key], str) or not value[key].strip()
                   or len(value[key]) > 4096 for key in fields):
                raise ValueError
            return value
        except (ValueError, TypeError):
            raise SmokeFailure('Expected one stdin JSON line with loginIdentifier, endUserId and password') from None
        finally:
            line.clear()

    async def hold(self, seconds=600):
        deadline = time.monotonic() + seconds
        control = bytearray()
        while time.monotonic() < deadline:
            if select.select([self.fd], [], [], 0)[0]:
                byte = os.read(self.fd, 1)
                if not byte:  # Closed input ends the optional interactive hold.
                    return
                control.extend(byte)
                if byte == b'\n':
                    if control.strip() != b'close':
                        raise SmokeFailure('Inspection control must be close')
                    return
                if len(control) > 16:
                    raise SmokeFailure('Inspection control must be close')
            else:
                await asyncio.sleep(.2)


async def hold_with_event_drain(hold, drain, interval=1):
    """Keep CDP receiving while awaiting the bounded, cancellable input hold."""
    hold_task = asyncio.create_task(hold)
    try:
        while not hold_task.done():
            await drain()
            await asyncio.wait({hold_task}, timeout=min(interval, 1))
        await hold_task
    finally:
        if not hold_task.done():
            hold_task.cancel()
        # The normal path above already propagates input failures. Cleanup must
        # await cancellation without replacing an independent transport failure.
        await asyncio.gather(hold_task, return_exceptions=True)


def unexpected_failure_metadata(failure):
    """No exception message/arguments, source text, paths, locals or credentials."""
    frames = []
    frame = failure.__traceback__
    while frame is not None:
        basename = Path(frame.tb_frame.f_code.co_filename).name
        if not re.fullmatch(r'[A-Za-z0-9_.-]{1,100}', basename):
            basename = '<source>'
        frames.append(f'{basename}:{frame.tb_lineno}')
        del frames[:-8]
        frame = frame.tb_next
    return {'exceptionClass': type(failure).__name__, 'locations': frames}


def original_translations():
    labels, errors = [], set()
    for locale in ('zh-CN', 'zh-TW', 'en', 'ja'):
        data = json.loads((SOURCE / 'i18n' / 'locales' / f'{locale}.json').read_text())
        labels.append({key: data['auth'][key] for key in (
            'enterpriseIdentifierPlaceholder', 'enterpriseAccountPlaceholder',
            'enterprisePasswordPlaceholder', 'next', 'back', 'login')})
        errors.update(value for value in data['auth']['errors'].values() if isinstance(value, str))
    return labels, errors


def diagnostic_allowlist():
    """Static original/adapter literals only; no SDK/provider error text."""
    messages, operations = set(), set()
    sources = list((SOURCE).rglob('*.tsx')) + list((SOURCE / 'lib').rglob('*.ts'))
    sources += list((ROOT / 'src' / 'platform').rglob('*.ts'))
    sources += [ROOT / 'src' / 'sdk' / 'native-runtime.ts']
    for path in sources:
        if '.test.' in path.name:
            continue
        source = path.read_text()
        messages.update(re.findall(r'''console\.error\(\s*["']([^"'\n]{1,180})["']''', source))
        for message in re.findall(r'''new Error\(\s*["']([^"'\n]{1,180})["']''', source):
            messages.add('Error: ' + message)
        for message in re.findall(r'''no\(\s*["'][A-Z_]+["']\s*,\s*["']([^"'\n]{1,180})["']''', source):
            messages.add('Error: ' + message)
        operations.update(re.findall(r'''case ["']([a-z][a-z0-9_]{1,79})["']\s*:''', source))
        operations.update(re.findall(r'''["']((?:agent_runtime_|agentcore_|agent_gateway_)[a-z0-9_]{1,70})["']''', source))
    return messages, operations


def safe_diagnostic(source, arguments, messages, operations):
    diagnostic = {'source': source, 'message': 'Browser error (details omitted)'}
    for argument in arguments:
        value = argument.get('value') if isinstance(argument.get('value'), str) else argument.get('description')
        if not isinstance(value, str):
            continue
        first_line = value.split('\n', 1)[0]
        if first_line in messages:
            diagnostic['message'] = first_line
        error_type = re.match(r'^(?:Uncaught )?(TypeError|ReferenceError|RangeError|SyntaxError|Error|AbortError)\b', first_line)
        if error_type:
            diagnostic['errorType'] = error_type[1]
        marker = '[runtime.unsupported] Browser demo does not support '
        if marker in first_line:
            operation = first_line.split(marker, 1)[1]
            if operation in operations:
                diagnostic.update({'message': 'Browser operation unsupported', 'operation': operation})
        adapter_gap = re.fullmatch(r'(?:Error: )?([a-z][a-z0-9_]{1,79}) has no browser SDK adapter', first_line)
        if adapter_gap and adapter_gap[1] in operations:
            diagnostic.update({'message': 'Browser operation has no SDK adapter', 'operation': adapter_gap[1]})
    return diagnostic


def directory_count_metadata(response):
    """Return counts alone; unknown/malformed data remains unknown, never zero."""
    data = None
    raw = None
    try:
        raw = base64.b64decode(response['body']) if response.get('base64Encoded') else response['body']
        if len(raw) > 2 * 1024 * 1024:
            return {'dataCount': None, 'totalCount': None, 'state': 'size-limit'}
        data = json.loads(raw)
        if not isinstance(data, dict) or not isinstance(data.get('Data'), list):
            return {'dataCount': None, 'totalCount': None, 'state': 'invalid-directory'}
        total = data.get('TotalCount')
        if isinstance(total, str) and re.fullmatch(r'[0-9]{1,15}', total):
            total = int(total)
        if isinstance(total, bool) or not isinstance(total, int) or not 0 <= total <= 2**53 - 1:
            total = None
        return {'dataCount': len(data['Data']), 'totalCount': total, 'state': 'counted'}
    except (ValueError, TypeError, KeyError):
        return {'dataCount': None, 'totalCount': None, 'state': 'unavailable'}
    finally:
        if isinstance(data, dict):
            data.clear()
        response.clear()
        raw = None


def origin(parts):
    host = parts.hostname or ''
    if ':' in host:
        host = f'[{host}]'
    return f'{parts.scheme}://{host}' + (f':{parts.port}' if parts.port else '')


async def main(live_password, hold_after_login, hold_seconds=600):
    base = urlsplit(BASE_URL)
    if (base.scheme != 'http' or base.hostname not in ('127.0.0.1', 'localhost', '::1')
            or base.username or base.password or base.query or base.fragment or base.path not in ('', '/')):
        raise SmokeFailure('DEMO_URL must be a loopback HTTP origin')
    base_origin = origin(base)
    allowed_origins = {base_origin, base_origin.replace('http://', 'ws://', 1)}
    labels, auth_error_labels = original_translations()
    diagnostic_messages, diagnostic_operations = diagnostic_allowlist()
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    profile = Path(tempfile.mkdtemp(prefix='agentshell-demo-chrome-'))
    credentials, process, login_input = None, None, LoginInput()
    try:
        process = subprocess.Popen([
            CHROME, '--headless=new', '--disable-gpu', '--no-first-run',
            '--no-default-browser-check', '--disable-background-networking', '--disable-sync',
            '--disable-save-password-bubble',
            '--disable-features=PasswordManager,PasswordLeakDetection,AutofillServerCommunication',
            '--remote-debugging-port=0', f'--user-data-dir={profile}', 'about:blank',
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        deadline = time.monotonic() + 20
        while not (profile / 'DevToolsActivePort').exists():
            if process.poll() is not None or time.monotonic() > deadline:
                raise SmokeFailure('Isolated Chrome did not start')
            await asyncio.sleep(.1)
        port = (profile / 'DevToolsActivePort').read_text().splitlines()[0]
        with urllib.request.urlopen(f'http://127.0.0.1:{port}/json', timeout=5) as response:
            targets = json.load(response)
        target = next(target for target in targets if target['type'] == 'page')
        async with websockets.connect(target['webSocketDebuggerUrl'], max_size=16 * 1024 * 1024, max_queue=32) as socket:
            sequence = 0
            counts = {'runtime': 0, 'console': 0, 'browserLog': 0, 'passwordSubmissions': 0}
            request_origins, transactions, request_metadata = set(), [], {}
            diagnostics, directory_pending, directory_ready, directory_counts = [], set(), [], []

            def network_metadata(request):
                parts = urlsplit(request['url'])
                if parts.scheme not in ('http', 'https', 'ws', 'wss'):
                    return None
                request_origins.add(origin(parts))
                # Retain a closed Action literal only; never retain/print any other form value.
                action = parse_qs(parts.query).get('Action', [''])[0]
                if not action:
                    action = next((value for key, value in request.get('headers', {}).items()
                                   if key.lower() == 'x-acs-action'), '')
                if (not action and live_password and parts.scheme == 'https' and
                        (parts.hostname or '').endswith('.aliyuncs.com') and request.get('method') == 'POST' and
                        any(key.lower() == 'content-type' and str(value).lower().startswith('application/x-www-form-urlencoded')
                            for key, value in request.get('headers', {}).items())):
                    match = FORM_ACTION.search(request.get('postData', ''))
                    action = match[1] if match else ''
                if action not in SAFE_ACTIONS:
                    action = ''
                return {'hostname': parts.hostname, 'path': parts.path, 'action': action}

            def remember_diagnostic(source, arguments):
                diagnostic = safe_diagnostic(source, arguments, diagnostic_messages, diagnostic_operations)
                if diagnostic not in diagnostics:
                    diagnostics.append(diagnostic)
                    del diagnostics[:-32]

            def observe(event):
                method, params = event.get('method'), event.get('params', {})
                if method == 'Runtime.exceptionThrown':
                    counts['runtime'] += 1
                    remember_diagnostic('runtime', [params.get('exceptionDetails', {}).get('exception', {})])
                elif method == 'Runtime.consoleAPICalled' and params.get('type') == 'error':
                    counts['console'] += 1
                    remember_diagnostic('console', params.get('args', []))
                elif method == 'Log.entryAdded' and params.get('entry', {}).get('level') == 'error':
                    counts['browserLog'] += 1
                    remember_diagnostic('browserLog', [{'value': params['entry'].get('text', '')}])
                elif method == 'Network.requestWillBeSent':
                    metadata = network_metadata(params['request'])
                    if metadata:
                        if metadata['path'] == '/api/auth/password' and params['request'].get('method') == 'POST':
                            counts['passwordSubmissions'] += 1
                        request_metadata[params['requestId']] = metadata
                elif method == 'Network.webSocketCreated':
                    network_metadata({'url': params['url']})
                elif method == 'Network.responseReceived':
                    metadata = request_metadata.pop(params['requestId'], None)
                    if metadata and (metadata['path'].startswith('/api/auth') or
                                     metadata['hostname'].endswith('.aliyuncs.com')):
                        transactions.append({**metadata, 'status': params['response']['status']})
                        del transactions[:-80]
                        if (live_password and metadata['action'] == 'ListAgentInstances' and
                                metadata['hostname'].endswith('.aliyuncs.com') and params['response']['status'] == 200):
                            directory_pending.add(params['requestId'])
                elif method == 'Network.loadingFinished' and params['requestId'] in directory_pending:
                    directory_pending.remove(params['requestId'])
                    directory_ready.append(params['requestId'])
                    del directory_ready[:-100]
                elif method == 'Network.loadingFailed':
                    directory_pending.discard(params['requestId'])
                    metadata = request_metadata.pop(params['requestId'], None)
                    if metadata and metadata['path'].startswith('/api/auth'):
                        transactions.append({**metadata, 'status': 'failed'})
                        del transactions[:-80]

            async def call(method, params=None):
                nonlocal sequence
                sequence += 1
                requested = sequence
                await socket.send(json.dumps({'id': requested, 'method': method, 'params': params or {}}))
                while True:
                    event = json.loads(await asyncio.wait_for(socket.recv(), timeout=30))
                    observe(event)
                    if event.get('id') == requested:
                        if 'error' in event:
                            raise SmokeFailure(f'Browser command failed: {method}')
                        return event.get('result', {})

            async def read_directory_counts():
                # IDs enter this queue only for completed, successful SDK ListAgentInstances responses.
                while directory_ready:
                    request_id = directory_ready.pop(0)
                    try:
                        response = await call('Network.getResponseBody', {'requestId': request_id})
                        directory_counts.append(directory_count_metadata(response))
                    except SmokeFailure:
                        directory_counts.append({'dataCount': None, 'totalCount': None, 'state': 'unavailable'})
                    del directory_counts[:-10]
                latest = directory_counts[-1] if directory_counts else {}
                return {'runtimeCount': latest.get('totalCount'), 'runtimeDirectoryPageCount': latest.get('dataCount'),
                        'runtimeDirectoryTotalCount': latest.get('totalCount'), 'directoryCounts': list(directory_counts),
                        'directoryQuerySucceeded': latest.get('state') == 'counted' if directory_counts else None}

            async def evaluate(expression):
                result = await call('Runtime.evaluate', {
                    'expression': expression, 'returnByValue': True, 'awaitPromise': True,
                })
                if result.get('exceptionDetails'):
                    raise SmokeFailure('Browser UI evaluation failed (details omitted)')
                return result.get('result', {}).get('value')

            async def until(expression, label, timeout=45):
                end = time.monotonic() + timeout
                while time.monotonic() < end:
                    value = await evaluate(expression)
                    if value:
                        return value
                    await asyncio.sleep(.2)
                raise SmokeFailure(f'Timed out waiting for {label}')

            async def fill_input(selector, value):
                # Update the original controlled React inputs through the native setter.
                await evaluate('''(() => {
                    const input = document.querySelector(%s);
                    if (!input) throw new Error('Expected original input');
                    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, %s);
                    input.dispatchEvent(new Event('input', {bubbles: true}));
                    input.dispatchEvent(new Event('change', {bubbles: true}));
                })()''' % (json.dumps(selector), json.dumps(value)))

            async def screenshot(name, authenticated=False):
                safe = await evaluate("!document.querySelector('#enterprise-password')" if authenticated else
                                      "Array.from(document.querySelectorAll('#enterprise-user,#enterprise-password')).every(e => !e.value)")
                if not safe:
                    raise SmokeFailure('Screenshot refused while a populated credential form is mounted')
                shot = await call('Page.captureScreenshot', {'format': 'png', 'captureBeyondViewport': False})
                (EVIDENCE / name).write_bytes(base64.b64decode(shot['data']))

            async def next_step(identifier):
                await fill_input('#enterprise-domain', identifier)
                await until("!document.querySelector('[data-enterprise-next-button]')?.disabled", 'enabled organization button')
                await evaluate("document.querySelector('[data-enterprise-next-button]').click()")
                await until("!!document.querySelector('#enterprise-password')", 'original password step')

            async def back_step():
                await evaluate('''(() => {
                    const form = document.querySelector('#enterprise-password').closest('form');
                    Array.from(form.querySelectorAll('button[type="button"]')).find(b => !b.hasAttribute('aria-pressed')).click();
                })()''')
                await until("!!document.querySelector('#enterprise-domain')", 'original organization step')

            async def login_state():
                return await evaluate(r'''(() => {
                    const h1 = document.querySelector('h1');
                    const brand = window.__MINDCENTER_BRAND__;
                    const shell = document.querySelector('[data-auth-window-shell]');
                    const domain = document.querySelector('#enterprise-domain');
                    const user = document.querySelector('#enterprise-user');
                    const password = document.querySelector('#enterprise-password');
                    const next = document.querySelector('[data-enterprise-next-button]');
                    const submit = password?.closest('form').querySelector('button[type="submit"]');
                    const expected = %s;
                    const matches = (key, value) => expected.some(labels => labels[key] === value);
                    const logo = shell?.querySelector('img');
                    const customLabels = /web\s*demo|AK\s*\/\s*SK|本机.*(?:测试|AK)|local test account/i;
                    return {
                        originalLoginRendered: location.pathname === '/login' && !!shell && !!h1,
                        originalBrandRendered: brand?.brandId === 'mindcenter' && h1?.textContent.includes('MindCenter') &&
                            logo?.src === brand.logoDataUrl && logo.complete && logo.naturalWidth > 0,
                        customUIAbsent: !document.querySelector('#demo-connect,[data-web-shell]') &&
                            !Array.from(shell?.querySelectorAll('h1,p,button') || []).some(e => customLabels.test(e.textContent)),
                        originalOrganizationPlaceholder: !!domain && matches('enterpriseIdentifierPlaceholder', domain.placeholder),
                        originalCredentialsPlaceholders: !!user && !!password &&
                            matches('enterpriseAccountPlaceholder', user.placeholder) && matches('enterprisePasswordPlaceholder', password.placeholder),
                        originalOrganizationStyles: !!domain && !!next && parseFloat(getComputedStyle(domain).height) >= 36 &&
                            parseFloat(getComputedStyle(domain).borderRadius) > 0 &&
                            getComputedStyle(next).backgroundColor === 'rgb(57, 117, 220)' && matches('next', next.textContent.trim()),
                        originalPasswordStyles: !!password && password.type === 'password' && !!submit &&
                            submit.hasAttribute('data-auth-primary-button') && getComputedStyle(submit).backgroundImage.includes('linear-gradient') &&
                            matches('login', submit.textContent.trim()),
                        nextDisabledWhenEmpty: !!domain && !domain.value && !!next?.disabled,
                        loginDisabledWhenEmpty: !!user && !user.value && !!password && !password.value && !!submit?.disabled,
                        mobileHasNoHorizontalOverflow: document.documentElement.scrollWidth <= window.innerWidth,
                    };
                })()''' % json.dumps(labels))

            def error_count():
                return counts['runtime'] + counts['console'] + counts['browserLog']

            def save_report(name, report):
                (EVIDENCE / name).write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
                print(json.dumps(report, ensure_ascii=False), flush=True)

            await call('Runtime.enable')
            await call('Network.enable', {'maxPostDataSize': 32768 if live_password else 0})
            await call('Network.setCacheDisabled', {'cacheDisabled': True})
            await call('Log.enable')
            await call('Page.enable')
            await call('Emulation.setDeviceMetricsOverride', {'width': 1440, 'height': 1000, 'deviceScaleFactor': 1, 'mobile': False})
            await call('Emulation.setLocaleOverride', {'locale': 'zh-CN'})
            await call('Page.navigate', {'url': base_origin})
            await until("!!document.querySelector('#enterprise-domain') && !document.querySelector('#startup-shell')", 'original organization login')
            await until("Array.from(document.querySelectorAll('[data-auth-window-shell] img')).some(i => i.complete && i.naturalWidth > 0)", 'original brand image')
            organization = await login_state()
            await screenshot('original-login.png')
            await next_step('browser-smoke-organization')
            password_step = await login_state()
            await screenshot('original-login-password.png')
            await back_step()
            await fill_input('#enterprise-domain', '')
            back_to_organization = await login_state()
            required = [organization['originalLoginRendered'], organization['originalBrandRendered'],
                        organization['customUIAbsent'], organization['originalOrganizationPlaceholder'],
                        organization['originalOrganizationStyles'], organization['nextDisabledWhenEmpty'],
                        password_step['originalCredentialsPlaceholders'], password_step['originalPasswordStyles'],
                        password_step['loginDisabledWhenEmpty'], password_step['customUIAbsent'],
                        back_to_organization['originalOrganizationPlaceholder']]
            if not all(required):
                save_report('browser-smoke.json', {'mode': 'smoke', 'organization': organization,
                            'passwordStep': password_step, 'backToOrganization': back_to_organization, 'realLoginTested': False})
                raise SmokeFailure('Original login UI checks failed; see browser-smoke.json')

            if live_password:
                credentials = login_input.credentials()
                await next_step(credentials['loginIdentifier'])
                await fill_input('#enterprise-user', credentials['endUserId'])
                await fill_input('#enterprise-password', credentials['password'])
                credentials.clear()
                await until("!document.querySelector('#enterprise-password').closest('form').querySelector('button[type=submit]').disabled", 'enabled original login button')
                await evaluate("document.querySelector('#enterprise-password').closest('form').querySelector('button[type=submit]').click()")
                home_condition = ("document.documentElement.dataset.windowLabel === 'main' && location.pathname === '/' && "
                                  "!document.querySelector('#enterprise-password') && !!document.querySelector(" + json.dumps(COMPOSER) + ")")
                outcome = 'timeout'
                try:
                    outcome = await until('(' + home_condition + ") ? 'home' : document.querySelector('#enterprise-login-error') ? 'auth-error' : false",
                                          'original home or redacted authentication error', timeout=90)
                except SmokeFailure:
                    pass
                report = {'mode': 'live-password', 'originalLoginRendered': True, 'originalBrandRendered': True,
                          'originalHomeRendered': outcome == 'home',
                          'passwordEndpointSucceeded': any(row['path'] == '/api/auth/password' and row['status'] == 200 for row in transactions),
                          'runtimeCount': None,
                          'directoryHttpSucceeded': True if any(row['action'] == 'ListAgentInstances' and row['status'] == 200 for row in transactions) else None,
                          'exceptionCount': error_count(), 'errors': dict(counts), 'diagnostics': diagnostics[:], 'transactions': transactions[-40:],
                          'realAgentMessageSent': False}
                report.update(await read_directory_counts())
                if outcome != 'home':
                    # Inspect only the explicit original translated auth error, never body/HTML.
                    ui_error = await evaluate("document.querySelector('#enterprise-login-error')?.textContent.trim().slice(0,600) || null")
                    report['authError'] = ui_error if ui_error in auth_error_labels else (
                        'Original authentication error rendered (details omitted)' if ui_error else None)
                    report['failure'] = 'Original authentication error' if outcome == 'auth-error' else 'Original home did not become ready'
                    save_report('live-password.json', report)
                    raise SmokeFailure('Live password login did not complete; see sanitized live-password.json')
                await asyncio.sleep(1)
                await evaluate('true')  # Drain metadata/errors without reading application data.
                report.update(await read_directory_counts())
                await screenshot('original-home.png', authenticated=True)
                report.update({'exceptionCount': error_count(), 'errors': dict(counts), 'diagnostics': diagnostics[:],
                               'directoryHttpSucceeded': True if any(row['action'] == 'ListAgentInstances' and row['status'] == 200 for row in transactions) else None,
                               'transactions': transactions[-40:]})
                save_report('original-home.json', report)
                if hold_after_login:
                    report['realAgentMessageSent'] = None  # External inspection owns its message evidence.
                    report['inspectionInProgress'] = True
                    save_report('live-password.json', report)
                    print(json.dumps({'event': 'READY_FOR_BROWSER_INSPECTION', 'chromeDebugPort': int(port), 'expiresAfterSeconds': hold_seconds}), flush=True)
                    await hold_with_event_drain(login_input.hold(hold_seconds), lambda: evaluate('true'))
                    report.pop('inspectionInProgress', None)
                before_reload = await evaluate('location.pathname')
                await call('Page.reload')
                await until("document.documentElement.dataset.windowLabel === 'main' && !document.querySelector('#enterprise-domain') && !!document.querySelector('button[aria-label=\"用户菜单\"]')", 'authenticated original Shell after reload', timeout=120)
                await asyncio.sleep(1)
                report.update({'reloadPreservesAuthentication': True,
                               'reloadPreservesPath': await evaluate('location.pathname') == before_reload,
                               'credentialWarningAbsent': await evaluate("!document.body.innerText.includes('凭证未持久化')")})
                # Exercise the original menu and confirmation, rather than a private logout RPC.
                await until("!!document.querySelector('button[aria-label=\"用户菜单\"]')", 'original account menu')
                await evaluate("document.querySelector('button[aria-label=\"用户菜单\"]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}))")
                await until("[...document.querySelectorAll('[role=menuitem]')].some(n=>n.textContent.trim()==='退出登录')", 'original signout action')
                await evaluate("[...document.querySelectorAll('[role=menuitem]')].find(n=>n.textContent.trim()==='退出登录').click()")
                logout_path = await until("document.querySelector('#enterprise-domain') ? 'signedOut' : [...document.querySelectorAll('[role=dialog] button')].some(n=>n.textContent.trim()==='仍然退出') ? 'confirmation' : false", 'original signout or busy-session confirmation')
                report['originalSignoutConfirmationUsed'] = logout_path == 'confirmation'
                if logout_path == 'confirmation':
                    await evaluate("[...document.querySelectorAll('[role=dialog] button')].find(n=>n.textContent.trim()==='仍然退出').click()")
                await until("location.pathname === '/login' && !!document.querySelector('#enterprise-domain')", 'original login after explicit signout')
                await call('Page.reload')
                await until("location.pathname === '/login' && !!document.querySelector('#enterprise-domain')", 'signed-out reload')
                report.update({'originalSignoutConfirmed': True, 'reloadAfterSignoutRemainsSignedOut': True,
                               'exceptionCount': error_count(), 'errors': dict(counts), 'diagnostics': diagnostics[:],
                               'transactions': transactions[-40:]})
                save_report('live-password.json', report)
                if error_count() or not report['passwordEndpointSucceeded'] or not report['reloadPreservesPath'] or not report['credentialWarningAbsent'] or counts['passwordSubmissions'] != 1:
                    raise SmokeFailure('Live password login reported browser errors or missing endpoint success')
                return

            await call('Emulation.setDeviceMetricsOverride', {'width': 390, 'height': 844, 'deviceScaleFactor': 1, 'mobile': True})
            await asyncio.sleep(.3)
            mobile_organization = await login_state()
            await screenshot('original-login-mobile.png')
            await next_step('browser-smoke-organization')
            mobile_password = await login_state()
            await screenshot('original-login-password-mobile.png')
            await back_step()
            external = sorted(request_origins - allowed_origins)
            report = {'mode': 'smoke', 'organization': organization, 'passwordStep': password_step,
                      'backToOrganization': back_to_organization, 'mobileOrganization': mobile_organization,
                      'mobilePasswordStep': mobile_password, 'exceptionCount': error_count(), 'errors': dict(counts), 'diagnostics': diagnostics[:],
                      'externalRequestOrigins': external, 'passwordSubmissionCount': counts['passwordSubmissions'],
                      'realLoginTested': False, 'realAgentMessageSent': False}
            save_report('browser-smoke.json', report)
            if (error_count() or external or counts['passwordSubmissions'] or
                    not mobile_organization['mobileHasNoHorizontalOverflow'] or not mobile_password['mobileHasNoHorizontalOverflow']):
                raise SmokeFailure('Browser smoke reported errors, external requests, password submission or layout overflow')
    finally:
        login_input.restore()
        if credentials is not None:
            credentials.clear()
        if process is not None:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
        shutil.rmtree(profile, ignore_errors=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--live-password', action='store_true', help='Read one stdin credential JSON line and test original password login')
    parser.add_argument('--hold-after-login', action='store_true', help='After live login expose Chrome debug port and await stdin close or 600 seconds')
    parser.add_argument('--hold-seconds', type=int, default=600, choices=range(60, 3601), metavar='60..3600', help='Bound the isolated interactive inspection lifetime')
    parser.add_argument('--evidence-dir', type=Path, help='Isolate evidence for a concurrent authorized test')
    arguments = parser.parse_args()
    if arguments.evidence_dir:
        EVIDENCE = arguments.evidence_dir.resolve()
    if arguments.hold_after_login and not arguments.live_password:
        parser.error('--hold-after-login requires --live-password')
    try:
        asyncio.run(main(arguments.live_password, arguments.hold_after_login, arguments.hold_seconds))
    except SmokeFailure as failure:
        print(f'Browser smoke failed: {failure}', file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        print('Browser smoke interrupted', file=sys.stderr)
        sys.exit(130)
    except Exception as failure:
        print(json.dumps(unexpected_failure_metadata(failure)), file=sys.stderr)
        sys.exit(1)
