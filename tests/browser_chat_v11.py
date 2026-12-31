"""V1.1 横屏聊天 / 输入法 / 全屏（原生 Fullscreen + Screen Orientation 与 CSS 回退）自动化。

运行 python tests/browser_chat_v11.py。
使用 Playwright Chromium(Edge) mock Browser Fullscreen / Screen Orientation / visualViewport，
真实触发用户手势、DOM 布局与 IME composition 事件。
真机系统键盘与 PWA 安装后的原生横屏仍见 docs 中真机清单。
"""
import json
import subprocess
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

SERVER = "const {server}=require('./server');server.listen(0,'127.0.0.1',()=>console.log(server.address().port));"

NATIVE_MOCK = r"""
(() => {
  window.__fs = {
    requestCalls: [], exitCalls: 0, lockCalls: [], unlockCalls: 0,
    gestureAtRequest: null, fsEl: null, orientationType: 'portrait-primary'
  };
  window.__mockFsOpts = { rejectFs: false, rejectLock: false };
  // 初始化脚本执行时 documentElement 尚未创建，因此挂在 Element.prototype。
  Element.prototype.requestFullscreen = function (opts) {
    window.__fs.requestCalls.push({ id: (this.id || this.tagName || '').toLowerCase(), opts: opts || null });
    window.__fs.gestureAtRequest = !!(navigator.userActivation && navigator.userActivation.isActive);
    if (window.__mockFsOpts.rejectFs) {
      return Promise.reject(new DOMException('fullscreen blocked (test)', 'NotSupportedError'));
    }
    window.__fs.fsEl = this;
    setTimeout(() => document.dispatchEvent(new Event('fullscreenchange')), 0);
    return Promise.resolve();
  };
  Element.prototype.webkitRequestFullscreen = Element.prototype.requestFullscreen;
  Object.defineProperty(document, 'fullscreenElement', {
    configurable: true, get: () => window.__fs.fsEl
  });
  Object.defineProperty(document, 'webkitFullscreenElement', {
    configurable: true, get: () => window.__fs.fsEl
  });
  document.exitFullscreen = function () {
    window.__fs.exitCalls++;
    window.__fs.fsEl = null;
    setTimeout(() => document.dispatchEvent(new Event('fullscreenchange')), 0);
    return Promise.resolve();
  };
  const orientationListeners = [];
  const orientation = {
    get type() { return window.__fs.orientationType; },
    lock: async (mode) => {
      window.__fs.lockCalls.push({ mode, fullscreen: !!window.__fs.fsEl });
      if (window.__mockFsOpts.rejectLock) {
        throw new DOMException('orientation blocked (test)', 'NotAllowedError');
      }
      return undefined;
    },
    unlock: () => { window.__fs.unlockCalls++; },
    addEventListener: (type, fn) => { if (type === 'change' && fn) orientationListeners.push(fn); },
    removeEventListener: (type, fn) => {
      const i = orientationListeners.indexOf(fn);
      if (i >= 0) orientationListeners.splice(i, 1);
    }
  };
  Object.defineProperty(screen, 'orientation', { configurable: true, value: orientation });
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, get: () => 5 });
  window.__setOrientationType = (type) => {
    window.__fs.orientationType = type;
    for (const fn of orientationListeners.slice()) {
      try { fn({ type: 'change' }); } catch (_) {}
    }
  };
})();
"""

