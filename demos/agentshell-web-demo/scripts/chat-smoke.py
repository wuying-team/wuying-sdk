"""Exercise one original-UI conversation in an explicitly supplied isolated Chrome.

Requires the authorized --live-password --hold-after-login session. This script
never receives credentials and submits exactly once; unknown writes are not retried.
Only owner IDs, states, counts and reply-match booleans enter its JSON evidence.
"""
import argparse
import os
import asyncio
import base64
import json
from pathlib import Path
import re
import time
import uuid
import urllib.request

import websockets

ROOT = Path(__file__).resolve().parent.parent
BASE_URL = os.environ.get('DEMO_URL', 'http://127.0.0.1:3016').rstrip('/')
EVIDENCE_ROOT = Path(os.environ.get('DEMO_EVIDENCE_DIR', str(ROOT / 'evidence')))
REPLY = 'Demo 会话验证成功'
PROMPT = '请只回复：' + REPLY + '。'
DETAIL_LABELS = {key: [json.loads((ROOT / '.cache/shell/src/i18n/locales' / (locale + '.json')).read_text())['conversation'][key]
                       for locale in ('zh-CN', 'zh-TW', 'en', 'ja')]
                 for key in ('fullReplyRetry', 'fullReplyLoading', 'messageDetailPartial')}


