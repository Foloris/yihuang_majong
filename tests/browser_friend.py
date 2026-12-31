"""Regression test for spectator privacy, return to room and rematch."""
from browser_room import SERVER, join, wait, sync_playwright, Path, subprocess
from tempfile import TemporaryDirectory
import json, os

with TemporaryDirectory() as temp, sync_playwright() as driver:
    root = Path(__file__).resolve().parents[1]
    b = driver.chromium.launch(channel='msedge', headless=True)
    # Advance only the spectator clock. Game and network timers remain real.
    server_code = """
let clock=0;
Object.defineProperty(performance,'now',{value:()=>clock});
""" + SERVER.replace("if (cmd === 'draw')", """
  if (cmd.startsWith('clock ')) {
    clock = Number(cmd.split(' ')[1]);
    if (r.watchTimer) {
      const wake = r.watchTimer._onTimeout;
      clearTimeout(r.watchTimer);
      wake();
    }
  }
  if (cmd === 'draw')""")
    proc = subprocess.Popen(['node','-e',server_code], cwd=root, text=True,
        stdin=subprocess.PIPE,stdout=subprocess.PIPE,
        env={**os.environ,'DATA_DIR':temp,'LEADERBOARD_FILE':str(Path(temp)/'scores.json')})
    errors=[]
    try:
        url='http://127.0.0.1:'+proc.stdout.readline().strip()
        def page():
            p=b.new_page(viewport={'width':844,'height':390})
            p.set_default_timeout(5000)
            p.on('pageerror',lambda e:errors.append(str(e)))
            p.goto(url)
            p.click('#tabAuthRegister')
            p.fill('#authRegNickInput',os.urandom(4).hex())
            p.fill('#authRegPasswordInput',os.urandom(12).hex())
            p.locator('#btnAuthRegisterSubmit').dispatch_event('click')
            p.wait_for_selector('#authModal',state='hidden')
            p.wait_for_timeout(1600)
            return p
        a,c,w=page(),page(),page()
        a.click('#btnCreateRoom')
        a.wait_for_selector('#btnStartRoom:enabled')
        code=a.inner_text('#waitRoomCode')
        join(c,code)
        w.evaluate("""()=>{const E=window.EventSource;window.EventSource=class extends E {
          constructor(...args){super(...args);this.addEventListener('room',e=>window.msg=JSON.parse(e.data))}
        }}""")
        w.click('#btnOpenJoin')
        w.fill('#joinCodeInput',code)
        w.click('#btnWatchRoom')
        wait(w,'window.msg?.spectators.length===1')
        assert w.is_hidden('#btnReadyRoom')
        def check_capacity():
            for i in range(4):
                body = dict(roomId=code, clientId=f'guest{i}', watch=True)
                response = w.request.post(url+'/api/room/join',data=body)
                assert response.status == (200 if i<3 else 409)
                if i==0:
                    body['sessionId']=response.json()['sessionId']
                    assert w.request.post(url+'/api/room/start',data=body).status==409
        c.click('#btnReadyRoom')
        a.wait_for_selector('#btnStartRoom:enabled')
        if os.getenv('ROOM_PREVIEW'):
            for width,height in [(1280,720),(568,320),(393,873),(844,390)]:
                a.set_viewport_size(dict(width=width,height=height))
                a.wait_for_timeout(300)
                a.screenshot(path=str(root.parent/f'friend-{width}.png'))
        a.click('#btnStartRoom')
        def clock(t):
            proc.stdin.write(f'clock {t}\n')
            proc.stdin.flush()
            proc.stdout.readline()
        wait(w, 'msg.buffering && !msg.state')
        clock(299999)
        assert w.is_hidden('#watchExit')
        clock(300000)
        w.wait_for_selector('#hand0 .hand-tile',timeout=5000)
        assert w.is_hidden('#btnTableExit')
        assert w.evaluate('msg.state.players.every((p,i)=>i===msg.state.viewerSeat ? !!p.hand : p.hand===null) && !msg.state.turnActions && !msg.state.callOptions')
        w.click('#seatBadge1')
        wait(w, 'msg.state.viewerSeat===1 && !!msg.state.players[1].hand && !msg.state.players[0].hand')
        proc.stdin.write('draw\n')
        proc.stdin.flush()
        proc.stdout.readline()
        a.wait_for_selector('#roundModal')
        assert w.is_hidden('#roundModal')
        clock(600000)
        for p in (a,c,w): p.wait_for_selector('#roundModal')
        assert w.is_hidden('#btnNextRound')
        c.click('#btnNextRound')
        a.wait_for_selector('#roundModal .is-ready .round-avatar')
        if os.getenv('ROOM_PREVIEW'): a.screenshot(path=str(root.parent/'friend-end.png'))
        a.click('#btnReturnRoom')
        a.wait_for_selector('#waitingView')
        clock(900000)
        for p in (a,c,w):
            p.wait_for_selector('#waitingView')
            assert p.inner_text('#waitRoomCode')==code
            if p!=w:
                assert p.inner_text('#btnCloseSummary')=='返回房间'
                p.click('#btnCloseSummary')
        assert a.is_disabled('#btnStartRoom')
        c.click('#btnReadyRoom')
        a.click('#btnStartRoom')
        wait(w,'msg.buffering')
        clock(1200000)
        w.wait_for_selector('#watchExit')
        check_capacity()
        w.click('#watchExit')
        w.wait_for_selector('#hallView')
        assert a.is_visible('#tableView')
        assert not errors,errors
        print('PASS')
    finally:
        print(errors)
        b.close()
        proc.terminate()
        proc.wait()