LAYOUT_JS = r"""
() => {
  const app = window.__YIHUANG_APP__;
  const rotated = app.isAutoLandscapeRotated();
  const shellEl = document.getElementById('appShell');
  const shell = shellEl.getBoundingClientRect();
  const toStage = (r) => {
    if (!rotated) {
      return {
        left: r.left - shell.left, top: r.top - shell.top,
        width: r.width, height: r.height,
        right: r.right - shell.left, bottom: r.bottom - shell.top,
        stageW: shell.width, stageH: shell.height
      };
    }
    const left = r.top - shell.top;
    const top = shell.right - r.right;
    const width = r.height;
    const height = r.width;
    return {
      left, top, width, height, right: left + width, bottom: top + height,
      stageW: shell.height, stageH: shell.width
    };
  };
  const rectOf = (id) => toStage(document.getElementById(id).getBoundingClientRect());
  const vv = window.visualViewport;
  const vvL = vv.offsetLeft || 0;
  const vvT = vv.offsetTop || 0;
  const visible = rotated ? {
    left: vvT - shell.top,
    top: shell.right - (vvL + vv.width),
    width: vv.height,
    height: vv.width,
    stageW: shell.height,
    stageH: shell.width
  } : {
    left: vvL - shell.left,
    top: vvT - shell.top,
    width: vv.width,
    height: vv.height,
    stageW: shell.width,
    stageH: shell.height
  };
  visible.right = visible.left + visible.width;
  visible.bottom = visible.top + visible.height;
  const inputEl = document.getElementById('chatInput');
  const g = app.getLocalGame();
  if (!window.__testGameRef && g) window.__testGameRef = g;
  return {
    rotated,
    visible,
    shell: toStage(shell),
    table: rectOf('mahjongTable'),
    panel: rectOf('chatPanel'),
    input: rectOf('chatInput'),
    send: rectOf('btnSendChat'),
    appTransform: getComputedStyle(shellEl).transform,
    appClass: shellEl.className,
    appInline: shellEl.getAttribute('style') || '',
    panelClass: document.getElementById('chatPanel').className,
    panelInline: document.getElementById('chatPanel').getAttribute('style') || '',
    inputFont: parseFloat(getComputedStyle(inputEl).fontSize),
    inputFocused: document.activeElement === inputEl,
    sameGame: g === window.__testGameRef,
    handCount: document.querySelectorAll('#hand0 .hand-tile').length,
    chatVisible: !document.getElementById('chatPanel').classList.contains('hidden')
  };
}
"""

FAKE_VV_JS = r"""
() => {
  if (window.__vvMockInstalled) return;
  window.__vvMockInstalled = true;
  const orig = window.visualViewport;
  window.__origVV = orig;
  window.__vvState = {
    width: window.innerWidth, height: window.innerHeight,
    offsetTop: 0, offsetLeft: 0, scale: 1
  };
  const fake = {
    addEventListener() {}, removeEventListener() {},
    get width() { return window.__vvState.width; },
    get height() { return window.__vvState.height; },
    get offsetTop() { return window.__vvState.offsetTop; },
    get offsetLeft() { return window.__vvState.offsetLeft; },
    get scale() { return window.__vvState.scale; }
  };
  Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => fake });
  window.__setVV = (next) => {
    Object.assign(window.__vvState, next);
    window.__origVV.dispatchEvent(new Event('resize'));
  };
}
"""


def assert_rect(label, r):
    for key in ('left', 'top', 'right', 'bottom', 'width', 'height'):
        assert key in r, (label, r)
    assert r['width'] > 0 and r['height'] > 0, (label, r)


def assert_inside(inner, outer, label, margin=0.5):
    assert inner['left'] >= outer['left'] - margin, f'{label} left {inner} not in {outer}'
    assert inner['top'] >= outer['top'] - margin, f'{label} top {inner} not in {outer}'
    assert inner['right'] <= outer['right'] + margin, f'{label} right {inner} not in {outer}'
    assert inner['bottom'] <= outer['bottom'] + margin, f'{label} bottom {inner} not in {outer}'


def assert_panel_visible(layout, label):
    vis = layout['visible']
    pan = layout['panel']
    inp = layout['input']
    send = layout['send']
    assert_rect(label + ' panel', pan)
    assert_rect(label + ' input', inp)
    assert_rect(label + ' send', send)
    assert_inside(pan, vis, label + ' panel')
    assert_inside(inp, pan, label + ' input in panel', 1.5)
    assert_inside(send, pan, label + ' send in panel', 1.5)
    assert_inside(inp, vis, label + ' input in visible')
    assert_inside(send, vis, label + ' send in visible')
    assert layout['inputFont'] >= 16, f'{label} chat input font too small: {layout["inputFont"]}'
    assert layout['inputFocused'] and layout['sameGame'] and layout['chatVisible'], layout
    # 面板距离键盘/可视区边缘至少约 4px，而不是被遮挡
    assert pan['bottom'] <= vis['bottom'] - 2 or pan['right'] <= vis['right'] - 2, (label, pan, vis)


