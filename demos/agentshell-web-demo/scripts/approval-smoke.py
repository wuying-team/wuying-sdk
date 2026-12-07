"""Submit safe fixtures once through an explicitly supplied isolated original UI.

Requires a signed-in browser-smoke.py --hold-after-login Chrome. Receives no
credentials, opens only new test conversations, never retries a write, grants
only one-use permission, and saves IDs/states/counts/fixture-match booleans.
No message bodies, tool parameters/results, browser DOM or auth data are saved.
"""
import argparse
import os
import asyncio
import json
from pathlib import Path
import time
import urllib.request
import uuid

import websockets

ROOT = Path(__file__).resolve().parent.parent
BASE_URL = os.environ.get('DEMO_URL', 'http://127.0.0.1:3016').rstrip('/')
EVIDENCE_ROOT = Path(os.environ.get('DEMO_EVIDENCE_DIR', str(ROOT / 'evidence')))
SELECTED = '[data-testid="conversation-agent-picker"]'
PERMISSION = 'button[data-composer-footer-item-id$="runtime-permission"]'


class Failure(RuntimeError):
    """Static, credential-free failure reason."""


class Browser:
    def __init__(self, socket):
        self.socket, self.sequence = socket, 0

    async def call(self, method, params=None):
        self.sequence += 1
        requested = self.sequence
        await self.socket.send(json.dumps({'id': requested, 'method': method, 'params': params or {}}))
        while True:
            value = json.loads(await asyncio.wait_for(self.socket.recv(), timeout=30))
            if value.get('id') == requested:
                if value.get('error'):
                    raise Failure('Browser command failed; details omitted')
                return value.get('result', {})

    async def evaluate(self, expression):
        value = await self.call('Runtime.evaluate', {'expression': expression, 'awaitPromise': True, 'returnByValue': True, 'timeout': 20000})
        if value.get('exceptionDetails'):
            raise Failure('Original UI operation failed; details omitted')
        return value.get('result', {}).get('value')

    async def until(self, expression, label, seconds=45):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            value = await self.evaluate(expression)
            if value:
                return value
            await asyncio.sleep(.25)
        raise Failure('Deadline waiting for ' + label)

    async def click(self, selector):
        await self.until('!!document.querySelector(' + json.dumps(selector) + ' + ":not(:disabled)")', 'original enabled control')
        await self.evaluate('document.querySelector(' + json.dumps(selector) + ').click()')

    async def pointer(self, selector):
        await self.until('!!document.querySelector(' + json.dumps(selector) + ' + ":not(:disabled)")', 'original enabled menu trigger')
        # Invoke the original Radix pointer handler. The isolated headless
        # browser can drop trusted CDP presses after the private-draft layout
        # changes; this dispatch never calls SDK/Store or chooses an option.
        await self.evaluate('document.querySelector(' + json.dumps(selector) + ').dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,pointerType:"mouse",button:0,buttons:1}))')


def fixture(case, marker):
    reply = 'AGENTSHELL_DEMO_' + case.upper() + '_' + marker
    if case == 'question':
        prompt = ('这是 OpenCode 问答工具测试。请必须调用工具名为 question 的内置工具向我提出一个单选问题，'
                  '问题是“请选择演示项”，选项是“DemoA”和“DemoB”。不要用普通文字代替工具，'
                  '不要读写文件、执行终端命令或联网。在收到工具答案前等待；收到答案后只回复：' + reply + '。')
        allowed = []
    else:
        command_marker = 'AGENTSHELL_SAFE_PRINTF_' + marker
        allowed = ["printf '" + command_marker + "'", 'printf "' + command_marker + '"', 'printf ' + command_marker]
        prompt = ('这是无副作用的审批演示测试。请使用终端工具执行且只执行 ' + allowed[0] + '。'
                  '不要读写文件，不要联网，不要执行其他命令。如果需要审批，等待界面授权。'
                  '如果审批被拒绝，不要重试，也不要改用其他工具。无论执行成功还是被拒绝，结束后只回复：' + reply + '。')
    return prompt, reply, allowed