async def main(port, timeout, reopen=None, greeting=False, screenshots=True, artifact=False):
    prompt, reply = ('你好', None) if greeting else (PROMPT, REPLY)
    artifact_name = 'agentshell-native-artifact-' + uuid.uuid4().hex[:10] + '.txt' if artifact else None
    if artifact_name:
        prompt = '请只在当前工作空间创建一个文件 ' + artifact_name + '，内容为 ' + REPLY + '。将它作为产物附件返回；不要修改其他文件。完成后回复：' + REPLY + '。'
    pages = json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json', timeout=5))
    page = next(item for item in pages if item['type'] == 'page' and item['url'].startswith(BASE_URL + '/'))
    report = {'submissionCount': 0, 'createdConfirmed': None, 'replyMatched': None,
              'terminalConfirmed': None, 'realAgentMessageSent': None, 'stage': 'not_submitted', 'replyExpectation': 'nonempty' if greeting else 'marker'}
    if artifact_name: report['artifactFixtureFile'] = artifact_name
    evidence = EVIDENCE_ROOT
    evidence.mkdir(parents=True, exist_ok=True)
    report_name = 'chat-recovery.json' if reopen else 'chat-smoke.json'
    async with websockets.connect(page['webSocketDebuggerUrl'], max_size=12 * 1024 * 1024) as socket:
        sequence = 0

        async def call(method, params=None):
            nonlocal sequence
            sequence += 1
            requested = sequence
            await socket.send(json.dumps({'id': requested, 'method': method, 'params': params or {}}))
            while True:
                value = json.loads(await socket.recv())
                if value.get('id') == requested:
                    if 'error' in value:
                        raise RuntimeError('Browser command failed')
                    return value.get('result', {})

        async def evaluate(expression):
            result = await call('Runtime.evaluate', {'expression': expression, 'awaitPromise': True,
                                                    'returnByValue': True, 'timeout': 20000})
            if result.get('exceptionDetails'):
                raise RuntimeError('Original UI evaluation failed')
            return result.get('result', {}).get('value')

        async def wait_for(expression, seconds=30):
            deadline = time.monotonic() + seconds
            while time.monotonic() < deadline:
                if await evaluate(expression):
                    return
                await asyncio.sleep(.2)
            raise RuntimeError('Original UI readiness deadline')

        async def screenshot(name):
            if not screenshots:
                return
            if not await evaluate("!document.querySelector('#enterprise-password')"):
                return
            shot = await call('Page.captureScreenshot', {'format': 'png', 'captureBeyondViewport': False})
            (evidence / name).write_bytes(base64.b64decode(shot['data']))

        try:
            await call('Runtime.enable')
            await call('Page.enable')
            await wait_for("document.documentElement.dataset.windowLabel === 'main' && !document.querySelector('#enterprise-password')")
            await evaluate("document.querySelector('[aria-label=\"关闭引导\"]')?.click()")
            await asyncio.sleep(.2)
            await evaluate("Array.from(document.querySelectorAll('button')).find(b=>b.innerText.trim()==='跳过引导')?.click()")
            if reopen:
                selector = json.dumps(f'[data-conversation-id="{reopen}"]')
                await wait_for('!!document.querySelector(' + selector + ')', seconds=60)
                await evaluate('document.querySelector(' + selector + ').click()')
                await wait_for('location.pathname===' + json.dumps('/c/' + reopen))
                report.update(stage='original_sidebar_reopened', originalSidebarReopened=True)
            else:
                await evaluate("Array.from(document.querySelectorAll('button')).find(b=>b.innerText.trim()==='新建任务')?.click()")
                await wait_for("location.pathname==='/' && !!document.querySelector('[contenteditable=true]')")
                await evaluate("document.querySelector('[contenteditable=true]').focus()")
                await call('Input.insertText', {'text': prompt})
                await wait_for("!!document.querySelector('[aria-label=\"发送消息\"]:not(:disabled)')", seconds=60)
                # Use the original button's accessible click path. Coordinate events
                # can miss an animated/reflowing footer in headless Chrome. The
                # original onClick explicitly handles detail=0 without a pointer
                # pre-submit, so this invokes that handler exactly once.
                await evaluate("document.querySelector('[aria-label=\"发送消息\"]:not(:disabled)').click()")
                report.update(submissionCount=1, stage='submitted')
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                route = await evaluate('location.pathname')
                if isinstance(route, str) and route.startswith('/c/'):
                    conversation_id = route.split('/')[2]
                    report.update(conversationId=conversation_id, stage='route_created')
                    query = json.dumps({'conversationId': conversation_id, **({'expectedReply': reply} if reply is not None else {})})
                    outcome = await evaluate("(async()=>{try{return{ok:true,value:await window.__AGENTSHELL_DEMO_DIAGNOSTICS__(" + query + ")}}catch(e){return{ok:false,code:/^[A-Z_]{1,48}$/.test(e?.code)?e.code:'READ_UNAVAILABLE'}}})()")
                    if outcome.get('ok'):
                        actual = outcome['value']
                        report.update(actual)
                        report['terminalConfirmed'] = any(turn['state'] == 'completed' for turn in actual.get('turns', []))
                        observed = (actual.get('messageCount', 0) > 0 if actual.get('messageCountKnown') else None)
                        report['acceptedMessageObserved'] = observed
                        report['realAgentMessageSent'] = False if reopen else observed
                        ui_reply = await evaluate("Array.from(document.querySelectorAll('[data-role=\"assistant\"]')).some(node=>(" + json.dumps(reply) + "===null?node.innerText.trim().length>0:node.innerText.includes(" + json.dumps(reply) + ")))")
                        ui_idle = await evaluate("!document.querySelector('[data-composer-footer-item-id=\"composer.footer.stop\"]')")
                        sidebar_present = await evaluate('!!document.querySelector(' + json.dumps(f'[data-conversation-id="{conversation_id}"]') + ')')
                        report.update(originalReplyRendered=bool(ui_reply), originalComposerIdle=bool(ui_idle),
                                      originalSidebarContainsConversation=bool(sidebar_present))
                        reply_ok = bool(actual.get('messageCountKnown') and actual.get('assistantNonemptyTextCount', 0) > 0) if reply is None else report.get('replyMatched')
                        report['replyNonemptyConfirmed'] = bool(actual.get('messageCountKnown') and actual.get('assistantNonemptyTextCount', 0) > 0)
                        if report.get('createdConfirmed') and reply_ok and report['terminalConfirmed'] and ui_reply and ui_idle and sidebar_present:
                            # The original sealed bubble reads a separate full
                            # body. A visible summary alone cannot pass this test.
                            await evaluate("document.querySelector('[data-conversation-message-detail] button[aria-expanded=false]')?.click();true")
                            labels = json.dumps(DETAIL_LABELS)
                            detail = await evaluate("(()=>{const labels=" + labels + ";const text=document.body.innerText;const panel=document.querySelector('[data-conversation-message-turn-detail]');return {originalFullReplyErrorAbsent:!labels.fullReplyRetry.some(x=>text.includes(x)),originalFullReplyLoadingAbsent:!labels.fullReplyLoading.some(x=>text.includes(x)),originalFullReplyPartialAbsent:!labels.messageDetailPartial.some(x=>text.includes(x)),originalFullReplyDetailLoaded:!!panel&&panel.textContent.trim().length>0}})()")
                            report.update(detail)
                            if all(detail.values()):
                                # Intercept only this isolated test document's
                                # clipboard methods. Never read/write the OS clipboard.
                                copy_key = conversation_id + ':' + '|'.join(turn['turnId'] for turn in actual.get('turns', []))
                                copy = await evaluate("""(()=>{const key=%s;if(window.__DEMO_COPY_PROBE__?.key!==key){const p={key,writes:0,matched:false};window.__DEMO_COPY_PROBE__=p;const check=text=>{p.matched=typeof text==='string'&&text.trim().length>0&&(%s===null||text.includes(%s))};Object.defineProperty(navigator.clipboard,'writeText',{configurable:true,value:async text=>{p.writes++;check(text)}});Object.defineProperty(navigator.clipboard,'write',{configurable:true,value:async items=>{p.writes++;const blob=await items[0].getType('text/plain');check(await blob.text())}});[...document.querySelectorAll('[data-conversation-turn-copy-footer]')].at(-1)?.querySelector('button:first-of-type:not(:disabled)')?.click()}return {originalFullReplyCopyValidated:window.__DEMO_COPY_PROBE__.writes===1&&window.__DEMO_COPY_PROBE__.matched,originalCopyWriteCount:window.__DEMO_COPY_PROBE__.writes}})()""" % (json.dumps(copy_key), json.dumps(reply), json.dumps(reply)))
                                report.update(copy)
                                if copy['originalFullReplyCopyValidated']:
                                    report['stage'] = 'reply_confirmed'
                                    await screenshot('real-chat-recovered.png' if reopen else 'real-chat.png')
                                    break
                    else:
                        report['lastReadCode'] = outcome.get('code')
                await asyncio.sleep(3)
            if report['stage'] != 'reply_confirmed':
                raise RuntimeError('Conversation reply deadline; write not retried')
        except Exception as error:
            report['stage'] = 'failed_or_unknown'
            report['diagnostic'] = str(error) if isinstance(error, RuntimeError) else 'Browser inspection failed'
            await screenshot('real-chat-failure.png')
        finally:
            (evidence / report_name).write_text(json.dumps(report, ensure_ascii=False, indent=2))
            print(json.dumps(report, ensure_ascii=False))
    if report['stage'] != 'reply_confirmed':
        raise SystemExit(1)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, required=True)
    parser.add_argument('--timeout', type=int, default=150)
    parser.add_argument('--reopen-conversation', help='Read an existing conversation through the original sidebar; never sends')
    parser.add_argument('--artifact', action='store_true', help='Create one unique caller-owned text fixture through original UI')
    parser.add_argument('--greeting', action='store_true', help='Submit an ordinary greeting; require nonempty owner text and a nonempty complete copy')
    parser.add_argument('--no-screenshot', action='store_true', help='Keep metadata-only evidence when reopening a user conversation')
    arguments = parser.parse_args()
    if not 1024 <= arguments.port <= 65535 or not 30 <= arguments.timeout <= 300:
        parser.error('Expected a local Chrome port and timeout between 30 and 300 seconds')
    if arguments.artifact and (arguments.reopen_conversation or arguments.greeting):
        parser.error('Artifact fixture requires a new marker conversation')
    if arguments.reopen_conversation and not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,255}', arguments.reopen_conversation):
        parser.error('Invalid conversation ID')
    asyncio.run(main(arguments.port, arguments.timeout, arguments.reopen_conversation, arguments.greeting, not arguments.no_screenshot, arguments.artifact))
