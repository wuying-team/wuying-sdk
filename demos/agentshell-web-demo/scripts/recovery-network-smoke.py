"""One controlled original-UI send across a browser network pause.

Uses only an explicitly supplied isolated test Chrome; never retries input.
JSON contains IDs, closed states/counts and booleans. Screenshots contain only
this newly created numerical-response fixture. Network settings are restored.
"""
import argparse
import asyncio
import base64
import importlib.util
import json
from pathlib import Path
import time
import urllib.request
import websockets

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('approval_browser', ROOT / 'scripts/approval-smoke.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

async def main(port):
    page = next(p for p in json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json', timeout=5))
                if p['type'] == 'page' and p['url'].startswith('http://127.0.0.1:3016/'))
    folder = ROOT / 'evidence/recovery-unavailable/final'
    folder.mkdir(parents=True, exist_ok=True)
    report = {'submissionCount': 0, 'pauseSeconds': 8, 'stage': 'initial'}
    async with websockets.connect(page['webSocketDebuggerUrl'], max_size=12*1024*1024) as ws:
        b = module.Browser(ws)
        try:
            await b.call('Network.enable')
            await b.evaluate("[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='新建任务')?.click();true")
            await b.until("location.pathname==='/'&&!!document.querySelector('[contenteditable=true]')", 'original home')
            before = await b.evaluate("(async()=>{const d=await window.__AGENTSHELL_DEMO_DIAGNOSTICS__({commandsOnly:true});return d.commands.find(x=>x.command==='agentcore_send_conversation_message')?.resolved??0})()")
            await b.evaluate("document.querySelector('[contenteditable=true]').focus();true")
            await b.call('Input.insertText', {'text': '这是浏览器网络恢复测试。请逐行输出从1到1200的数字，每行只写一个数字，不要操作工具、文件或网络。'})
            await b.until("!!document.querySelector('[aria-label=\"发送消息\"]:not(:disabled)')", 'original send')
            await b.evaluate("document.querySelector('[aria-label=\"发送消息\"]:not(:disabled)').click();true")
            report['submissionCount'] = 1
            await b.until("location.pathname.startsWith('/c/')&&(async()=>{const d=await window.__AGENTSHELL_DEMO_DIAGNOSTICS__({commandsOnly:true});return (d.commands.find(x=>x.command==='agentcore_send_conversation_message')?.resolved??0)>"+str(before)+"})()", 'accepted SDK receipt', 60)
            cid = (await b.evaluate('location.pathname')).split('/')[2]
            report['conversationId'] = cid
            report['busyBeforePause'] = await b.evaluate("!!document.querySelector('[data-composer-footer-item-id=\"composer.footer.stop\"]')")
            await b.call('Network.emulateNetworkConditions', {'offline': True, 'latency': 0, 'downloadThroughput': 0, 'uploadThroughput': 0})
            report['offlineApplied'] = await b.evaluate('navigator.onLine===false')
            report['stage'] = 'offline'
            await asyncio.sleep(report['pauseSeconds'])
            await b.call('Network.emulateNetworkConditions', {'offline': False, 'latency': 0, 'downloadThroughput': -1, 'uploadThroughput': -1})
            report['onlineRestored'] = await b.evaluate('navigator.onLine===true')
            report['stage'] = 'waiting_owner'
            deadline = time.monotonic()+240
            while time.monotonic()<deadline:
                value = await b.evaluate('(async()=>{try{return{ok:true,value:await window.__AGENTSHELL_DEMO_DIAGNOSTICS__('+json.dumps({'conversationId':cid})+')}}catch(e){return{ok:false,code:/^[A-Z_]{1,48}$/.test(e?.code)?e.code:"READ_UNAVAILABLE"}}})()')
                ui = await b.evaluate("({idle:!document.querySelector('[data-composer-footer-item-id=\"composer.footer.stop\"]'),recoveryErrorAbsent:!document.body.innerText.includes('SDK_RECOVERY_UNAVAILABLE'),unknownErrorAbsent:!document.body.innerText.includes('SDK_OUTCOME_UNKNOWN'),unreachableAbsent:!document.body.innerText.includes('云电脑当前不可达')})")
                report['ui'] = ui
                if value['ok']:
                    owner = value['value']
                    report['owner'] = owner
                    if owner['messageCountKnown'] and owner['assistantNonemptyTextCount']>0 and owner['executionState']=='idle' and any(t['state']=='completed' for t in owner['turns']) and all(ui.values()):
                        report['stage'] = 'passed'
                        break
                else:
                    report['lastReadCode'] = value['code']
                await asyncio.sleep(3)
            report['recoveryCallbackActuallyObserved'] = bool(report.get('owner',{}).get('recovery'))
            if report['stage']!='passed':
                report['stage'] = 'failed_or_unknown'
        except Exception as error:
            report.update(stage='inspection_failed', exceptionClass=type(error).__name__)
        finally:
            try:
                await b.call('Network.emulateNetworkConditions', {'offline': False, 'latency': 0, 'downloadThroughput': -1, 'uploadThroughput': -1})
                if report.get('conversationId') and await b.evaluate('location.pathname==='+json.dumps('/c/'+report['conversationId'])):
                    if report['stage']!='passed':
                        report['cleanupStopClicked'] = await b.evaluate("(()=>{const p=document.querySelector('[data-composer-footer-item-id=\"composer.footer.stop\"]');const b=p?.matches('button')?p:p?.querySelector('button');if(b&&!b.disabled){b.click();return true}return false})()")
                    if not await b.evaluate("!!document.querySelector('#enterprise-password')"):
                        shot=await b.call('Page.captureScreenshot', {'format':'png','captureBeyondViewport':False})
                        (folder/'network.png').write_bytes(base64.b64decode(shot['data']))
            except Exception:
                report['cleanupInspectionFailed'] = True
            (folder/'network.json').write_text(json.dumps(report, ensure_ascii=False, indent=2)+'\n')
            print(json.dumps({key:report.get(key) for key in ['stage','submissionCount','conversationId','busyBeforePause','offlineApplied','onlineRestored','recoveryCallbackActuallyObserved','cleanupStopClicked']}))
    if report['stage']!='passed':
        raise SystemExit(1)

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--port',type=int,required=True)
    asyncio.run(main(p.parse_args().port))