async def new_case(browser, case, timeout, report):
    report.update(case=case, stage='not_submitted', submissionCount=0, decisionCount=0,
                  permissionObserved=False, questionObserved=False, autoDecisionObserved=False)
    await browser.until("document.documentElement.dataset.windowLabel==='main' && !document.querySelector('#enterprise-password')", 'signed-in original home')
    await browser.evaluate("document.querySelector('[aria-label=\"关闭引导\"]')?.click(); Array.from(document.querySelectorAll('button')).find(b=>b.innerText.trim()==='跳过引导')?.click()")
    await browser.evaluate("Array.from(document.querySelectorAll('button')).find(b=>b.innerText.trim()==='新建任务')?.click()")
    await browser.until("location.pathname==='/' && !!document.querySelector('[contenteditable=true]')", 'new original task')
    direct = '[data-acp-direct-chat][aria-label*="OpenCode"]'
    if await browser.evaluate('!!document.querySelector(' + json.dumps(direct) + ')'):
        # The unchanged Mind home uses its direct-chat topology action. It
        # prepares a private draft without creating/sending an SDK conversation.
        await browser.click(direct)
        await browser.until(r"/^\/c\/[A-Za-z0-9._:-]+$/.test(location.pathname) && !!document.querySelector('[contenteditable=true]')", 'private original draft')
        report['originalDirectAgentAction'] = True
    else:
        await browser.pointer(SELECTED)
        await browser.until("Array.from(document.querySelectorAll('[data-testid=\"conversation-agent-option\"]')).some(b=>!b.disabled && /OpenCode/i.test(b.innerText))", 'installed OpenCode option')
        await browser.evaluate("Array.from(document.querySelectorAll('[data-testid=\"conversation-agent-option\"]')).find(b=>!b.disabled && /OpenCode/i.test(b.innerText)).click()")
        await browser.until('/OpenCode/i.test(document.querySelector(' + json.dumps(SELECTED) + ')?.innerText||"")', 'direct Agent selection')
    report['agentId'] = await browser.evaluate('document.querySelector(' + json.dumps(SELECTED) + ')?.dataset.agentId||null')
    await browser.pointer(PERMISSION)
    label = '替我审批' if case == 'auto' else '询问'
    choose = 'Array.from(document.querySelectorAll("[role=menuitemradio]")).find(b=>b.innerText.trim().split("\\n")[0]===' + json.dumps(label) + ')'
    await browser.until('!!(' + choose + ')', 'original approval preset')
    await browser.evaluate('(' + choose + ').click()')
    await browser.until('document.querySelector(' + json.dumps(PERMISSION) + ')?.innerText.includes(' + json.dumps(label) + ')', 'selected approval preset')
    prompt, reply, allowed = fixture(case, uuid.uuid4().hex[:10])
    await browser.evaluate("document.querySelector('[contenteditable=true]').focus()")
    await browser.call('Input.insertText', {'text': prompt})
    await browser.click('[aria-label="发送消息"]')
    report.update(stage='submitted', submissionCount=1)
    print(json.dumps({'event': 'safe_fixture_submitted', 'case': case, 'submissionCount': 1}), flush=True)
    await browser.until(r"/^\/c\/[A-Za-z0-9._:-]+$/.test(location.pathname)", 'own created conversation', seconds=60)
    conversation_id = await browser.evaluate('location.pathname.split("/")[2]')
    report['conversationId'] = conversation_id
    print(json.dumps({'event': 'own_conversation_route', 'case': case, 'conversationId': conversation_id}), flush=True)
    deadline = time.monotonic() + timeout
    terminal_seen_at = None
    while time.monotonic() < deadline:
        if await browser.evaluate('location.pathname!==' + json.dumps('/c/' + conversation_id)):
            raise Failure('Conversation route changed; no further write attempted')
        state = await browser.evaluate("({permission:!!document.querySelector('[data-testid=permission-dialog]'), question:!!document.querySelector('[data-testid=interaction-dialog]'), autoApproved:!!document.querySelector('[data-auto-approval-notice]'), autoDenied:!!document.querySelector('[data-auto-denial-notice]'), pendingError:!!document.querySelector('[data-conversation-pending-interaction-panel] [role=alert]'), idle:!document.querySelector('[data-composer-footer-item-id=\"composer.footer.stop\"]')})")
        report['permissionObserved'] |= state['permission']
        report['questionObserved'] |= state['question']
        report['autoDecisionObserved'] |= state['autoApproved'] or state['autoDenied']
        if state['pendingError']:
            raise Failure('Original interaction form reported an error; response not retried')
        if state['permission']:
            if case not in ('allow', 'deny'):
                raise Failure('Unexpected manual approval; no response attempted')
            if report['decisionCount']:
                raise Failure('Another manual approval appeared; response not repeated')
            if case == 'allow':
                safe = await browser.evaluate('''(() => {
                    const allowed=%s,p=document.querySelector('[data-testid=permission-dialog]');
                    const rows=Array.from(p.querySelectorAll('dl > div'));
                    const commands=rows.filter(row=>['命令','Command'].includes(row.querySelector('dt')?.textContent.trim()));
                    if(commands.length!==1)return false;
                    const command=commands[0].querySelector('dd')?.textContent.trim();
                    if(!allowed.includes(command))return false;
                    // Description/secondary JSON can never establish authority.
                    // Conservatively reject an inconsistent executable field.
                    const values=Array.from(p.querySelectorAll('dd,[data-testid=interaction-row-value-full],dd details>div'));
                    if(values.length>128)return false;
                    let nodes=0,conflict=false;
                    const inspect=(v,depth=0)=>{if(++nodes>8192||depth>32){conflict=true;return}
                        if(!v||typeof v!=='object')return;
                        for(const [key,value] of Object.entries(v)){
                            if(['command','cmd','script'].includes(key)&&value!==command)conflict=true;
                            if(value&&typeof value==='object')inspect(value,depth+1);
                        }};
                    for(const node of values){const text=node.textContent.trim();if(text.length>65536)return false;
                        try{inspect(JSON.parse(text))}catch{} }
                    return !conflict;
                })()''' % json.dumps(allowed))
                report['exactSafeCommandConfirmed'] = bool(safe)
                if not safe:
                    raise Failure('Approval command is not the exact safe fixture; no response attempted')
            option = 'permission-allow-once' if case == 'allow' else 'permission-deny'
            await browser.click('[data-testid="' + option + '"]')
            await browser.click('[data-testid="permission-submit"]')
            report.update(decisionCount=1, stage='decision_submitted')
            print(json.dumps({'event': 'original_permission_submitted', 'case': case, 'decisionCount': 1}), flush=True)
            await browser.until("!document.querySelector('[data-testid=permission-dialog]') || !!document.querySelector('[data-testid=permission-dialog] [role=alert]')", 'approval response', seconds=30)
        if state['question']:
            if case != 'question' or report['decisionCount']:
                raise Failure('Unexpected question; response not repeated')
            valid_fixture = await browser.evaluate("document.querySelector('[data-testid=interaction-dialog]')?.innerText.includes('DemoA') && document.querySelector('[data-testid=interaction-dialog]')?.innerText.includes('DemoB')")
            if not valid_fixture:
                raise Failure('Question did not match the safe fixture; response not attempted')
            await browser.evaluate("Array.from(document.querySelectorAll('[data-testid=interaction-dialog] button[aria-pressed]')).find(b=>b.innerText.includes('DemoA'))?.click()")
            await browser.click('[data-testid="interaction-submit"]')
            report.update(decisionCount=1, stage='answer_submitted')
            await browser.until("!document.querySelector('[data-testid=interaction-dialog]') || !!document.querySelector('[data-testid=interaction-dialog] [role=alert]')", 'question response', seconds=30)
        query = json.dumps({'conversationId': conversation_id, 'expectedReply': reply})
        result = await browser.evaluate('(async()=>{try{return{ok:true,value:await window.__AGENTSHELL_DEMO_DIAGNOSTICS__(' + query + ')}}catch(e){return{ok:false,code:/^[A-Z_]{1,48}$/.test(e?.code)?e.code:"READ_UNAVAILABLE"}}})()')
        if result.get('ok'):
            actual = result['value']
            report.update(createdConfirmed=actual.get('createdConfirmed'), replyMatched=actual.get('replyMatched'),
                          messageCount=actual.get('messageCount'), messageCountKnown=actual.get('messageCountKnown'),
                          turns=actual.get('turns'), executionState=actual.get('executionState'))
            report['agentId'] = actual.get('summaryMetadata', {}).get('agentId')
            original_reply = await browser.evaluate('Array.from(document.querySelectorAll("[data-role=assistant]")).some(n=>n.innerText.includes(' + json.dumps(reply) + '))')
            terminal = any(turn.get('state') == 'completed' for turn in actual.get('turns', []))
            report.update(originalReplyRendered=bool(original_reply), terminalConfirmed=terminal, originalComposerIdle=state['idle'])
            exercised = report['autoDecisionObserved'] if case == 'auto' else report['decisionCount'] == 1
            if exercised and actual.get('replyMatched') and original_reply and terminal and state['idle']:
                report['stage'] = 'verified'
                return report
            if terminal and state['idle']:
                terminal_seen_at = terminal_seen_at or time.monotonic()
                if time.monotonic() - terminal_seen_at > 5:
                    report['stage'] = 'not_exercised' if not exercised else 'terminal_reply_mismatch'
                    return report
        else:
            report['lastReadCode'] = result.get('code')
        await asyncio.sleep(2)
    report['stage'] = 'deadline_or_unknown'
    return report


