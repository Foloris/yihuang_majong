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
    p.wait_for_selector('#replayView')
    p.get_by_text("查看回放",exact=True).first.click()
    p.wait_for_selector('#replayBar')
    p.evaluate("()=>{replayScrub.value=Math.round(replayScrub.max*.68);replayScrub.dispatchEvent(new Event('input'))}")
    p.wait_for_timeout(800)
    def check_table(w,h):
        # 使用旋转后的实际可见边界，覆盖手机自动横屏、平板竖屏及桌面。
        errors=p.evaluate("""()=>{
            const errors=[]
            const table=mahjongTable.getBoundingClientRect()
            const dial=machineConsole.getBoundingClientRect()
            if (Math.abs(table.width-innerWidth)>1 || Math.abs(table.height-innerHeight)>1) errors.push('table')
            if (Math.abs(dial.width-dial.height)>.1) errors.push('square')
            // 牌河、回放手牌和单组副露内部紧排，手牌与副露、不同副露组之间留空。
            const spaced = '.seat-bottom-row, .seat-top-row, .seat-left, .seat-right, .meld-strip'
            const rows = [spaced, '.river-zone', '.river-line', '.meld-group', '.meld-kakan-stack']
            if (mahjongTable.classList.contains('is-replay-mode')) {
                rows.push('.opp-open-top', '.opp-open-left', '.opp-open-right', '.hand-bottom')
            }
            for(const row of mahjongTable.querySelectorAll(rows.join(','))){
                const rects=[...row.children].map(e=>e.getBoundingClientRect()).filter(r=>r.width && r.height)
                for(let i=1;i<rects.length;i++){
                    const a=rects[i-1], b=rects[i]
                    const dx=Math.max(a.left-b.right,b.left-a.right)
                    const dy=Math.max(a.top-b.bottom,b.top-a.bottom)
                    const gap=Math.max(dx,dy)
                    if(row.matches(spaced) ? gap<2 : Math.abs(gap)>.15) errors.push(row.className+' gap '+gap)
                }
            }
            // 横放的被碰牌会交换宽高，同一家的牌面长短边应保持一致。
            const size=tile=>[tile.offsetWidth,tile.offsetHeight].sort((a,b)=>a-b).join('x')
            const replay=mahjongTable.classList.contains('is-replay-mode')
            for(const seat of (replay ? [0,1,2,3] : [1,2,3])){
                const hand=document.querySelector(seat===0 ? '#hand0 .hand-tile' : '#hand'+seat+' .opp-open-tile')
                if(!hand) continue
                for(const tile of document.querySelectorAll('#melds'+seat+' .meld-cell')){
                    if(size(hand)!==size(tile)) errors.push('meld size '+seat)
                }
            }
            if(replay){
                const bar=replayBar.getBoundingClientRect()
                const nav=repDiffNav.getBoundingClientRect()
                const score=repRatings.getBoundingClientRect()
                if(repRatings.scrollWidth>repRatings.clientWidth+1) errors.push('score overflow')
                for(const n of document.querySelectorAll('.hand-tile, .opp-open-tile, .meld-cell, .rv-cell, .seat-badge, .badge-tenpai-box, .rep-pick, #replayBar, #btnRepToolbarToggle')){
                    const r=n.getBoundingClientRect()
                    if(r.left<score.right && r.right>score.left && r.top<score.bottom && r.bottom>score.top) errors.push('score overlap '+(n.id||n.className))
                }
                const blocks=r=>r.left<nav.right && r.right>nav.left && r.bottom>nav.top && r.top<nav.bottom
                for(const node of document.querySelectorAll('.hand-tile, .opp-open-tile, .rv-cell, .meld-cell, .seat-badge, #replayBar, #btnRepMaka, #btnRepTenpaiToggle')){
                    if(blocks(node.getBoundingClientRect())) errors.push('diff overlap '+(node.id||node.className))
                }
                for(const node of document.querySelectorAll('.rep-pick, .rep-played, #melds0 .meld-cell')){
                    const r=node.getBoundingClientRect()
                    if(r.left<bar.right && r.right>bar.left && r.top<bar.bottom && r.bottom>bar.top) errors.push('bar overlap')
                    if(node.matches('.rep-pick') && node.scrollWidth>node.clientWidth+1) errors.push('probability overflow')
                }
            }
            for(const river of document.querySelectorAll('.river-zone')){
                const cells=[...river.querySelectorAll('.river-line:first-child .rv-cell')]
                if(cells.length!==6) continue
                const rects=cells.map(cell=>cell.getBoundingClientRect())
                const width=Math.max(...rects.map(r=>r.right))-Math.min(...rects.map(r=>r.left))
                const height=Math.max(...rects.map(r=>r.bottom))-Math.min(...rects.map(r=>r.top))
                if(Math.abs(Math.max(width,height)-dial.width)>.15) errors.push(river.id)
            }
            return errors
        }""")
        assert not errors,(w,h,errors)

    def snap(w,h,save=True):
        p.set_viewport_size({'width':w,'height':h})
        p.wait_for_timeout(350)
        check_table(w,h)
        print(w,p.evaluate("""()=>[mahjongTable,btnRepPlay,replayBar,hand0,river0].map(e=>{let r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height].map(Math.round)})"""))
        if save and os.getenv('YH_PREVIEW'):
            p.screenshot(path=str(Path(os.environ['YH_PREVIEW'])/('replay-%d.png'%w)))
    p.click('#btnRepNextRound')
    assert p.input_value('#repRoundSelect')=='1'
    p.click('#btnRepPrevRound')
    p.click('#btnRepNext')
    assert p.input_value('#replayScrub')=='1'
    assert not p.is_visible('#repDiffNav')
    assert not p.is_visible('#repRatings')
    p.click('#btnRepMaka')
    p.wait_for_selector('#repDiffNav')
    p.wait_for_selector('#repRatings')
    p.click('#repRatings')
    assert p.locator('#toastTip').inner_text()==p.get_attribute('#repRatings','title')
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
    assert p.locator('#replayActionLabel').count()==0
    if p.is_enabled('#btnRepNextJun'):
        p.click('#btnRepNextJun')
        st=p.evaluate("""()=>{const s=JSON.parse(localStorage.getItem('yihuang_match_replays_v2'))[0].rounds[0].steps[Number(replayScrub.value)];return {seat:s.seat,kind:s.kind}}""")
        assert st['seat']==0 and st['kind'] in ('draw','pon'),st
        if p.is_enabled('#btnRepPrevJun'):
            p.click('#btnRepPrevJun')
    # 切换视角为对家（seat 2）后，双右键跳到 seat 2 的出牌时刻
    p.click('#seatBadge2')
    if p.is_enabled('#btnRepNextJun'):
        p.click('#btnRepNextJun')
        st2=p.evaluate("""()=>{const s=JSON.parse(localStorage.getItem('yihuang_match_replays_v2'))[0].rounds[0].steps[Number(replayScrub.value)];return {seat:s.seat,kind:s.kind}}""")
        assert st2['seat']==2 and st2['kind'] in ('draw','pon'),st2
    p.click('#seatBadge2')
    # 逐帧读取实际牌面的金色首选和“我打”，再检查两个按钮是否按顺序遍历同一批决策。
    for seat in (0,2):
        if seat: p.click('#seatBadge2')
        result=p.evaluate("""seat=>{
          const rounds=JSON.parse(localStorage.getItem('yihuang_match_replays_v2'))[0].rounds;
          const select=r=>{repRoundSelect.value=r;repRoundSelect.dispatchEvent(new Event('change'))};
          const expected=[];
          const rate=(n,d)=>n ? ((n-d)*100/n).toFixed(1)+'%' : '—';
          let total=0;
          for(const [r,round] of rounds.entries()){
            select(r);
            let count=0;
            const before=expected.length,initial=repRoundRate.textContent;
            for(const [i,s] of round.steps.entries()){
              const next=round.steps[i+1];
              if(s.seat!==seat || !['draw','pon'].includes(s.kind) || next?.kind!=='discard' || next.seat!==seat) continue;
              replayScrub.value=i;
              replayScrub.dispatchEvent(new Event('input'));
              count++;
              const actual=hand0.querySelector('.rep-played').parentElement;
              const best=hand0.querySelector('.rep-pick.is-best');
              if(!best || best.parentElement.dataset.tileId!==actual.dataset.tileId) expected.push([r,i]);
            }
            total+=count;
            if(initial!==rate(count,expected.length-before) || initial!==repRoundRate.textContent) throw Error('本局一致率计算错误');
          }
          select(0);
          if(repMatchRate.textContent!==rate(total,expected.length)) throw Error('全场一致率计算错误');
          if(!btnRepPrevDiff.disabled) throw Error('已在回放起点');
          const position=()=>[+repRoundSelect.value,+replayScrub.value];
          const forward=[],back=[];
          btnRepPlay.click();
          while(!btnRepNextDiff.disabled && forward.length<=expected.length){
            btnRepNextDiff.click();
            if(btnRepPlay.getAttribute('aria-pressed')!=='false') throw Error('差异跳转后仍在播放');
            forward.push(position());
          }
          if(btnRepPlay.getAttribute('aria-pressed')==='true') btnRepPlay.click();
          while(!btnRepPrevDiff.disabled && back.length<=expected.length){
            btnRepPrevDiff.click();
            back.push(position());
          }
          select(0);
          return {expected,forward,back};
        }""",seat)
        assert result['forward']==result['expected'],result
        assert result['back']==result['expected'][-2::-1],result
        print('AI differences OK',seat,len(result['expected']))
        if seat: p.click('#seatBadge2')
    # 检查听牌铳牌提示覆盖手牌、牌河与副露，且关闭后全部清除
    tenpai_step=p.evaluate("""()=>{
      const rounds=JSON.parse(localStorage.getItem('yihuang_match_replays_v2'))[0].rounds;
      for(const r of rounds){
        for(const s of r.steps){
          if(s.phase==='ROUND_END') continue;
          const waits=new Set();
          for(const sp of s.players){
            if(sp.h.length%3!==1) continue;
            const melds=sp.m.map(m=>({kind:m.k,open:!!m.o,kanType:m.kt,tiles:m.t.map(u=>({uid:u,id:Math.floor(u/4)})),calledTile:null,fromSeat:m.f}));
            for(const w of YihuangMahjong.getWaitingTiles(sp.h.map(u=>Math.floor(u/4)),melds)) waits.add(w);
          }
          if(!waits.size) continue;
          let inRiver=false,inMeld=false;
          for(const sp of s.players){
            if(sp.d.some(([u,c])=>!c && waits.has(Math.floor(u/4)))) inRiver=true;
            if(sp.m.some(m=>m.o && m.t.some(u=>waits.has(Math.floor(u/4))))) inMeld=true;
          }
          if(inRiver || inMeld) return {roundId:r.id,seq:s.seq,hasRiver:inRiver,hasMeld:inMeld,waits:[...waits]};
        }
      }
      return null;
    }""")
    assert tenpai_step is None or tenpai_step['seq']>=0
    if tenpai_step:
        p.evaluate("""(info)=>{const rounds=JSON.parse(localStorage.getItem('yihuang_match_replays_v2'))[0].rounds;
            const ri=rounds.findIndex(r=>r.id===info.roundId);
            if(ri>=0 && Number(repRoundSelect.value)!==ri){repRoundSelect.value=String(ri);repRoundSelect.dispatchEvent(new Event('change'))}
            replayScrub.value=info.seq;replayScrub.dispatchEvent(new Event('input'))}""",tenpai_step)
        ron_info=p.evaluate("""()=>{return {
            any:document.querySelectorAll('.is-ron-danger').length,
            river:document.querySelectorAll('.rv-tile.is-ron-danger').length,
            meld:document.querySelectorAll('.meld-tile.is-ron-danger').length,
            hand:document.querySelectorAll('.hand-tile.is-ron-danger,.opp-open-tile.is-ron-danger').length
        }}""")
        assert ron_info['any']>0,(tenpai_step,ron_info)
        if tenpai_step['hasRiver']: assert ron_info['river']>0,(tenpai_step,ron_info)
        if tenpai_step['hasMeld']: assert ron_info['meld']>0,(tenpai_step,ron_info)
        p.click('#btnRepWrenchTab')
        p.click('#btnRepOptRonHint')
        assert p.locator('.is-ron-danger').count()==0
        p.click('#btnRepOptRonHint')
        p.click('#btnRepWrenchTab')
    # 找到当前视角真实出牌前的决策帧，逐张核对标记，不能把同种牌的另一张当成实际弃牌。
    decision=p.evaluate("""()=>{
      const rounds=JSON.parse(localStorage.getItem('yihuang_match_replays_v2'))[0].rounds;
      for(const [i,r] of rounds.entries()){
        const step=r.steps.findLast(s=>s.seat===0 && ['draw','pon'].includes(s.kind)
          && r.steps[s.seq+1]?.kind==='discard' && r.steps[s.seq+1].seat===0);
        if(step) return [i,step.seq,r.steps[step.seq+1].lastDiscard.uid];
      }
    }""")
    assert decision
    ri,seq,uid=decision
    p.select_option('#repRoundSelect',str(ri))
    p.evaluate("i=>{replayScrub.value=i;replayScrub.dispatchEvent(new Event('input'))}",seq)
    p.wait_for_selector('#replayAdvice')
    assert p.locator('#hand0 .rep-played').count()==1
    assert p.locator(f'#hand0 [data-tile-uid="{uid}"] .rep-played').inner_text()=='我打'
    if '打' in p.locator('#replayAdvice').inner_text():
        assert p.locator('#hand0 .rep-pick.is-best').count()==1
    assert p.evaluate("""()=>{
        const tags=[...hand0.querySelectorAll('.rep-pick')];
        const ids=tags.map(t=>t.parentElement.dataset.tileId);
        return new Set(ids).size===ids.length && tags.every(t=>parseInt(t.textContent)>=5)
    }""")
    p.click('#btnRepMaka')
    assert p.locator('.rep-pick, .rep-played').count()==0
    assert not p.is_visible('#repDiffNav')
    assert not p.is_visible('#repRatings')
    p.click('#btnRepMaka')
    p.click('#seatBadge1')
    assert p.locator('.rep-pick, .rep-played').count()==0
    p.click('#seatBadge3')
    assert p.locator('#hand0 .rep-played').count()==1
    p.wait_for_timeout(2200)
    for w,h in [(1280,720),(844,390),(390,844),(667,375),(1920,1080),(360,640),(2560,1400),(320,568),(1024,768),(768,1024),(1366,768)]:
        snap(w,h,w in (360,390,1280,844))
        bad=p.evaluate("""()=>[...document.querySelectorAll('#replayBar button,#btnRepRoundSelect,#replayScrub,.rep-diamond-btn,#btnSettings,#btnRepExit,#btnRepWrenchTab,#btnRepMaka,#repRatings,#repDiffNav button')].filter(e=>{
            const r=e.getBoundingClientRect()
            return r.x<0||r.right>innerWidth||!e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
        }).map(e=>e.id)""")
        assert not bad,(w,bad)
        p.click('#btnRepToolbarToggle')
        p.click('#btnRepToolbarToggle')
    p.click('#btnSettings')
    assert p.is_visible('#btnFullscreen')
    p.keyboard.press('Escape')
    assert not p.is_visible('#btnFullscreen')
    p.click('#btnRepWall')
    p.wait_for_selector('#wallOverlay')
    p.click('#btnCloseWallOverlay')
    p.wait_for_selector('#wallOverlay',state='hidden')
    p.click('#btnRepExit')
    p.wait_for_selector('#replayView')
    p.click('#btnReplayBackHall')
    p.wait_for_selector('#replayBar',state='hidden')
    print('replay controls OK')
    p.evaluate("""()=>{const app=window.__YIHUANG_APP__;app.startLocalGame();const g=app.getLocalGame();
    g.phase='CALL_WAIT';g.pendingCall={kind:'discard',tile:{id:0,uid:0},fromSeat:3,responses:{},waiters:[{seat:0,canRon:true,canPon:true,canDaiminkan:true}]};app.renderFromLocal()}""")
    p.wait_for_selector('#actionBar .btn-skip')
    font_info=p.evaluate("""async ()=>{await document.fonts.ready;
        const callBtn=document.querySelector('#actionBar .btn-call');
        const splash=document.querySelector('#callSplashText');
        return {
            loaded:[...document.fonts].filter(f=>f.family.includes('STXingkaiCall')&&f.status==='loaded').length,
            btnFont:getComputedStyle(callBtn).fontFamily,
            splashFont:getComputedStyle(splash).fontFamily
        };}""")
    assert font_info['loaded']>0 and 'STXingkaiCall' in font_info['btnFont'] and 'STXingkaiCall' in font_info['splashFont'],font_info
    print('STXingkaiCall OK',font_info['btnFont'])
    for w,h in [(1280,720),(390,844),(844,390),(360,640)]:
        p.set_viewport_size({'width':w,'height':h})
        p.wait_for_timeout(100)
        check_table(w,h)
        assert p.evaluate("""()=>[...actionBar.children].length===4 && [...actionBar.children].every(e=>{
        const r=e.getBoundingClientRect(), hand=hand0.getBoundingClientRect()
        const rotated=matchMedia('(orientation: portrait) and (max-width: 760px)').matches
        const above=rotated ? r.left>hand.right : r.bottom<hand.top
        return e.offsetHeight>=44 && above && e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})"""),w
    print('action controls OK')
    b.close()
finally: proc.terminate()
