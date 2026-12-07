"""One authorized original-UI message creates two safe files in a test project.
No retries, remote shells, private SDK access or customer-content logging.
"""
import argparse
import asyncio
import json
from pathlib import Path
import time
import urllib.request
import websockets
ROOT = Path(__file__).resolve().parent.parent
PROMPT = '请仅在当前测试项目根目录创建两个新测试文件：demo-validation.txt，内容为 DEMO_WORKSPACE_20261107；demo-validation.html，内容为 <!doctype html><html><body><h1>DEMO_WORKSPACE_20261107</h1></body></html>。不要读取或修改当前测试项目之外的任何路径，不要访问网络，不覆盖其他文件。完成后只回复 DEMO_FILES_READY。'
MEDIA_PROMPT = '请仅在当前这个 demo-feature 测试项目的根目录创建三个全新的极小测试文件：demo-validation.png（有效的1x1 PNG图片），demo-validation.pdf（有效的单页PDF，含DEMO_WORKSPACE_20261107），demo-validation.docx（有效的最简Word文档，含DEMO_WORKSPACE_20261107）。只使用已有工具或Python标准库（如zipfile/struct/zlib），不要联网或安装依赖，不要读取或修改测试项目以外的任何路径，也不要修改任何已有文件。完成后只回复 DEMO_MEDIA_READY。'
async def main(port, conversation, observe_only=False, media=False):
    page = next(p for p in json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json')) if p['type'] == 'page' and '127.0.0.1:3016/' in p['url'])
    report = {'conversationId': conversation, 'fixtureKind': 'media' if media else 'text-html', 'submissionCount': 0, 'terminalConfirmed': False, 'replyMatched': False}
    expected = 'DEMO_MEDIA_READY' if media else 'DEMO_FILES_READY'
    async with websockets.connect(page['webSocketDebuggerUrl'], max_size=2**22) as socket:
        sequence = 0
        async def call(method, params=None):
            nonlocal sequence
            sequence += 1
            await socket.send(json.dumps({'id': sequence, 'method': method, 'params': params or {}}))
            while True:
                message = json.loads(await socket.recv())
                if message.get('id') == sequence:
                    if 'error' in message or message.get('result', {}).get('exceptionDetails'):
                        raise RuntimeError('Original workspace test action failed')
                    return message.get('result', {})
        async def evaluate(expression):
            result = await call('Runtime.evaluate', {'expression': expression, 'awaitPromise': True, 'returnByValue': True, 'timeout': 15000})
            return result.get('result', {}).get('value')
        assert await evaluate('location.pathname===' + json.dumps('/c/' + conversation)), 'Open the explicitly supplied test conversation first'
        if not observe_only:
            focused = await evaluate("(()=>{const editor=[...document.querySelectorAll('[contenteditable=true]')].find(e=>e.getClientRects().length);editor?.focus();return !!editor})()")
            assert focused, 'Original composer is unavailable'
            await call('Input.insertText', {'text': MEDIA_PROMPT if media else PROMPT})
            await asyncio.sleep(.5)
            submitted = await evaluate("(()=>{const button=[...document.querySelectorAll('[aria-label=\"发送消息\"]:not(:disabled)')].find(e=>e.getClientRects().length);button?.click();return !!button})()")
            assert submitted, 'Original send action is unavailable'
            report['submissionCount'] = 1
        deadline = time.monotonic() + 150
        while time.monotonic() < deadline:
            await asyncio.sleep(2)
            result = await evaluate("(async()=>{try{return {ok:true,value:await window.__AGENTSHELL_DEMO_DIAGNOSTICS__(" + json.dumps({'conversationId': conversation, 'expectedReply': expected}) + ")}}catch{return {ok:false}}})()")
            if result.get('ok'):
                data = result['value']
                report['ownerTurns'] = data.get('ownerTurns', data.get('turns', []))
                report['terminalConfirmed'] = any(turn['state'] == 'completed' for turn in data.get('turns', []))
                report['replyMatched'] = data.get('replyMatched', data.get('matchingAssistantReply', False))
                report['replyRendered'] = await evaluate("[...document.querySelectorAll('[data-role=\"assistant\"]')].some(e=>e.innerText.includes(" + json.dumps(expected) + "))")
                if report['terminalConfirmed'] and report['replyMatched']:
                    break
    (ROOT / ('evidence/workspace-media-create-smoke.json' if media else 'evidence/workspace-create-smoke.json')).write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps(report, ensure_ascii=False))
if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', required=True, type=int)
    parser.add_argument('--conversation', required=True)
    parser.add_argument('--observe-only', action='store_true', help='Observe the previous submission without sending again')
    parser.add_argument('--media', action='store_true', help='Create the explicitly authorized PNG/PDF/DOCX fixtures in the current test project')
    args = parser.parse_args()
    asyncio.run(main(args.port, args.conversation, args.observe_only, args.media))
