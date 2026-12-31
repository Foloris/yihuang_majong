"""用临时房间核对牌面投影。运行 python tests/browser_perspective.py，可加 --screenshots。"""
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright

from browser_v11 import LIVE_INJECT, SERVER, SYNTH_REPLAY

SIZES = [(844, 390), (1366, 768), (568, 320), (1024, 768), (768, 1024),
         (393, 873), (1920, 1080), (740, 360), (915, 412)]

# 在同一份回放里覆盖完整手牌与三排牌河，切换显示时保持巡目不变。
OPENING = """() => {
  const key = 'yihuang_match_replays_v2';
  const records = JSON.parse(localStorage[key]);
  records[0].rounds[0].steps[0].players.forEach((player, i) => {
    player.h = Array.from({length: i === 0 ? 14 : 13}, (_, n) => (n * 2 + i * 3) % 34 * 4 + i);
    player.m = [];
    player.d = [];
  });
  localStorage[key] = JSON.stringify(records);
}"""

MEASURE = """() => {
  const box = e => e.getBoundingClientRect();
  const visible = e => e.getClientRects().length && getComputedStyle(e).visibility === 'visible' && box(e).width > 0;
  const list = sel => [...document.querySelectorAll('#mahjongTable :is(' + sel + ')')].filter(visible);
  const d = window.__table3d;
  if (d && document.querySelector('#mahjongTable.is-3d-mode')) {
    const cv = box(d.canvas);
    const rotated = matchMedia('(orientation: portrait) and (max-width:760px)').matches;
    const local = node => {
      const r = box(node);
      return rotated ? {left:r.top-cv.top,top:cv.right-r.right,right:r.bottom-cv.top,bottom:cv.right-r.left}
        : {left:r.left-cv.left,top:r.top-cv.top,right:r.right-cv.left,bottom:r.bottom-cv.top};
    };
    const w = d.canvas.clientWidth, h = d.canvas.clientHeight;
    const tiles = d.projectedTileBounds();
    const hand = list('#hand0 .hand-tile').map(local);
    const hits = new Set();
    const overlaps = (a,b) => Math.min(a.right,b.right)-Math.max(a.left,b.left)>1 &&
      Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1;
    const controls = list('.assist-handle,.seat-badge,.badge-tenpai-box,.rep-wrench-tab,.rep-toolbar-toggle,.replay-bar,.action-bar,.rep-right-stack button,.wait-bar');
    for (const a of [...tiles,...hand]) {
      const name = hand.includes(a) ? 'hand' : a.ownMeld ? 'meld' : 'table';
      if (a.left < -1 || a.top < -1 || a.right > w+1 || a.bottom > h+1) hits.add(name+' outside');
      if (!hand.includes(a) && hand.some(b=>overlaps(a,b))) hits.add(name+' overlaps hand');
      for (const node of controls) {
        if (overlaps(a,local(node))) hits.add(name+' overlaps '+(node.id || node.className)+' at '+Math.round(a.left)+','+Math.round(a.top));
      }
    }
    const waits = list('.badge-tenpai-box');
    for (const wait of waits) {
      const a = local(wait);
      if (a.left<0 || a.top<0 || a.right>w || a.bottom>h) hits.add(wait.id+' outside');
      for (const node of controls) {
        if (node !== wait && overlaps(a,local(node))) hits.add(wait.id+' overlaps '+node.id);
      }
    }
    const seats = d.liveState.seats.slice(1);
    const positions = [1,2,3].flatMap(i=>{
      const p = d._lastHandSlotPoses[i][0];
      return [p.x,p.z];
    });
    return {hits:[...hits],positions, faces:seats.reduce((a,s)=>a+(s.open?s.hand.length:0),0),
      backs:seats.reduce((a,s)=>a+(s.open?0:s.handCount),0),count:tiles.length+hand.length, webgl:true};
  }
  const backs = list('.opp-wall-svg > use, .opp-drawn-tile > use');
  const faces = list('.opp-open-tile');
  const cards = [...faces, ...backs, ...list('.hand-tile, .meld-cell, .rv-cell')];
  const ui = list('.badge-avatar, .badge-tenpai-box, .rep-wrench-tab, .rep-toolbar-toggle, .replay-bar, .action-bar, .rep-right-stack button');
  const hits = new Set();
  for (const card of cards) {
    const a = box(card);
    const id = card.closest('[id]').id;
    if (a.top < 0 || a.left < 0 || a.bottom > innerHeight || a.right > innerWidth) hits.add(id + ' outside');
    for (const node of ui) {
      const b = box(node);
      const dx = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const dy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (dx > 1 && dy > 1) hits.add(id + ' overlaps ' + node.className);
    }
  }
  const positions = [1, 2, 3].flatMap(i => {
    const r = box(document.querySelector('#hand' + i));
    return [r.left, r.top, r.width, r.height];
  });
  return {hits: [...hits], positions, faces: faces.length, backs: backs.length, count: cards.length};
}"""