def assert_table_same(before, after, label, tol=1.5):
    for key in ('left', 'top', 'width', 'height'):
        assert abs(before[key] - after[key]) <= tol, (
            f'{label} table changed {key}: {before[key]} -> {after[key]}')


def install_fake_vv(page):
    page.evaluate(FAKE_VV_JS)


def set_vv(page, width, height, offset_top=0, offset_left=0):
    page.evaluate("(s) => window.__setVV(s)", {
        'width': width, 'height': height, 'offsetTop': offset_top, 'offsetLeft': offset_left
    })
    page.wait_for_timeout(80)


def layout(page):
    return page.evaluate(LAYOUT_JS)


def open_chat(page):
    page.click('#btnChatToggle')
    page.wait_for_selector('#chatPanel', state='visible')
    page.click('#tabChat')
    page.wait_for_selector('#paneChat', state='visible')
    page.click('#chatInput')
    page.wait_for_function("document.activeElement === document.getElementById('chatInput')")
    page.wait_for_timeout(40)


def make_page(browser, base, viewport, init=None):
    ctx = browser.new_context(viewport=viewport)
    if init:
        ctx.add_init_script(init)
    p = ctx.new_page()
    errors = []
    p.on('pageerror', lambda e: errors.append(str(e)))
    p.set_default_timeout(10000)
    p.goto(base)
    p.wait_for_function('window.__YIHUANG_APP__')
    return ctx, p, errors


def test_manifest_and_desktop(browser, base):
    ctx, p, errors = make_page(browser, base, {'width': 1366, 'height': 768})
    manifest = p.evaluate("fetch('./manifest.json').then(r => r.json())")
    assert manifest['display'] == 'fullscreen', manifest
    assert manifest['orientation'] == 'landscape', manifest
    assert p.locator('html').get_attribute('class') in (None, '')
    p.click('#btnPlayAI')
    p.wait_for_selector('#tableView')
    assert not p.evaluate('window.__YIHUANG_APP__.isAutoLandscapeRotated()')
    p.evaluate("window.__testGameRef = window.__YIHUANG_APP__.getLocalGame()")
    open_chat(p)
    before = layout(p)
    assert not before['rotated']
    install_fake_vv(p)
    set_vv(p, 1366, 480, 48)
    after = layout(p)
    assert 'chat-keyboard-open' in after['appClass']
    assert 'chat-keyboard-open' in after['panelClass']
    assert_panel_visible(after, 'desktop keyboard')
    assert_table_same(before['table'], after['table'], 'desktop keyboard')
    assert after['appTransform'] == before['appTransform']
    assert after['handCount'] == before['handCount']
    set_vv(p, 1366, 768, 0)
    restored = layout(p)
    assert 'chat-keyboard-open' not in restored['appClass']
    assert 'chat-keyboard-open' not in restored['panelClass']
    assert restored['appInline'] == '', restored['appInline']
    assert restored['panelInline'] == '', restored['panelInline']
    assert_table_same(before['table'], restored['table'], 'desktop keyboard restore')

    # IME 组合输入：拼音候选期间按 Enter 不发送；compositionend 后 80ms 内也不发送
    p.fill('#chatInput', 'pinyin')
    p.evaluate("""() => {
      const i = document.getElementById('chatInput');
      i.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'pin' }));
    }""")
    p.keyboard.press('Enter')
    p.wait_for_timeout(140)
    assert p.input_value('#chatInput') == 'pinyin'
    assert 'pinyin' not in (p.locator('#chatMessages').text_content() or '')
    p.evaluate("""() => {
      const i = document.getElementById('chatInput');
      i.value = '拼音测试';
      i.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '拼音测试' }));
      i.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true
      }));
    }""")
    p.wait_for_timeout(30)
    assert p.input_value('#chatInput') == '拼音测试'
    assert '拼音测试' not in (p.locator('#chatMessages').text_content() or '')
    p.wait_for_timeout(130)
    p.focus('#chatInput')
    p.keyboard.press('Enter')
    p.wait_for_function("document.getElementById('chatMessages').textContent.includes('拼音测试')")
    assert p.input_value('#chatInput') == ''
    p.click('#btnCloseChat')
    p.wait_for_selector('#chatPanel', state='hidden')
    closed = layout(p)
    assert 'chat-keyboard-open' not in closed['appClass']
    assert not errors, errors
    ctx.close()
    print('V1.1 chat: manifest fullscreen+landscape, desktop keyboard layout, IME composition guard OK', flush=True)