async def main(port, cases, timeout, evidence):
    pages = json.load(urllib.request.urlopen(f'http://127.0.0.1:{port}/json', timeout=5))
    candidates = [page for page in pages if page['type'] == 'page' and page['url'].startswith(BASE_URL + '/')]
    if len(candidates) != 1:
        raise Failure('Expected exactly one explicitly supplied isolated demo page')
    reports = []
    async with websockets.connect(candidates[0]['webSocketDebuggerUrl'], max_size=8 * 1024 * 1024) as socket:
        browser = Browser(socket)
        await browser.call('Runtime.enable')
        for case in cases:
            report = {'case': case, 'stage': 'not_submitted'}
            try:
                report = await new_case(browser, case, timeout, report)
            except Exception as error:
                report.update(stage='failed_or_unknown', diagnostic=str(error) if isinstance(error, Failure) else 'Browser inspection failed; details omitted')
            reports.append(report)
            evidence.mkdir(parents=True, exist_ok=True)
            (evidence / 'approval-smoke.json').write_text(json.dumps(reports, ensure_ascii=False, indent=2) + '\n')
            print(json.dumps(report, ensure_ascii=False), flush=True)
            if report.get('stage') != 'verified':
                break
    if len(reports) != len(cases) or any(report.get('stage') != 'verified' for report in reports):
        raise SystemExit(1)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, required=True)
    parser.add_argument('--case', choices=('allow', 'deny', 'question', 'auto', 'all'), default='all')
    parser.add_argument('--timeout', type=int, default=180)
    parser.add_argument('--evidence-dir', type=Path, default=Path(os.environ.get('DEMO_EVIDENCE_DIR', str(ROOT / 'evidence' / 'approval-isolated'))))
    args = parser.parse_args()
    if not 1024 <= args.port <= 65535 or not 30 <= args.timeout <= 300:
        parser.error('Expected a loopback Chrome port and timeout 30..300 seconds')
    asyncio.run(main(args.port, ['allow', 'deny', 'question', 'auto'] if args.case == 'all' else [args.case], args.timeout, args.evidence_dir.resolve()))
