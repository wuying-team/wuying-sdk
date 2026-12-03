"""Submit one harmless original-UI task, then cancel its accepted owner Turn once."""
import argparse
import asyncio
import json
from pathlib import Path
import time
import urllib.request
import websockets

ROOT = Path(__file__).resolve().parent.parent

async def main(port):
    pages = json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json', timeout=5))
    page = next(p for p in pages if p['type'] == 'page' and p['url'].startswith('http://127.0.0.1:3016/'))
    report = {'messageSubmitted': 0, 'cancelSubmitted': 0, 'stage': 'not_started'}
    async with websockets.connect(page['webSocketDebuggerUrl'], max_size=2**22) as socket:
        sequence = 0
        async def call(method, params):
            nonlocal sequence
            sequence += 1
            await socket.send(json.dumps({'id': sequence, 'method': method, 'params': params}))
            while True:
                result = json.loads(await asyncio.wait_for(socket.recv(), 25))
                if result.get('id') == sequence:
                    if 'error' in result: raise RuntimeError('Browser command failed')
                    return result.get('result', {})
        async def evaluate(expression):
            result = await call('Runtime.evaluate', {'expression': expression, 'awaitPromise': True, 'returnByValue': True, 'timeout': 20000})
            if result.get('exceptionDetails'): raise RuntimeError('Original UI evaluation failed')
            return result.get('result', {}).get('value')
        async def wait(expression, seconds=30):
            deadline = time.monotonic() + seconds
            while time.monotonic() < deadline:
                if await evaluate(expression): return
                await asyncio.sleep(.15)
            raise RuntimeError('Readiness deadline')
        try:
            await evaluate("[...document.querySelectorAll('button')].find(b=>b.innerText==='返回聊天')?.click()")
            report['stage'] = 'opening_original_home'
            await wait("[...document.querySelectorAll('button')].some(b=>b.innerText==='新建任务')")
            await evaluate("[...document.querySelectorAll('button')].find(b=>b.innerText==='新建任务')?.click()")
            await wait("location.pathname==='/' && !!document.querySelector('[contenteditable=true]')")
            report['stage'] = 'selecting_original_agent'
            await evaluate("document.querySelector('[data-acp-direct-chat][aria-label*=OpenCode]')?.click()")
            await wait("!!document.querySelector('[contenteditable=true]')")
            baseline = await evaluate("(async()=>{const d=await window.__AGENTSHELL_DEMO_DIAGNOSTICS__({commandsOnly:true});return d.commands.find(x=>x.command==='agentcore_send_conversation_message')?.resolved??0})()")
            await evaluate("document.querySelector('[contenteditable=true]').focus()")
            await call('Input.insertText', {'text': '这是停止按钮测试。请逐行输出从1到2000的编号列表，每行内容写“停止测试”，不要操作文件、工具或网络。'})
            report['stage'] = 'waiting_original_send'
            await wait("!!document.querySelector('[aria-label=\"发送消息\"]:not(:disabled)')")
            await evaluate("document.querySelector('[aria-label=\"发送消息\"]:not(:disabled)').click()")
            report.update(messageSubmitted=1, stage='submitted')
            await wait("location.pathname.startsWith('/c/') && (async()=>{const d=await window.__AGENTSHELL_DEMO_DIAGNOSTICS__({commandsOnly:true});return (d.commands.find(x=>x.command==='agentcore_send_conversation_message')?.resolved??0)>" + str(baseline) + "})()", 60)
            report['conversationId'] = (await evaluate('location.pathname')).split('/')[2]
            stop = "(()=>{const item=document.querySelector('[data-composer-footer-item-id=\"composer.footer.stop\"]');const b=item?.matches('button')?item:item?.querySelector('button');return b&&!b.disabled?b:null})()"
            await wait('!!' + stop, 5)
            await evaluate('(' + stop + ').click()')
            report.update(cancelSubmitted=1, stage='cancel_submitted')
            deadline = time.monotonic() + 90
            while time.monotonic() < deadline:
                query = json.dumps({'conversationId': report['conversationId']})
                result = await evaluate("(async()=>{try{return{ok:true,value:await window.__AGENTSHELL_DEMO_DIAGNOSTICS__(" + query + ")}}catch(e){return{ok:false,code:/^[A-Z_]{1,48}$/.test(e?.code)?e.code:'READ_UNAVAILABLE'}}})()")
                if result.get('ok'):
                    report.update(result['value'])
                    report['originalComposerIdle'] = await evaluate("!document.querySelector('[data-composer-footer-item-id=\"composer.footer.stop\"]')")
                    if any(turn['state'] == 'cancelled' for turn in report.get('turns', [])) and report['originalComposerIdle']:
                        report['stage'] = 'passed'
                        break
                await asyncio.sleep(.5)
            report['commands'] = (await evaluate("window.__AGENTSHELL_DEMO_DIAGNOSTICS__({commandsOnly:true})"))['commands']
        except Exception as error:
            report.update(inspectionFailed=True, inspectionExceptionClass=type(error).__name__)
        finally:
            (ROOT / 'evidence/cancel-smoke.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
            print(json.dumps({key: report.get(key) for key in ['stage', 'messageSubmitted', 'cancelSubmitted', 'conversationId', 'originalComposerIdle', 'inspectionFailed']}))

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, required=True)
    asyncio.run(main(parser.parse_args().port))