def check(page, mode, reference=None):
    positions = {}
    for width, height in SIZES:
        page.set_viewport_size(dict(width=width, height=height))
        page.wait_for_timeout(380)
        data = page.evaluate(MEASURE)
        tag = (mode, width, height)
        assert not data['hits'] and data['count'] >= 50, (tag, data)
        if mode in ('open', 'closed'):
            assert data['faces' if mode == 'open' else 'backs'] == 39, (tag, data)
        positions[width] = data['positions']
        # WebGL 暗手和摊牌的间距不同，多副露时预留摸牌位会让起点略有偏移。
        if reference and (not data.get('webgl') or mode == 'closed'):
            shift = max(abs(x - y) for x, y in zip(positions[width], reference[width]))
            assert shift <= 1, (tag, shift)
        if '--screenshots' in sys.argv and width in (844, 1366, 568, 768, 1024, 393):
            folder = Path('docs/screenshots/perspective')
            folder.mkdir(exist_ok=True, parents=True)
            page.screenshot(path=folder / f'new-{mode}{width}.png')
    print(f'{mode}: {len(SIZES)} passed', flush=True)
    return positions


def run(page, url):
    errors = []
    page.on('pageerror', lambda error: errors.append(error))
    page.goto(url)
    page.click('#tabAuthRegister')
    page.fill('#authRegNickInput', '山月')
    page.fill('#authRegPasswordInput', os.urandom(12).hex())
    page.locator('#btnAuthRegisterSubmit').dispatch_event('click')
    page.wait_for_selector('#authModal', state='hidden')
    page.wait_for_timeout(2200)
    page.evaluate(SYNTH_REPLAY)
    page.evaluate(OPENING)
    page.click('#btnHallReplays')
    page.get_by_text('查看回放', exact=True).first.click()
    page.wait_for_selector('#replayBar')
    if '--fallback' not in sys.argv:
        page.wait_for_selector('#mahjongTable.is-3d-mode', state='attached')
    opening = check(page, 'open')
    toggle = page.locator('#btnRepOptOpenHands')
    toggle.dispatch_event('click')
    check(page, 'closed', opening)
    toggle.dispatch_event('click')
    page.evaluate("()=>{btnRepNext.click(); btnRepNext.click()}")
    page.wait_for_timeout(700)
    late = check(page, 'late')
    toggle.dispatch_event('click')
    check(page, 'late-closed', late)
    page.reload()
    page.wait_for_function('window.__YIHUANG_APP__ && document.querySelector("#authModal.hidden")')
    page.evaluate(LIVE_INJECT, 'early')
    page.wait_for_timeout(2900)
    check(page, 'live')
    page.evaluate(LIVE_INJECT, 'late')
    page.wait_for_timeout(1500)
    check(page, 'meld')
    assert not errors, errors


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True,
                                     args=['--disable-webgl' if '--fallback' in sys.argv else '--enable-unsafe-swiftshader'])
        proc = subprocess.Popen(['node', '-e', SERVER], stdout=subprocess.PIPE, text=True,
                                env={**os.environ, 'DATA_DIR': tmp, 'LEADERBOARD_FILE': tmp + '/lb.json'})
        try:
            port = proc.stdout.readline().strip()
            tab = browser.new_page(viewport=dict(width=844, height=390), has_touch=True)
            tab.set_default_timeout(7000)
            run(tab, 'http://127.0.0.1:' + port)
        finally:
            browser.close()
            proc.terminate()
            proc.wait()
