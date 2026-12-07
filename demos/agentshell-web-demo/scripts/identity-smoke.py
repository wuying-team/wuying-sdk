"""Read-only original message-header verification in an authorized isolated Chrome.

No credentials, mutation, message bodies or raw browser errors enter JSON evidence.
Screenshots include only the explicitly supplied, controlled test conversation.
Known-URL navigation is warm and is not proof of cold sidebar discovery.
"""
import argparse
import asyncio
import base64
import json
from pathlib import Path
import time
import urllib.request
import websockets

ROOT = Path(__file__).resolve().parent.parent

async def main(port, conversation_id, label):
    pages = json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json', timeout=5))
    page = next(p for p in pages if p['type'] == 'page' and p['url'].startswith('http://127.0.0.1:3016/'))
    folder = ROOT / 'evidence/agent-identity/final'
    folder.mkdir(parents=True, exist_ok=True)
    async with websockets.connect(page['webSocketDebuggerUrl'], max_size=12*1024*1024) as ws:
        sequence = 0
        async def call(method, params=None):
            nonlocal sequence
            sequence += 1
            request = sequence
            await ws.send(json.dumps({'id': request, 'method': method, 'params': params or {}}))
            while True:
                result = json.loads(await ws.recv())
                if result.get('id') == request:
                    if 'error' in result:
                        raise RuntimeError('Isolated browser verification failed')
                    return result.get('result', {})
        async def evaluate(expression):
            result = await call('Runtime.evaluate', {'expression': expression, 'returnByValue': True, 'awaitPromise': True, 'timeout': 25000})
            if 'exceptionDetails' in result:
                raise RuntimeError('Isolated verification expression failed')
            return result.get('result', {}).get('value')
        await evaluate("document.querySelector('[aria-label=\"关闭引导\"]')?.click();true")
        await asyncio.sleep(.2)
        await evaluate("[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='跳过引导')?.click();true")
        await evaluate("history.pushState(null,''," + json.dumps('/c/' + conversation_id) + ");dispatchEvent(new PopStateEvent('popstate'));true")
        result = {}
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            result = await evaluate("""(()=>{const headers=[...document.querySelectorAll('[data-primary-agent-identity]')];return {
              headerCount:headers.length,onboardingAbsent:!document.querySelector('[aria-label=\"关闭引导\"]'),
              headers:headers.map(n=>{const avatar=n.querySelector('[data-primary-agent-avatar]');const image=avatar?.tagName==='IMG'?avatar:avatar?.querySelector('img');
              const name=n.querySelector('[data-primary-agent-identity-header] > span:first-child')?.textContent.trim()||'';
              return {displayName:name,rawAgentIdAbsent:!/^ag_[a-f0-9-]+$/i.test(name),imageLoaded:!!image&&image.complete&&image.naturalWidth>0,genericRobotAbsent:!n.querySelector('svg[data-primary-agent-avatar]'),identityPending:!!n.querySelector('[data-agent-identity-pending]')}})
            }})()""")
            if result['headerCount'] and all(h['rawAgentIdAbsent'] and h['imageLoaded'] and h['genericRobotAbsent'] and not h['identityPending'] for h in result['headers']):
                break
            await asyncio.sleep(2)
        # Only closed owner metadata, never body text or mutable SDK objects.
        owner = await evaluate('window.__AGENTSHELL_DEMO_DIAGNOSTICS__(' + json.dumps({'conversationId': conversation_id}) + ')')
        directory = await evaluate('window.__AGENTSHELL_DEMO_DIAGNOSTICS__()')
        result.update(conversationId=conversation_id, navigation='known-url-warm', submissionCount=0,
                      ownerTurns=owner['turns'], catalogs=directory['catalogs'])
        result['passed'] = result['onboardingAbsent'] and bool(result['headerCount']) and all(h['rawAgentIdAbsent'] and h['imageLoaded'] and h['genericRobotAbsent'] and not h['identityPending'] for h in result['headers'])
        (folder / (label + '.json')).write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
        screenshot = await call('Page.captureScreenshot', {'format': 'png'})
        (folder / (label + '.png')).write_bytes(base64.b64decode(screenshot['data']))
        print(json.dumps({'label': label, 'passed': result['passed'], 'headerCount': result['headerCount'], 'submissionCount': 0}))
        if not result['passed']:
            raise SystemExit(1)

if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--port', type=int, required=True)
    p.add_argument('--conversation-id', required=True)
    p.add_argument('--label', choices=['history', 'fresh'], required=True)
    a = p.parse_args()
    asyncio.run(main(a.port, a.conversation_id, a.label))
