from playwright.sync_api import sync_playwright
from pathlib import Path
import os, tempfile
temp=tempfile.TemporaryDirectory()
import subprocess
os.chdir(Path(__file__).resolve().parents[1])
proc=subprocess.Popen(['node','-e',"const {server}=require('./server');server.listen(0,'127.0.0.1',()=>console.log(server.address().port))"],env={**os.environ,"DATA_DIR":temp.name},stdout=subprocess.PIPE,text=True)
try:
 with sync_playwright() as pw:
    b=pw.chromium.launch(channel='msedge',headless=True)
    p=b.new_page(viewport={'width':1280,'height':720})
    p.set_default_timeout(4500)
    p.on('pageerror',lambda e: print('ERROR',e))
    p.goto('http://127.0.0.1:'+proc.stdout.readline().strip())
    p.click('#tabAuthRegister')
    p.fill('#authRegNickInput',os.urandom(4).hex())
    p.fill('#authRegPasswordInput',os.urandom(12).hex())
    p.locator('#btnAuthRegisterSubmit').dispatch_event('click')
    p.wait_for_selector('#authModal',state='hidden')
    p.wait_for_timeout(1600)
    p.evaluate("""()=>{const g=new YihuangMahjong.Game({humanSeats:[]});
    for(let i=0;i<3;i++){while(g.phase!=='ROUND_END')g.stepAI();if(i<2)g.nextRound()}
    localStorage.setItem('yihuang_match_replays_v2',JSON.stringify([{id:g.matchId,names:g.names,timestamp:Date.now(),rounds:g.completedReplays}]))}""")
    p.click('#btnHallReplays')
    p.wait_for_selector('#replayView')
    p.get_by_text("查看回放",exact=True).first.click()
    p.wait_for_selector('#replayBar')
    p.click('#btnRepWall')
    p.wait_for_selector('#wallOverlay')
    for width,height in [(568,320),(844,390),(1440,900)]:
        p.set_viewport_size(dict(width=width,height=height))
        p.wait_for_timeout(350)
        metrics=p.evaluate("""()=> {
          const box=wallOverlayScroll.getBoundingClientRect(), bar=replayBar.getBoundingClientRect()
          const tiles=[...wallOverlay.querySelectorAll('.wall-ms-tile')]
          return [tiles.length,tiles.filter(t=>{const r=t.getBoundingClientRect()
            return r.right>box.right+1 || r.bottom>box.bottom+1 || r.left<box.left-1}).length,
            bar.height,btnRepPrevJun.offsetWidth,btnRepNextJun.offsetWidth,wallOverlay.getBoundingClientRect().bottom-bar.top]
        }""")
        print(width,metrics)
        assert metrics[0:2]==[136,0] and metrics[-1]<=0,metrics
        if height<540: assert 36<=metrics[2]<=38 and min(metrics[3:5])>=32,metrics
    p.click('#btnCloseWallOverlay')
    p.wait_for_selector('#wallOverlay',state='hidden')
finally:
    proc.terminate()
    proc.wait()
    temp.cleanup()