def test_fallback_rotated_keyboard(browser, base):
    ctx, p, errors = make_page(browser, base, {'width': 393, 'height': 873})
    p.click('#btnPlayAI')
    p.wait_for_selector('#tableView')
    p.evaluate("window.__testGameRef = window.__YIHUANG_APP__.getLocalGame()")
    assert p.evaluate('window.__YIHUANG_APP__.isAutoLandscapeRotated()')
    baseline = layout(p)
    assert baseline['rotated'] and baseline['appTransform'] != 'none', baseline
    open_chat(p)
    install_fake_vv(p)
    # 物理竖屏 393x873，软键盘高 360，页面可视区偏移 120（滚动/键盘组合）
    set_vv(p, 393, 513, 120, 0)
    after = layout(p)
    assert after['rotated']
    assert 'chat-keyboard-open' in after['appClass']
    assert 'chat-keyboard-open' in after['panelClass']
    assert after['appTransform'] == baseline['appTransform'], 'CSS 回退旋转模式不得叠加 transform'
    assert after['visible']['stageW'] > after['visible']['stageH']
    assert_panel_visible(after, 'rotated fallback keyboard')
    assert_table_same(baseline['table'], after['table'], 'rotated fallback keyboard')
    assert after['handCount'] == baseline['handCount']
    p.click('#btnCloseChat')
    p.wait_for_selector('#chatPanel', state='hidden')
    closed = layout(p)
    assert 'chat-keyboard-open' not in closed['appClass']
    assert closed['appInline'] == ''
    assert closed['panelInline'] == ''
    assert_table_same(baseline['table'], closed['table'], 'rotated fallback close')
    assert closed['rotated'] and closed['appTransform'] == baseline['appTransform']
    assert not errors, errors
    ctx.close()
    print('V1.1 chat: portrait CSS fallback rotates once, keyboard panel anchored, no table resize, close restores OK', flush=True)


