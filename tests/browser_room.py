"""可选的浏览器回归测试。需要 Python Playwright、本机 Edge 和 Node.js。

运行 python tests/browser_room.py。仅使用临时浏览器与模拟麦克风。
"""
import json
import subprocess
from pathlib import Path

from playwright.sync_api import sync_playwright


# 测试驱动通过子进程标准输入注入流局、断线，不开放测试 HTTP 接口。
SERVER = """
const {server, rooms, syncRoom} = require('./server');
server.listen(0, '127.0.0.1', () => console.log(server.address().port));
require('readline').createInterface({input: process.stdin}).on('line', cmd => {
  const r = [...rooms.values()].at(-1);
  if (cmd === 'draw') { r.game.finishDraw(); syncRoom(r); }
  if (cmd === 'drop') r.clients.values().next().value.end();
  console.log(JSON.stringify({ rooms: rooms.size, mic: r?.seats.map(s => s?.micOn) }));
});
"""


def wait(p, expr):
    p.wait_for_function(expr, timeout=10000)


def audio(p):
    wait(p, """[...document.querySelectorAll('#remoteAudioContainer audio')].some(
        e => e.srcObject?.getAudioTracks()[0]?.readyState === 'live' && e.currentTime > 0 && !e.paused
    )""")


def join(p, code):
    p.click('#btnOpenJoin')
    p.fill('#joinCodeInput', code)
    p.click('#btnConfirmJoin')
    p.wait_for_selector('#btnReadyRoom:enabled')


