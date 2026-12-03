"""Read-only route sweep in the explicitly supplied isolated logged-in Chrome.

Records route/render and bounded command counters, never DOM/body/error text.
This tests entry rendering; operation-level tests are reported separately.
"""
import argparse
import asyncio
import json
from pathlib import Path
import re
import urllib.request
import websockets

ROOT = Path(__file__).resolve().parent.parent

async def main(port):
    source = (ROOT / '.cache/shell/src/routeTree.gen.ts').read_text()
    routes = re.findall(r"^  '([^']+)':", source.split('export interface FileRoutesByFullPath {', 1)[1].split('}', 1)[0], re.M)
    routes = [route for route in routes if '$' not in route and route != '/login']
    pages = json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json', timeout=5))
    page = next(p for p in pages if p['type'] == 'page' and p['url'].startswith('http://127.0.0.1:3016/'))
    report = {'kind': 'read_only_original_route_render', 'routes': []}
    async with websockets.connect(page['webSocketDebuggerUrl'], max_size=2**22) as socket:
        sequence = 0
        async def evaluate(expression):
            nonlocal sequence
            sequence += 1
            await socket.send(json.dumps({'id': sequence, 'method': 'Runtime.evaluate', 'params': {
                'expression': expression, 'awaitPromise': True, 'returnByValue': True, 'timeout': 15000}}))
            while True:
                result = json.loads(await asyncio.wait_for(socket.recv(), 20))
                if result.get('id') == sequence:
                    if 'error' in result or result.get('result', {}).get('exceptionDetails'):
                        raise RuntimeError('Read-only route inspection failed')
                    return result['result']['result'].get('value')
        for route in routes:
            result = await evaluate("(async()=>{history.pushState(null,''," + json.dumps(route) + ");dispatchEvent(new PopStateEvent('popstate'));await new Promise(r=>setTimeout(r,900));const text=document.body.innerText;return {pathname:location.pathname,rendered:!!document.querySelector('main')&&text.length>40,login:!!document.querySelector('#enterprise-password'),errorBoundary:/Something went wrong|Minified React error|发生了意外错误/.test(text),unsupportedNotice:/SDK_UNSUPPORTED|未实现|not supported in this browser/i.test(text)}})()")
            report['routes'].append({'route': route, **result})
        commands = await evaluate("(async()=>{try{const d=await window.__AGENTSHELL_DEMO_DIAGNOSTICS__({commandsOnly:true});return d.commands??[]}catch{return []}})()")
        report['commands'] = commands
        report['renderedCount'] = sum(r['rendered'] and not r['login'] and not r['errorBoundary'] for r in report['routes'])
        await evaluate("history.pushState(null,'','/');dispatchEvent(new PopStateEvent('popstate'));true")
    (ROOT / 'evidence/routes-smoke.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps({'routes': len(report['routes']), 'rendered': report['renderedCount'], 'observedCommands': len(commands)}))

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, required=True)
    asyncio.run(main(parser.parse_args().port))