def test_native_landscape_and_fullscreen(browser, base):
    ctx, p, errors = make_page(browser, base, {'width': 393, 'height': 873}, NATIVE_MOCK)
    p.click('#btnPlayAI')
    p.wait_for_selector('#tableView')
    p.wait_for_function("document.documentElement.classList.contains('native-landscape-active')")
    assert p.evaluate('window.__YIHUANG_APP__.getVoiceState().nativeLandscapeLocked')
    assert not p.evaluate('window.__YIHUANG_APP__.isAutoLandscapeRotated()')
    fs = p.evaluate("""() => ({
      req: window.__fs.requestCalls.length,
      gesture: window.__fs.gestureAtRequest,
      reqId: window.__fs.requestCalls[0] && window.__fs.requestCalls[0].id,
      locks: window.__fs.lockCalls.slice(),
      unlocks: window.__fs.unlockCalls,
      fsOn: window.__fs.fsEl === document.documentElement
    })""")
    assert fs['req'] == 1 and fs['gesture'] is True and fs['reqId'] == 'html', fs
    assert fs['fsOn'] is True
    assert len(fs['locks']) == 1 and fs['locks'][0]['mode'] == 'landscape' and fs['locks'][0]['fullscreen'] is True, fs
    assert fs['unlocks'] == 0
    native_before = layout(p)
    assert native_before['appTransform'] == 'none', '原生横屏激活时禁止叠加 CSS rotate'
    p.set_viewport_size({'width': 844, 'height': 390})
    p.evaluate("""() => {
      window.__setOrientationType('landscape-primary');
      window.dispatchEvent(new Event('orientationchange'));
      window.dispatchEvent(new Event('resize'));
    }""")
    p.wait_for_timeout(100)
    native_ls = layout(p)
    assert native_ls['appTransform'] == 'none'
    assert abs(native_ls['shell']['width'] - 844) <= 1.5 and abs(native_ls['shell']['height'] - 390) <= 1.5, native_ls['shell']
    assert p.evaluate('window.__YIHUANG_APP__.getVoiceState().nativeLandscapeLocked')
    p.evaluate("window.__testGameRef = window.__YIHUANG_APP__.getLocalGame()")
    baseline = layout(p)
    open_chat(p)
    after_focus = layout(p)
    assert after_focus['appTransform'] == 'none' and after_focus['rotated'] is False
    fs_after_focus = p.evaluate("""() => ({
      req: window.__fs.requestCalls.length, locks: window.__fs.lockCalls.length,
      unlocks: window.__fs.unlockCalls, fsOn: window.__fs.fsEl === document.documentElement,
      locked: window.__YIHUANG_APP__.getVoiceState().nativeLandscapeLocked
    })""")
    assert fs_after_focus == {'req': 1, 'locks': 1, 'unlocks': 0, 'fsOn': True, 'locked': True}, fs_after_focus
    install_fake_vv(p)
    # 原生横屏 844x390，键盘使可视高度 390->220，offsetTop=40
    set_vv(p, 844, 220, 40, 0)
    kb = layout(p)
    assert 'chat-keyboard-open' in kb['appClass']
    assert 'chat-keyboard-open' in kb['panelClass']
    assert 'chat-keyboard-compact' in kb['panelClass'], kb['panelClass']
    assert kb['appTransform'] == 'none' and kb['rotated'] is False
    assert_panel_visible(kb, 'native landscape keyboard')
    assert_table_same(baseline['table'], kb['table'], 'native landscape keyboard')
    assert kb['handCount'] == baseline['handCount']
    fs_after_kb = p.evaluate("""() => ({
      req: window.__fs.requestCalls.length, locks: window.__fs.lockCalls.length,
      unlocks: window.__fs.unlockCalls, fsOn: window.__fs.fsEl === document.documentElement,
      locked: window.__YIHUANG_APP__.getVoiceState().nativeLandscapeLocked,
      orient: screen.orientation.type
    })""")
    assert fs_after_kb['req'] == 1 and fs_after_kb['locks'] == 1, '打开聊天/键盘不应重新请求全屏或锁横屏'
    assert fs_after_kb['unlocks'] == 0 and fs_after_kb['fsOn'] is True, '打开聊天不应退出全屏'
    assert fs_after_kb['locked'] is True and fs_after_kb['orient'] == 'landscape-primary'
    set_vv(p, 844, 390, 0, 0)
    restored = layout(p)
    assert 'chat-keyboard-open' not in restored['appClass']
    assert 'chat-keyboard-open' not in restored['panelClass']
    assert restored['appInline'] == '' and restored['panelInline'] == ''
    assert_table_same(baseline['table'], restored['table'], 'native keyboard restore')
    p.click('#btnCloseChat')
    p.wait_for_selector('#chatPanel', state='hidden')
    # 退出全屏：须同步释放横屏锁，恢复回退能力
    p.click('#btnSettings')
    p.click('#btnFullscreen')
    p.wait_for_function("""() => window.__fs.exitCalls === 1 && !window.__fs.fsEl
      && !document.documentElement.classList.contains('native-landscape-active')""")
    assert p.evaluate('window.__fs.unlockCalls') == 1
    assert not p.evaluate('window.__YIHUANG_APP__.getVoiceState().nativeLandscapeLocked')
    p.set_viewport_size({'width': 393, 'height': 873})
    p.wait_for_timeout(120)
    assert p.evaluate('window.__YIHUANG_APP__.isAutoLandscapeRotated()')
    restored_fallback = layout(p)
    assert restored_fallback['appTransform'] != 'none', '退出原生全屏横屏后应恢复 CSS 回退旋转'
    assert not errors, errors
    ctx.close()
    print('V1.1 fullscreen: native landscape in user gesture, no CSS stacking, chat keeps fullscreen/orientation, exit restores fallback OK', flush=True)


