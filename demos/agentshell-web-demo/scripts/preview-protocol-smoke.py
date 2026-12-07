"""Prove the real Host DOM/HTTP transport in isolated Chromium without SDK auth."""
import asyncio
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import urllib.request
import websockets

ROOT = Path(__file__).resolve().parent.parent

async def run():
    fixture = subprocess.Popen([shutil.which('node'), str(ROOT / 'scripts/preview-protocol-fixture.mjs')], cwd=ROOT, stdout=subprocess.PIPE, text=True)
    chrome = None
    try:
        port = json.loads(fixture.stdout.readline())['port']
        with tempfile.TemporaryDirectory(prefix='agentshell-preview-') as profile:
            chrome = subprocess.Popen(['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'http://127.0.0.1:' + str(port) + '/'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            deadline = time.monotonic() + 15
            active = Path(profile) / 'DevToolsActivePort'
            while not active.exists() and time.monotonic() < deadline:
                await asyncio.sleep(.1)
            cdp = active.read_text().splitlines()[0]
            pages = json.load(urllib.request.urlopen('http://127.0.0.1:' + cdp + '/json'))
            page = next(p for p in pages if p['type'] == 'page')
            async with websockets.connect(page['webSocketDebuggerUrl']) as socket:
                result = {}
                for number in range(1, 100):
                    await socket.send(json.dumps({'id': number, 'method': 'Runtime.evaluate', 'params': {'expression': 'globalThis.probe', 'returnByValue': True}}))
                    while True:
                        message = json.loads(await socket.recv())
                        if message.get('id') == number:
                            result = message.get('result', {}).get('result', {}).get('value', {})
                            break
                    if result.get('retired'):
                        break
                    await asyncio.sleep(.1)
                expected = {'fixture': True, 'opaque': True, 'apiBlocked': True, 'origin': 'null', 'sandbox': 'allow-scripts', 'rewritten': True, 'retired': True}
                assert result == expected, 'Synthetic opaque renderer protocol failed: ' + json.dumps(result)
                evidence = ROOT / 'evidence/preview-protocol-smoke.json'
                evidence.parent.mkdir(exist_ok=True)
                evidence.write_text(json.dumps({'status': 'PASS', 'realChromium': True, 'syntheticRenderer': True, **result}, indent=2) + '\n')
                print(json.dumps({'status': 'PASS', 'opaqueNestedResourceLoaded': True, 'applicationAPIBlocked': True, 'releaseRevoked': True}))
            chrome.terminate()
            chrome.wait(timeout=10)
            chrome = None
    finally:
        if chrome is not None:
            chrome.terminate()
            chrome.wait(timeout=10)
        fixture.terminate()
        fixture.wait(timeout=10)

asyncio.run(run())
