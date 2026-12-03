"""Create one test workspace and submit one test attachment through original UI.

Requires an explicitly supplied isolated, authorized logged-in Chrome. No credentials
are accepted. Unknown writes are never retried. Only IDs/counts/match booleans persist.
"""
import argparse
import os
import asyncio
import base64
import json
from pathlib import Path
import tempfile
import time
import urllib.request
import websockets

ROOT = Path(__file__).resolve().parent.parent
BASE_URL = os.environ.get('DEMO_URL', 'http://127.0.0.1:3016').rstrip('/')
EVIDENCE_ROOT = Path(os.environ.get('DEMO_EVIDENCE_DIR', str(ROOT / 'evidence')))
MARKER = 'DEMO_ATTACHMENT_20261107'

async def main(port, timeout, use_current_workspace=False, drag=False):
    pages = json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json', timeout=5))
    page = next(p for p in pages if p['type'] == 'page' and p['url'].startswith(BASE_URL + '/'))
    evidence = EVIDENCE_ROOT
    evidence.mkdir(parents=True, exist_ok=True)
    name = 'demo-feature-' + time.strftime('%Y%m%d-%H%M%S')
    fixture = Path(tempfile.gettempdir()) / 'agentshell-demo-feature.txt'
    fixture.write_text('AgentShell browser attachment integration test. Marker: ' + MARKER + '.\n')
    report = {'workspaceCreateSubmitted': 0, 'messageSubmitted': 0, 'stage': 'not_started'}
    async with websockets.connect(page['webSocketDebuggerUrl'], max_size=12*2**20) as socket:
        sequence = 0
        async def call(method, params=None):
            nonlocal sequence
            sequence += 1
            await socket.send(json.dumps({'id': sequence, 'method': method, 'params': params or {}}))
            while True:
                result = json.loads(await asyncio.wait_for(socket.recv(), 25))
                if result.get('id') == sequence:
                    if 'error' in result: raise RuntimeError('Browser test command failed')
                    return result.get('result', {})
        async def evaluate(expression):
            result = await call('Runtime.evaluate', {'expression': expression, 'awaitPromise': True, 'returnByValue': True, 'userGesture': True, 'timeout': 20000})
            if result.get('exceptionDetails'): raise RuntimeError('Original UI operation failed')
            return result.get('result', {}).get('value')
        async def wait(expression, seconds=30):
            deadline = time.monotonic() + seconds
            while time.monotonic() < deadline:
                if await evaluate(expression): return
                await asyncio.sleep(.25)
            raise RuntimeError('Original UI readiness deadline')
        async def click(expression):
            rect = await evaluate("(()=>{const node=" + expression + ";if(!node)return null;const r=node.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,width:r.width,height:r.height}})()")
            if not rect or rect['width'] <= 0 or rect['height'] <= 0: raise RuntimeError('Original UI control is unavailable')
            for kind in ['mouseMoved', 'mousePressed', 'mouseReleased']:
                await call('Input.dispatchMouseEvent', {'type': kind, 'x': rect['x'], 'y': rect['y'], **({} if kind == 'mouseMoved' else {'button': 'left', 'clickCount': 1})})
        async def menu(label):
            await evaluate('(()=>{const b=document.querySelector(' + json.dumps('[aria-label="' + label + '"]') + ');if(b?.getAttribute("data-state")!=="open")b?.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,button:0,buttons:1,pointerType:"mouse"}));return true})()')
            await asyncio.sleep(.2)
        async def create_workspace():
            await menu('进入项目工作')
            if not await evaluate("!!document.querySelector('[data-workspace-add-project]')"):
                await evaluate("document.querySelector('[data-composer-footer-item-id=\"composer.footer.home-workspace-selector\"] button')?.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,buttons:1,pointerType:'mouse'}))")
            await wait("!!document.querySelector('[data-workspace-add-project]')")
            await evaluate("document.querySelector('[data-workspace-add-project]').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,buttons:1,pointerType:'mouse'}))")
            await wait("[...document.querySelectorAll('[role=menuitem]')].some(x=>x.innerText==='新建空白项目')")
            await evaluate("[...document.querySelectorAll('[role=menuitem]')].find(x=>x.innerText==='新建空白项目').click()")
            await wait("!!document.querySelector('[role=dialog] input')")
            await evaluate("document.querySelector('[role=dialog] input').focus()")
            await call('Input.insertText', {'text': name})
            await evaluate("document.querySelector('[role=dialog] form').requestSubmit()")
            report.update(workspaceCreateSubmitted=1, stage='workspace_create_submitted')
            await wait('!document.querySelector("[role=dialog]") && document.body.innerText.includes(' + json.dumps(name) + ')')
            report['originalWorkspaceSelected'] = True
        try:
            await call('Page.enable')
            await call('Page.bringToFront')
            await call('Input.dispatchKeyEvent', {'type': 'keyDown', 'key': 'Escape', 'code': 'Escape', 'windowsVirtualKeyCode': 27})
            await call('Input.dispatchKeyEvent', {'type': 'keyUp', 'key': 'Escape', 'code': 'Escape', 'windowsVirtualKeyCode': 27})
            await evaluate("document.querySelector('[aria-label=\"关闭引导\"]')?.click()")
            await asyncio.sleep(.2)
            await evaluate("[...document.querySelectorAll('button')].find(b=>b.innerText==='跳过引导')?.click()")
            await evaluate("[...document.querySelectorAll('button')].find(b=>b.innerText==='新建任务')?.click()")
            await wait("location.pathname==='/' && !!document.querySelector('[contenteditable=true]')")
            if use_current_workspace:
                current = await evaluate("!!document.querySelector('[aria-label^=\"当前项目：\"]')")
                if not current: raise RuntimeError('Select the existing test workspace first')
                report['originalWorkspaceSelected'] = True
            else:
                await create_workspace()
            await asyncio.sleep(1)
            report['stage'] = 'opening_attachment_menu'
            if drag:
                await evaluate("(()=>{const data=new DataTransfer();data.items.add(new File([" + json.dumps(fixture.read_text()) + "],'agentshell-demo-feature.txt',{type:'text/plain'}));document.querySelector('[contenteditable=true]').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:data}));return true})()")
            else:
                await menu('添加附件')
                await wait("[...document.querySelectorAll('[role=menuitem]')].some(x=>x.innerText==='添加文件')")
                await call('Page.setInterceptFileChooserDialog', {'enabled': True})
                # Invoke the original accessible menu action; headless pointer coordinates
                # can miss this animated item without opening the file chooser.
                await evaluate("[...document.querySelectorAll('[role=menuitem]')].find(x=>x.innerText==='添加文件').click()")
                report['stage'] = 'file_picker_opened'
                await wait("!!document.querySelector('input[type=file]')")
                document = await call('DOM.getDocument')
                node = await call('DOM.querySelector', {'nodeId': document['root']['nodeId'], 'selector': 'input[type=file]'})
                await call('DOM.setFileInputFiles', {'nodeId': node['nodeId'], 'files': [str(fixture)]})
            report['stage'] = 'file_selected'
            await wait("document.body.innerText.includes('agentshell-demo-feature.txt') && !document.body.innerText.includes('正在上传')")
            await wait("(async()=>{const d=await window.__AGENTSHELL_DEMO_DIAGNOSTICS__({commandsOnly:true});return d.commands.some(x=>['agentcore_stage_attachment_paths','agentcore_stage_attachment_bytes'].includes(x.command)&&x.resolved>0)})()")
            report.update(originalAttachmentStaged=True, stage='attachment_staged')
            await evaluate("document.querySelector('[contenteditable=true]').focus()")
            await call('Input.insertText', {'text': '请读取我添加的测试附件，回复文件中的 Marker 值，不要修改任何文件。'})
            await wait("!!document.querySelector('[aria-label=\"发送消息\"]:not(:disabled)')")
            await evaluate("document.querySelector('[aria-label=\"发送消息\"]:not(:disabled)').click()")
            report.update(messageSubmitted=1, stage='message_submitted')
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                route = await evaluate('location.pathname')
                if isinstance(route, str) and route.startswith('/c/'):
                    cid = route.split('/')[2]
                    report['conversationId'] = cid
                    query = json.dumps({'conversationId': cid, 'expectedReply': MARKER})
                    result = await evaluate("(async()=>{try{return{ok:true,value:await window.__AGENTSHELL_DEMO_DIAGNOSTICS__(" + query + ")}}catch(e){return{ok:false,code:/^[A-Z_]{1,48}$/.test(e?.code)?e.code:'READ_UNAVAILABLE'}}})()")
                    if result.get('ok'):
                        report.update(result['value'])
                        report['originalReplyRendered'] = await evaluate("[...document.querySelectorAll('[data-role=assistant]')].some(x=>x.innerText.includes(" + json.dumps(MARKER) + "))")
                        report['originalAttachmentRendered'] = await evaluate("document.body.innerText.includes('agentshell-demo-feature.txt')")
                        report['terminalConfirmed'] = any(x['state'] == 'completed' for x in report.get('turns', []))
                        if report.get('replyMatched') and report['originalReplyRendered'] and report['terminalConfirmed'] and report['originalAttachmentRendered'] and report.get('canonicalAttachmentCount',0)>0:
                            report['stage'] = 'passed'
                            break
                    else: report['lastReadCode'] = result['code']
                await asyncio.sleep(1)
            report['commands'] = (await evaluate("window.__AGENTSHELL_DEMO_DIAGNOSTICS__({commandsOnly:true})"))['commands']
            if not await evaluate("!!document.querySelector('#enterprise-password')"):
                shot = await call('Page.captureScreenshot', {'format': 'png', 'captureBeyondViewport': False})
                (evidence / 'attachment-smoke.png').write_bytes(base64.b64decode(shot['data']))
        except Exception as error:
            report['inspectionFailed'] = True
            report['inspectionExceptionClass'] = type(error).__name__
        finally:
            (evidence / 'attachment-smoke.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
            print(json.dumps({key: report.get(key) for key in ['stage', 'workspaceCreateSubmitted', 'messageSubmitted', 'originalWorkspaceSelected', 'originalAttachmentStaged', 'conversationId', 'replyMatched', 'terminalConfirmed', 'inspectionFailed']}))

    if report.get('stage') != 'passed':
        raise SystemExit(1)

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, required=True)
    parser.add_argument('--timeout', type=int, default=180)
    parser.add_argument('--use-current-workspace', action='store_true')
    parser.add_argument('--drag', action='store_true', help='Exercise the unchanged original browser drag/drop acquisition flow')
    args = parser.parse_args()
    asyncio.run(main(args.port, args.timeout, args.use_current_workspace, args.drag))