def check(browser, proc):
    url = 'http://127.0.0.1:' + proc.stdout.readline().strip()
    errors = []

    def command(name='status'):
        proc.stdin.write(name + '\n')
        proc.stdin.flush()
        return json.loads(proc.stdout.readline())

    def page(browser, width=1280, height=780, context=None):
        ctx = context or browser.new_context(viewport={'width': width, 'height': height})
        p = ctx.new_page()
        p.on('pageerror', lambda e: errors.append(str(e)))
        p.set_default_timeout(10000)
        p.goto(url)
        return p

    a, b, c, d = page(browser), page(browser), page(browser, 390, 844), page(browser, 844, 390)
    pages = [a, b, c, d]
    a.evaluate('()=>{btnCreateRoom.click();btnCreateRoom.click()}')
    a.wait_for_selector('#btnStartRoom:enabled')
    assert command()['rooms'] == 1
    code = a.locator('#waitRoomCode').text_content()
    for p in pages[1:]:
        join(p, code)
        a.wait_for_selector('#btnStartRoom:disabled')
        p.click('#btnReadyRoom')
    a.wait_for_selector('#btnStartRoom:enabled')
    d.reload()
    d.wait_for_selector('#btnReadyRoom:enabled')
    a.wait_for_selector('#btnStartRoom:disabled')
    d.click('#btnReadyRoom')
    a.wait_for_selector('#btnStartRoom:enabled')
    a.evaluate('()=>{btnStartRoom.click();btnStartRoom.click()}')
    for p in pages:
        p.wait_for_selector('#tableView')
    a.click('#btnSettings')
    a.click('#btnBackHall')
    wait(a, "btnBackHall.textContent==='接管'")
    a.click('#btnSettings')
    a.click('#btnBackHall')
    wait(a, "btnBackHall.textContent==='托管'")

    print('room, reload cancels ready, duplicate click, manual AI OK', flush=True)
    lo, hi = sorted([a, b], key=lambda p: p.evaluate("localStorage.yihuang_client_id_v1"))
    for p in [hi, lo]:
        p.click('#btnMic')
        p.wait_for_selector('#btnMic.active')
        wait(p, "document.querySelector('#seatBadge0').classList.contains('mic-on')")
        if p is hi:
            wait(lo, "document.querySelectorAll('.seat-badge.mic-on').length === 1")
    audio(a)
    audio(b)

    print('voice large then small OK', flush=True)
    a.evaluate("window.testAudio=document.querySelector('#remoteAudioContainer audio').srcObject.id")
    command('draw')
    for p in pages:
        p.wait_for_selector('#roundModal')
    assert a.locator('#roundVoice, #roundModal .kan-log-list').count() == 0
    assert a.locator('#roundModal .round-avatar').count() == 4
    for p in pages[:3]:
        p.click('#btnNextRound')
    a.wait_for_selector('#roundModal .is-ready .round-avatar')
    assert a.locator('#roundModal .modal-actions button').evaluate_all(
        'buttons => buttons.map(b=>b.id)') == ['btnModalHall','btnReturnRoom','btnNextRound']
    for p in pages:
        wait(p, "btnNextRound.textContent.includes('3/4')")
    c.click('#btnNextRound')
    for p in pages:
        wait(p, "btnNextRound.textContent.includes('2/4')")
    c.click('#btnNextRound')
    a.locator('#btnSpeaker').dispatch_event('click')
    assert a.evaluate("document.querySelector('#remoteAudioContainer audio').muted")
    a.locator('#btnSpeaker').dispatch_event('click')
    d.click('#btnNextRound')
    for p in pages:
        p.wait_for_selector('#roundModal', state='hidden')
    audio(a)
    audio(b)
    assert a.evaluate("testAudio===document.querySelector('#remoteAudioContainer audio').srcObject.id")

    print('3/4 -> 2/4 -> next, voice unchanged OK', flush=True)
    command('drop')
    wait(b, "!document.querySelector('#remoteAudioContainer audio')")
    audio(a)
    audio(b)

    print('reconnect voice OK', command(), flush=True)
    command('draw')
    a.wait_for_selector('#roundModal')
    for p in [a, b]:
        p.locator('#btnMic').dispatch_event('click')
    wait(b, "!document.querySelector('#remoteAudioContainer audio')")
    for p in [lo, hi]:
        p.locator('#btnMic').dispatch_event('click')
        p.wait_for_selector('#btnMic.active')
        if p is lo:
            wait(hi, "document.querySelectorAll('.seat-badge.mic-on').length === 1")
    audio(a)
    audio(b)

    print('voice small then large OK', flush=True)
    for p in [c, d]:
        p.locator('#btnMic').dispatch_event('click')
    for p in pages:
        wait(p, """[...document.querySelectorAll('#remoteAudioContainer audio')].filter(
            e => e.srcObject?.getAudioTracks()[0]?.readyState === 'live' && e.currentTime > 0 && !e.paused
        ).length === 3""")
    print('four-way voice on desktop, portrait and landscape OK', flush=True)

    b.click('#btnModalHall')
    b.wait_for_selector('#hallView')
    wait(a, "btnNextRound.textContent.includes('0/3')")
    wait(a, "document.querySelectorAll('#remoteAudioContainer audio').length === 2")
    b.click('#btnCloseSummary')
    b.click('#btnOpenJoin')
    b.fill('#joinCodeInput', code)
    b.click('#btnConfirmJoin')
    b.wait_for_selector('#roundModal')
    b.click('#btnNextRound')
    wait(a, "btnNextRound.textContent.includes('1/4')")
    clone = page(browser, context=b.context)
    clone.click('#btnOpenJoin')
    clone.fill('#joinCodeInput', code)
    clone.click('#btnConfirmJoin')
    clone.wait_for_selector('#roundModal')
    b.wait_for_selector('#hallView')

    print('rejoin and tab handover OK', flush=True)
    for p in [clone, a, c, d]:
        p.click('#btnModalHall')
        p.wait_for_selector('#hallView')
    assert command()['rooms'] == 0

    print('all leave OK', flush=True)
    a = page(browser)
    a.click('#btnCreateRoom')
    a.click('#btnStartRoom')
    a.wait_for_selector('#tableView')
    a.evaluate("""() => {
      navigator.mediaDevices.getUserMedia = () => new Promise(resolve=>{
        window.grant=()=>resolve({getTracks:()=>[{stop:()=>window.stopped=true}]});
      });
      btnMic.click()
    }""")
    command('draw')
    a.wait_for_selector('#roundModal')
    a.click('#btnModalHall')
    a.wait_for_selector('#hallView')
    a.evaluate('grant()')
    wait(a, 'window.stopped===true')
    assert command()['rooms'] == 0

    a.click('#btnCloseSummary')
    print('delayed permission released OK', flush=True)
    a.click('#btnCreateRoom')
    a.click('#btnStartRoom')
    a.wait_for_selector('#tableView')
    a.evaluate("""() => {
      const observer=new MutationObserver(()=>{
        if (btnBackHall.textContent==='退出房间') {
          observer.disconnect()
          btnBackHall.click()
        }
      })
      observer.observe(btnBackHall,{childList:true})
    }""")
    command('draw')
    a.wait_for_selector('#hallView')
    a.wait_for_timeout(900)
    assert not a.locator('#roundModal').is_visible()

    print('exit during animation OK', flush=True)
    if a.locator('#btnCloseSummary').is_visible():
        a.click('#btnCloseSummary')
    a.click('#btnPlayAI')
    a.wait_for_selector('#tableView')
    assert a.locator('#hand0 .hand-tile').count() in [13, 14]
    a.click('#btnSettings')
    a.click('#btnRules')
    a.click('#btnCloseRules')
    a.click('#btnChatToggle')
    a.click('#tabChat')
    a.fill('#chatInput', 'test local')
    a.press('#chatInput', 'Enter')
    wait(a, "chatMessages.textContent.includes('test local')")
    a.click('#btnCloseChat')
    a.evaluate("window.__YIHUANG_APP__.getLocalGame().finishDraw(); window.__YIHUANG_APP__.renderFromLocal()")
    a.wait_for_selector('#roundModal')
    assert not a.locator('#roundVoice').is_visible()
    a.click('#btnNextRound')
    a.wait_for_selector('#roundModal', state='hidden')

    print('local play rules chat and next OK', flush=True)

    assert not errors, errors


if __name__ == '__main__':
    with sync_playwright() as driver:
        browser = driver.chromium.launch(channel='msedge', headless=True, args=[
            '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
            '--mute-audio', '--autoplay-policy=no-user-gesture-required'
        ])
        proc = subprocess.Popen(['node', '-e', SERVER], cwd=Path(__file__).resolve().parents[1],
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        try:
            check(browser, proc)
        finally:
            proc.terminate()
            proc.wait()
            browser.close()