def test_fullscreen_guidance_and_entry_gesture(browser, base):
    ctx, p, errors = make_page(browser, base, {'width': 393, 'height': 873}, NATIVE_MOCK)
    p.evaluate("window.__mockFsOpts.rejectFs = true")
    p.click('#btnPlayAI')
    p.wait_for_selector('#tableView')
    p.wait_for_timeout(120)
    assert p.evaluate('window.__fs.requestCalls.length') == 1
    assert p.evaluate('window.__fs.gestureAtRequest') is True
    assert p.evaluate('window.__YIHUANG_APP__.isAutoLandscapeRotated()')
    assert p.locator('#fullscreenHelp').is_hidden(), '静默自动尝试失败不应打断开局'
    p.click('#btnQuickFullscreen')
    p.wait_for_selector('#fullscreenHelp', state='visible')
    help_text = p.locator('#fullscreenHelp').text_content()
    for phrase in ('添加到主屏幕', '全屏与横屏', '可视键盘', '全屏'):
        assert phrase in help_text, (phrase, help_text)
    assert p.input_value('#fullscreenUrl') == p.url
    p.click('#dismissFullscreenHelp')
    p.wait_for_selector('#fullscreenHelp', state='hidden')
    ctx.close()

    # 全屏成功但横屏锁定失败时也要给出 PWA/系统设置引导
    ctx2, p2, errors2 = make_page(browser, base, {'width': 393, 'height': 873}, NATIVE_MOCK)
    p2.evaluate("window.__mockFsOpts.rejectLock = true")
    p2.click('#btnQuickFullscreen')
    p2.wait_for_function("window.__fs.lockCalls.length === 1 && window.__fs.requestCalls.length === 1")
    p2.wait_for_selector('#fullscreenHelp', state='visible')
    assert '添加到主屏幕' in p2.locator('#fullscreenHelp').text_content()
    p2.click('#dismissFullscreenHelp')
    p2.wait_for_selector('#fullscreenHelp', state='hidden')
    assert not p2.evaluate('window.__YIHUANG_APP__.getVoiceState().nativeLandscapeLocked')
    ctx2.close()

    # 在线创建房间入口也必须先同步请求全屏再等待异步结果
    ctx3, p3, errors3 = make_page(browser, base, {'width': 393, 'height': 873}, NATIVE_MOCK)
    p3.click('#btnCreateRoom')
    p3.wait_for_selector('#waitingView', state='visible')
    p3.wait_for_function("window.__fs.requestCalls.length === 1")
    req = p3.evaluate("""() => ({
      gesture: window.__fs.gestureAtRequest,
      id: window.__fs.requestCalls[0].id,
      fullscreenOpts: window.__fs.requestCalls[0].opts
    })""")
    assert req['gesture'] is True and req['id'] == 'html', req
    assert req['fullscreenOpts'] and req['fullscreenOpts']['navigationUI'] == 'hide', req
    assert p3.evaluate('window.__YIHUANG_APP__.getVoiceState().nativeLandscapeLocked')
    ctx3.close()
    assert not errors and not errors2 and not errors3, (errors, errors2, errors3)
    print('V1.1 fullscreen: failure PWA guidance, lock-failure guidance, fullscreen request in create/start user gesture OK', flush=True)


if __name__ == '__main__':
    proc = subprocess.Popen(['node', '-e', SERVER], cwd=Path(__file__).resolve().parents[1],
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    try:
        base = 'http://127.0.0.1:' + proc.stdout.readline().strip()
        with sync_playwright() as driver:
            browser = driver.chromium.launch(channel='msedge', headless=True)
            try:
                test_manifest_and_desktop(browser, base)
                test_fallback_rotated_keyboard(browser, base)
                test_native_landscape_and_fullscreen(browser, base)
                test_fullscreen_guidance_and_entry_gesture(browser, base)
            finally:
                browser.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
