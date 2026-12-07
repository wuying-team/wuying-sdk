"""Read-only original-UI workspace/artifact checks in an authorized Chrome.

Requires a caller-owned test conversation; records counts/status only, never
credentials, file bodies, provider errors or arbitrary DOM text.
"""
import argparse
import os
import asyncio
import base64
from datetime import datetime, timezone
import json
from pathlib import Path
from urllib.parse import urlsplit
import urllib.request
import websockets

ROOT = Path(__file__).resolve().parent.parent
BASE_URL = os.environ.get('DEMO_URL', 'http://127.0.0.1:3016').rstrip('/')
EVIDENCE_ROOT = Path(os.environ.get('DEMO_EVIDENCE_DIR', str(ROOT / 'evidence')))

async def main(port, conversation, file, expected_marker):
    EVIDENCE_ROOT.mkdir(parents=True, exist_ok=True)
    pages = json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json', timeout=5))
    page = next(p for p in pages if p['type'] == 'page' and p['url'].startswith(BASE_URL + '/'))
    report = {'kind': 'live_original_ui_read_only_workspace', 'conversationId': conversation, 'http': [], 'previewHttp': [], 'sceneTicketActions': 0}
    scene_requests, scene_responses = set(), []
    async with websockets.connect(page['webSocketDebuggerUrl'], max_size=2**22) as socket:
        sequence = 0
        async def call(method, params=None, session=None):
            nonlocal sequence
            sequence += 1
            await socket.send(json.dumps({'id': sequence, 'method': method, 'params': params or {}, **({'sessionId': session} if session else {})}))
            while True:
                message = json.loads(await socket.recv())
                if message.get('method') == 'Network.requestWillBeSent':
                    body = message['params']['request'].get('postData', '')
                    if 'Action=GenerateSceneKey' in body:
                        report['sceneTicketActions'] += 1
                        scene_requests.add(message['params']['requestId'])
                if message.get('method') == 'Network.responseReceived':
                    response = message['params']['response']
                    path = urlsplit(response['url']).path
                    kind = next((name for name in ('tree', 'search', 'preview') if path.endswith('/files/v1/' + name)), None)
                    if kind:
                        report['http'].append({'operation': kind, 'status': response['status']})
                    if '/preview/v1/sessions' in path or '/preview/v1/attachment-sessions' in path:
                        headers = {key.lower(): str(value) for key, value in response.get('headers', {}).items()}
                        op = 'range' if path.endswith('/asset') else 'manifest' if path.endswith('/manifest') else 'touch' if path.endswith('/touch') else 'office-resource' if '/resources/' in path else 'session'
                        expose = headers.get('access-control-expose-headers', '').lower()
                        report['previewHttp'].append({'operation': op, 'status': response['status'], 'sourceVersionHeaderPresent': 'x-preview-source-version' in headers, 'contentRangeHeaderPresent': 'content-range' in headers, 'sourceVersionExposed': '*' in expose or 'x-preview-source-version' in expose, 'contentRangeExposed': '*' in expose or 'content-range' in expose})
                    if message['params']['requestId'] in scene_requests:
                        scene_responses.append(message['params']['requestId'])
                if message.get('id') == sequence:
                    if 'error' in message or message.get('result', {}).get('exceptionDetails'):
                        raise RuntimeError('Original workspace UI inspection failed')
                    return message.get('result', {})
        async def evaluate(expression):
            result = await call('Runtime.evaluate', {'expression': expression, 'awaitPromise': True, 'returnByValue': True, 'timeout': 20000})
            return result.get('result', {}).get('value')
        await call('Network.enable')
        await evaluate("document.querySelector('[aria-label=\"关闭引导\"]')?.click();[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='跳过引导')?.click();true")
        route = json.dumps('/c/' + conversation)
        await evaluate("history.pushState(null,''," + route + ");dispatchEvent(new PopStateEvent('popstate'));true")
        await asyncio.sleep(4)
        for _ in range(20):
            state = await evaluate("(()=>{const panel=[...document.querySelectorAll('[data-app-chrome-diagnostic=\"right-panel\"]')].find(e=>e.getAttribute('aria-hidden')==='false');if(panel){const tab=panel.querySelector('[data-right-panel-sortable-tab=\"files\"] button');if(tab&&!panel.querySelector('input[placeholder=\"搜索文件\"]'))tab.click();return {panel:true,tab:!!tab,search:!!panel.querySelector('input[placeholder=\"搜索文件\"]')}}const button=[...document.querySelectorAll('button[title^=\"切换右侧面板\"],button[aria-label^=\"切换右侧面板\"]')].find(b=>b.getClientRects().length&&b.getAttribute('aria-pressed')!=='true');button?.click();return {panel:false,tab:false,search:false}})()")
            if state['search']:
                break
            await asyncio.sleep(.7)
        report['panelOpened'], report['fileTabClicked'] = state['panel'], state['tab']
        for _ in range(60):
            if await evaluate("(()=>{const panel=[...document.querySelectorAll('[data-app-chrome-diagnostic=\"right-panel\"]')].find(e=>e.getAttribute('aria-hidden')==='false');return !!panel?.querySelector('input[placeholder=\"搜索文件\"]')||/加载失败|暂不可用/.test(panel?.innerText??'')})()"):
                break
            await asyncio.sleep(.5)
        report['refreshClicked'] = await evaluate("(()=>{const p=[...document.querySelectorAll('[data-app-chrome-diagnostic=\"right-panel\"]')].find(e=>e.getAttribute('aria-hidden')==='false');const button=p?.querySelector('button[aria-label=\"刷新\"]');button?.click();return !!button})()")
        await asyncio.sleep(2)
        report['workspace'] = await evaluate("(()=>{const panel=[...document.querySelectorAll('[data-app-chrome-diagnostic=\"right-panel\"]')].find(p=>p.getAttribute('aria-hidden')!=='true');const text=panel?.innerText??'';return {rendered:!!panel,searchVisible:!!panel?.querySelector('input[placeholder=\"搜索文件\"]'),remoteBadge:!!panel?.querySelector('[data-workspace-files-toolbar]')?.innerText.includes('远程'),loadFailed:/加载失败|暂不可用|无法/.test(text)}})()")
        report['searchTriggered'] = await evaluate("(()=>{const input=[...document.querySelectorAll('[data-app-chrome-diagnostic=\"right-panel\"]')].find(p=>p.getAttribute('aria-hidden')==='false')?.querySelector('input[placeholder=\"搜索文件\"]');if(!input)return false;const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(input,'demo-'+Date.now());input.dispatchEvent(new Event('input',{bubbles:true}));return true})()")
        await asyncio.sleep(2)
        if file:
            await evaluate("(()=>{const input=[...document.querySelectorAll('[data-app-chrome-diagnostic=\"right-panel\"]')].find(p=>p.getAttribute('aria-hidden')==='false')?.querySelector('input[placeholder=\"搜索文件\"]');if(!input)return false;const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(input,'');input.dispatchEvent(new Event('input',{bubbles:true}));return true})()")
            await asyncio.sleep(1)
            report['safeFileClicked'] = await evaluate("(()=>{const title=" + json.dumps(file) + ";const element=[...([...document.querySelectorAll('[data-app-chrome-diagnostic=\"right-panel\"]')].find(p=>p.getAttribute('aria-hidden')==='false')?.querySelectorAll('[title]')??[])].find(e=>e.getAttribute('title')===title);if(!element)return false;element.closest('button')?.click();return true})()")
            await asyncio.sleep(8)
            report['preview'] = await evaluate("(()=>{const p=[...document.querySelectorAll('[data-app-chrome-diagnostic=\"right-panel\"]')].find(e=>e.getAttribute('aria-hidden')==='false');const t=p?.innerText??'';const image=[...(p?.querySelectorAll('img')??[])].find(i=>i.alt===" + json.dumps(file) + ");let frameMarkerRendered=false;for(const frame of p?.querySelectorAll('iframe')??[]){try{if(frame.contentDocument?.body.innerText.includes(" + json.dumps(expected_marker) + "))frameMarkerRendered=true}catch{}}return {markerRendered:t.includes(" + json.dumps(expected_marker) + "),frameMarkerRendered,imageRendered:!!image&&image.naturalWidth>0,pdfCanvases:p?.querySelectorAll('[data-pdf-page-number] canvas').length??0,iframe:p?.querySelectorAll('iframe').length??0,loadFailed:/预览失败|加载失败|暂不可用/.test(t)}})()")
            if file.endswith(('.docx', '.html')):
                renderer_key = 'officeRenderer' if file.endswith('.docx') else 'htmlRenderer'
                def preview_frame(url):
                    return '/__agentshell_preview__/remote/' in url if file.endswith('.docx') else url in ['about:srcdoc', 'about:blank'] or url.startswith('blob:')
                frames = await call('Page.getFrameTree')
                def walk(node):
                    yield node['frame']
                    for child in node.get('childFrames', []):
                        yield from walk(child)
                for frame in walk(frames['frameTree']):
                    if not preview_frame(frame.get('url', '')):
                        continue
                    world = await call('Page.createIsolatedWorld', {'frameId': frame['id'], 'worldName': 'owned-preview-verification'})
                    result = await call('Runtime.evaluate', {'contextId': world['executionContextId'], 'expression': "(()=>{let parentOpaque=false;try{parent.document.body}catch{parentOpaque=true}return {markerRendered:document.body.innerText.includes(" + json.dumps(expected_marker) + "),parentOpaque}})()", 'returnByValue': True})
                    report[renderer_key] = result.get('result', {}).get('value')
                if renderer_key not in report:
                    targets = await call('Target.getTargets')
                    for target in targets['targetInfos']:
                        if target.get('type') != 'iframe' or not preview_frame(target.get('url', '')):
                            continue
                        attached = await call('Target.attachToTarget', {'targetId': target['targetId'], 'flatten': True})
                        session = attached['sessionId']
                        result = await call('Runtime.evaluate', {'expression': "(()=>{let parentOpaque=false;try{parent.document.body}catch{parentOpaque=true}return {markerRendered:document.body.innerText.includes(" + json.dumps(expected_marker) + "),parentOpaque}})()", 'returnByValue': True}, session)
                        report[renderer_key] = result.get('result', {}).get('value')
                        await call('Target.detachFromTarget', {'sessionId': session})
        await evaluate("(()=>{const p=[...document.querySelectorAll('[data-app-chrome-diagnostic=\"right-panel\"]')].find(e=>e.getAttribute('aria-hidden')==='false');p?.querySelector('[data-right-panel-sortable-tab=\"artifacts\"] button')?.click();return true})()")
        await asyncio.sleep(2)
        report['artifacts'] = await evaluate("(()=>{const panel=[...document.querySelectorAll('[data-app-chrome-diagnostic=\"right-panel\"]')].find(p=>p.getAttribute('aria-hidden')!=='true');return {rendered:!!panel,tab:!!panel?.querySelector('[data-right-panel-sortable-tab=\"artifacts\"]'),loadFailed:/加载失败/.test(panel?.innerText??'')}})()")
        report['commands'] = await evaluate("(async()=>{const d=await window.__AGENTSHELL_DEMO_DIAGNOSTICS__({commandsOnly:true});return (d.commands??[]).filter(c=>/workspace|artifact|remote_preview/.test(c.command))})()")
        report['sceneSchema'] = []
        for request_id in scene_responses[:4]:
            envelope = await call('Network.getResponseBody', {'requestId': request_id})
            raw = envelope.get('body', '')
            if envelope.get('base64Encoded'):
                raw = base64.b64decode(raw).decode('utf8')
            value = json.loads(raw)
            fields = {key: type(value.get(key)).__name__ for key in ['BaseUrl', 'Key', 'ExpireTime', 'Data', 'Code'] if key in value}
            meta = {'fieldTypes': fields}
            if isinstance(value.get('BaseUrl'), str):
                base = urlsplit(value['BaseUrl'])
                meta.update(https=base.scheme == 'https', hasPort=bool(base.port), hasQuery=bool(base.query), hasFragment=bool(base.fragment), hasUserInfo=bool(base.username or base.password))
            if isinstance(value.get('Key'), str):
                meta.update(keyNonempty=bool(value['Key']), keyWhitespace=any(ord(char) <= 32 or ord(char) == 127 for char in value['Key']))
            if isinstance(value.get('ExpireTime'), str) and value['ExpireTime']:
                try:
                    expiration = datetime.fromisoformat(value['ExpireTime'].replace('Z', '+00:00'))
                    meta.update(expiryParsable=True, expiryFuture=expiration > datetime.now(timezone.utc))
                except ValueError:
                    meta.update(expiryParsable=False)
            report['sceneSchema'].append(meta)
            value.clear()
    name = 'workspace-smoke' if not file else 'workspace-preview-' + file.rsplit('.', 1)[-1]
    (EVIDENCE_ROOT / (name + '.json')).write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps(report, ensure_ascii=False))

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, required=True)
    parser.add_argument('--conversation', required=True)
    parser.add_argument('--expected-marker', default='DEMO_WORKSPACE_20261107', help='Known caller-owned test content; only a match boolean is retained')
    parser.add_argument('--file', help='Optional exact caller-owned safe test filename')
    args = parser.parse_args()
    if len(args.expected_marker)>256: parser.error('Marker exceeds verification budget')
    asyncio.run(main(args.port, args.conversation, args.file, args.expected_marker))
