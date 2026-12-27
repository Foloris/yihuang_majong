from playwright.sync_api import sync_playwright
from pathlib import Path
import os
import subprocess
os.chdir(Path(__file__).resolve().parents[1])
proc=subprocess.Popen(['node','-e',"const {server}=require('./server');server.listen(0,'127.0.0.1',()=>console.log(server.address().port))"],stdout=subprocess.PIPE,text=True)
try:
 with sync_playwright() as pw:
    b=pw.chromium.launch(channel='msedge',headless=True)
    p=b.new_page(viewport={'width':1280,'height':720})
    p.set_default_timeout(4500)
    p.on('pageerror',lambda e: print('ERROR',e))
    p.goto('http://127.0.0.1:'+proc.stdout.readline().strip())
    p.evaluate("""()=>{const g=new YihuangMahjong.Game({humanSeats:[]});
    for(let i=0;i<3;i++){while(g.phase!=='ROUND_END')g.stepAI();if(i<2)g.nextRound()}
    localStorage.setItem('yihuang_match_replays_v2',JSON.stringify([{id:g.matchId,names:g.names,timestamp:Date.now(),rounds:g.completedReplays}]))}""")
    p.click('#btnHallReplays')
    p.get_by_text("全场回放",exact=True).first.click()
    p.wait_for_selector('#replayBar')
    p.evaluate("()=>{replayScrub.value=Math.round(replayScrub.max*.68);replayScrub.dispatchEvent(new Event('input'))}")
    p.wait_for_timeout(800)
    def snap(w,h,save=True):
        p.set_viewport_size({'width':w,'height':h})
        p.wait_for_timeout(350)
        print(w,p.evaluate("""()=>[mahjongTable,btnRepPlay,replayBar,hand0,river0].map(e=>{let r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height].map(Math.round)})"""))
        if save and os.getenv('YH_PREVIEW'):
            p.screenshot(path=str(Path(os.environ['YH_PREVIEW'])/('replay-%d.png'%w)))
    p.click('#btnRepNextRound')
    assert p.input_value('#repRoundSelect')=='1'
    p.click('#btnRepPrevRound')
    p.click('#btnRepNext')
    assert p.input_value('#replayScrub')=='1'
    p.click('#btnRepMaka')
    p.wait_for_function("document.querySelector('#replayAdvice').innerText.startsWith('AI · ') && !document.querySelector('#replayAdvice').innerText.includes('等待')")
    p.click('#btnRepPrev')
    p.click('#btnRepPlay')
    p.wait_for_function("Number(replayScrub.value)>0")
    p.click('#btnRepPlay')
    p.click('#btnRepSpeed')
    p.click('#btnRepWrenchTab')
    p.click('#btnRepOptOpenHands')
    p.click('#btnRepOptOpenHands')
    p.click('#btnRepOptAnim')
    p.click('#btnRepWrenchTab')
    p.click('#btnRepTenpaiToggle')
    p.click('#btnRepTenpaiToggle')
    p.click('#btnRepToolbarToggle')
    assert not p.is_visible('#replayBar')
    p.click('#btnRepToolbarToggle')
    if p.is_enabled('#btnRepNextJun'):
        p.click('#btnRepNextJun')
        p.click('#btnRepPrevJun')
    p.evaluate("""()=>{const steps=JSON.parse(localStorage.getItem('yihuang_match_replays_v2'))[0].rounds[0].steps;
      const draws=steps.filter(s=>s.kind==='draw');
      replayScrub.value=draws[Math.floor(draws.length*.8)].seq;
      replayScrub.dispatchEvent(new Event('input'))}""")
    p.wait_for_selector('#replayAdvice')
    p.wait_for_timeout(2200)
    for w,h in [(1280,720),(844,390),(390,844),(667,375),(1920,1080),(360,640),(2560,1400),(320,568),(1024,768)]:
        snap(w,h,w in (360,390,1280,844))
        bad=p.evaluate("""()=>[...document.querySelectorAll('#replayBar button,#repRoundSelect,#replayScrub,.rep-diamond-btn,#btnRepExit,#btnRepWrenchTab,#btnRepMaka')].filter(e=>{
            const r=e.getBoundingClientRect()
            return r.x<0||r.right>innerWidth||!e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
        }).map(e=>e.id)""")
        assert not bad,(w,bad)
        p.click('#btnRepToolbarToggle')
        p.click('#btnRepToolbarToggle')
    p.click('#btnRepWall')
    p.wait_for_selector('#wallVerifyModal')
    p.click('#btnCloseWallVerify')
    p.click('#btnRepExit')
    p.wait_for_selector('#replayBar',state='hidden')
    print('replay controls OK')
    p.evaluate("""()=>{const app=window.__YIHUANG_APP__;app.startLocalGame();const g=app.getLocalGame();
    g.phase='CALL_WAIT';g.pendingCall={kind:'discard',tile:{id:0,uid:0},fromSeat:3,responses:{},waiters:[{seat:0,canRon:true,canPon:true,canDaiminkan:true}]};app.renderFromLocal()}""")
    p.wait_for_selector('#actionBar .btn-skip')
    for w,h in [(1280,720),(390,844),(844,390),(360,640)]:
        p.set_viewport_size({'width':w,'height':h})
        p.wait_for_timeout(100)
        assert p.evaluate("""()=>[...actionBar.children].length===4 && [...actionBar.children].every(e=>{
        const r=e.getBoundingClientRect();return r.height>=44 && e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)) && r.bottom<hand0.getBoundingClientRect().top})"""),w
    print('action controls OK')
    b.close()
finally: proc.terminate()
