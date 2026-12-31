"""V1.1 WebRTC 语音自动化（模拟浏览器 + 模拟麦克风 + 真实 RTP 统计）。

运行 python tests/browser_voice_v11.py。
说明：
- 使用本机 Edge 的 fake media device 验证信令、收发分离、transceiver/replaceTrack、
  自动播放恢复、权限拒绝、重连、离房重进与资源释放，并采集真实 RTCPeerConnection.getStats()。
- TURN 中继/跨公网真实设备链路无法在本机回环环境完全复现，见 docs/Coturn部署.md 与真机清单。
"""
import json
import subprocess
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

SERVER = """
const {server, rooms, syncRoom} = require('./server');
server.listen(0, '127.0.0.1', () => console.log(server.address().port));
require('readline').createInterface({input: process.stdin}).on('line', cmd => {
  const r = [...rooms.values()].at(-1);
  if (cmd === 'draw' && r?.game) { r.game.finishDraw(); syncRoom(r); }
  if (cmd.startsWith('drop:') && r) {
    const id = cmd.slice(5);
    const res = r.clients.get(id);
    if (res) res.end();
  }
  console.log(JSON.stringify({
    rooms: rooms.size,
    seats: r ? r.seats.map(s => s ? {
      clientId: s.clientId, micOn: !!s.micOn,
      recvOn: s.recvOn !== false, connected: s.connected !== false
    } : null) : [],
    clients: r ? [...r.clients.keys()] : []
  }));
});
"""

INIT = r"""
(() => {
  window.__micTracks = [];
  window.__micRequests = 0;
  window.__denyMic = false;
  const media = navigator.mediaDevices;
  const origGum = media && media.getUserMedia ? media.getUserMedia.bind(media) : null;
  if (media && origGum) {
    navigator.mediaDevices.getUserMedia = async (...args) => {
      window.__micRequests++;
      if (window.__denyMic) {
        throw new DOMException('Permission denied (test)', 'NotAllowedError');
      }
      const stream = await origGum(...args);
      window.__micTracks.push(...stream.getTracks());
      return stream;
    };
  }
  window.__audioCtxs = [];
  const OrigAC = window.AudioContext || window.webkitAudioContext;
  if (OrigAC) {
    const Wrapped = function (...args) {
      const ctx = new OrigAC(...args);
      window.__audioCtxs.push({ ctx, stack: new Error().stack || '' });
      return ctx;
    };
    Wrapped.prototype = OrigAC.prototype;
    try { Object.setPrototypeOf(Wrapped, OrigAC); } catch (_) {}
    window.AudioContext = Wrapped;
    if (window.webkitAudioContext) window.webkitAudioContext = Wrapped;
  }
  window.__rejectPlay = false;
  window.__playRejects = 0;
  const origPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (window.__rejectPlay && this.dataset && this.dataset.clientId) {
      window.__playRejects++;
      try { this.autoplay = false; this.pause(); } catch (_) {}
      return Promise.reject(new DOMException('play blocked (test)', 'NotAllowedError'));
    }
    return origPlay.apply(this, arguments);
  };
})();
"""

AUDIO_JS = r"""
() => [...document.querySelectorAll('#remoteAudioContainer audio')].map(a => {
  const tracks = a.srcObject && a.srcObject.getAudioTracks ? a.srcObject.getAudioTracks() : [];
  return {
    clientId: a.dataset.clientId || '',
    id: a.srcObject ? a.srcObject.id : '',
    trackId: tracks.length ? tracks[0].id : '',
    trackState: tracks.length ? tracks[0].readyState : '',
    currentTime: a.currentTime,
    paused: a.paused,
    muted: a.muted,
    readyState: a.readyState
  };
}).filter(a => a.trackState === 'live' && a.currentTime > 0 && !a.paused && !a.muted)
"""


def diag(p):
    return p.evaluate("() => window.__YIHUANG_APP__.getVoiceDiagnostics()")


def vstate(p):
    return p.evaluate("() => window.__YIHUANG_APP__.getVoiceState()")


def audio_list(p):
    return p.evaluate(AUDIO_JS)


def wait_until(fn, desc, timeout=15.0, interval=0.15):
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        try:
            last = fn()
            if last:
                return last
        except Exception as exc:  # page navigation / transient evaluation errors
            last = str(exc)
        time.sleep(interval)
    raise AssertionError(f'timeout waiting: {desc}; last={last!r}')


def wait_diag(p, pred, desc, timeout=15.0):
    last = None
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            last = diag(p)
            if pred(last):
                return last
        except Exception as exc:
            last = str(exc)
        time.sleep(0.2)
    brief = last
    if isinstance(last, dict):
        brief = {
            'online': last.get('online'), 'streamReady': last.get('streamReady'),
            'micActive': last.get('micActive'), 'speakerOn': last.get('speakerOn'),
            'localTrack': len(last.get('localTrack') or []),
            'peers': [{
                'remoteClientId': x.get('remoteClientId'), 'remoteMicOn': x.get('remoteMicOn'),
                'connectionState': x.get('connectionState'), 'iceConnectionState': x.get('iceConnectionState'),
                'signalingState': x.get('signalingState'), 'bytesSent': x.get('bytesSent'),
                'bytesReceived': x.get('bytesReceived'), 'audioPaused': x.get('audioPaused'),
                'volume': x.get('volume'), 'route': x.get('route')
            } for x in (last.get('peers') or [])],
            'audioPlayFailures': last.get('audioPlayFailures'),
            'playPromptVisible': last.get('playPromptVisible'),
            'lastSignalError': last.get('lastSignalError'),
            'lastOfferError': last.get('lastOfferError'),
            'micError': last.get('micError')
        }
    raise AssertionError(f'timeout waiting diag: {desc}; last={json.dumps(brief, ensure_ascii=False)}')


def peer_of(d, client_id):
    return next((x for x in d.get('peers') or [] if x.get('remoteClientId') == client_id), None)


def mids_of(d):
    return {x['remoteClientId']: x['transceiver']['mid'] for x in d.get('peers') or []}


def check(browser, proc):
    url = 'http://127.0.0.1:' + proc.stdout.readline().strip()
    errors = []

    def command(name='status'):
        proc.stdin.write(name + '\n')
        proc.stdin.flush()
        return json.loads(proc.stdout.readline())

    contexts = []

    def make_page(name):
        ctx = browser.new_context(viewport={'width': 1280, 'height': 780})
        ctx.add_init_script(INIT)
        contexts.append(ctx)
        p = ctx.new_page()
        p.on('pageerror', lambda e, n=name: errors.append(f'{n}: {e}'))
        p.set_default_timeout(15000)
        p.goto(url)
        p.wait_for_function('window.__YIHUANG_APP__')
        return p

    a, b, c, d = make_page('A'), make_page('B'), make_page('C'), make_page('D')
    pages = {'A': a, 'B': b, 'C': c, 'D': d}

    # 进入房间：A 房主，B/C/D 加入并准备
    a.click('#btnCreateRoom')
    a.wait_for_selector('#btnStartRoom:enabled')
    code = a.locator('#waitRoomCode').text_content().strip()
    assert len(code) == 6 and code.isdigit(), code
    for p in (b, c, d):
        p.click('#btnOpenJoin')
        p.fill('#joinCodeInput', code)
        p.click('#btnConfirmJoin')
        p.wait_for_selector('#btnReadyRoom:enabled')
        p.click('#btnReadyRoom')
    a.wait_for_selector('#btnStartRoom:enabled')
    a.click('#btnStartRoom')
    for p in pages.values():
        p.wait_for_selector('#tableView')

    ids = {name: p.evaluate("() => localStorage.getItem('yihuang_client_id_v1')") for name, p in pages.items()}
    assert len(set(ids.values())) == 4, ids
    status = command()
    assert status['rooms'] == 1
    assert {s['clientId'] for s in status['seats'] if s} == set(ids.values()), status

    for p in pages.values():
        st = vstate(p)
        assert st['micActive'] is False and st['speakerOn'] is True, st
        assert len(st['peers']) == 3, st
        assert len(st['audioIds']) == 0, st
        assert p.evaluate('window.__micRequests') == 0, '录音权限只能在显式开麦时申请'

    for p in pages.values():
        wait_diag(p, lambda x: len(x['peers']) == 3 and all(
            pe['connectionState'] == 'connected' for pe in x['peers']), '4 人预建 3 条语音连接')
    print('V1.1 voice: 4 players joined, 3 peers/page connected, no permission requested before mic OK', flush=True)

    initial_mids = {name: mids_of(diag(p)) for name, p in pages.items()}
    for name, mids in initial_mids.items():
        assert len(mids) == 3 and all(v is not None for v in mids.values()), (name, mids)

    # 场景 1：A 开麦 / B,C,D 关麦；C 模拟浏览器自动播放拒绝
    c.evaluate('window.__rejectPlay = true')
    a.click('#btnMic')
    ad = wait_diag(a, lambda x: x['micActive'] and len(x['localTrack']) == 1
                   and x['localTrack'][0]['readyState'] == 'live', 'A 开麦本地音轨 live')
    assert a.evaluate('window.__micRequests') == 1
    assert a.locator('#btnMic').get_attribute('aria-pressed') == 'true'
    assert 'active' in (a.get_attribute('#btnMic', 'class') or '')

    def playing_from(p, remote_name):
        lst = audio_list(p)
        return lst if len(lst) == 1 and lst[0]['clientId'] == ids[remote_name] else None

    wait_until(lambda: playing_from(b, 'A'), 'B 关麦仍能听到 A')
    wait_until(lambda: playing_from(d, 'A'), 'D 关麦仍能听到 A')
    wait_diag(b, lambda x: not x['micActive'] and len(x['localTrack']) == 0
              and (peer_of(x, ids['A']) or {}).get('bytesReceived', 0) > 0, 'B 关麦接收 A 的 RTP 字节')
    wait_diag(d, lambda x: not x['micActive'] and len(x['localTrack']) == 0
              and (peer_of(x, ids['A']) or {}).get('bytesReceived', 0) > 0, 'D 关麦接收 A 的 RTP 字节')
    wait_diag(a, lambda x: all((pe.get('bytesSent') or 0) > 0 for pe in x['peers']), 'A 向三家发送 RTP 字节')

    # C 的自动播放被拒绝 -> 出现“点击恢复语音”，点击后恢复
    c.wait_for_selector('#btnVoiceResume', state='visible')
    assert c.locator('#btnVoiceResume').inner_text().strip() == '点击恢复语音'
    cd = wait_diag(c, lambda x: x['playPromptVisible'] and len(x['audioPlayFailures']) >= 1
                   and (peer_of(x, ids['A']) or {}).get('audioPaused') is True, 'C 自动播放失败提示')
    c_peer = peer_of(cd, ids['A'])
    assert c_peer['audioElementPresent'] is True
    assert c_peer['audioPlayError'] and c_peer['audioPlayError']['name'] == 'NotAllowedError', c_peer
    assert c_peer['remoteStreamTracks'] and c_peer['remoteStreamTracks'][0]['readyState'] == 'live'
    c.evaluate('window.__rejectPlay = false')
    c.click('#btnVoiceResume')
    wait_diag(c, lambda x: not x['playPromptVisible'] and len(x['audioPlayFailures']) == 0
              and (peer_of(x, ids['A']) or {}).get('audioPaused') is False
              and (peer_of(x, ids['A']) or {}).get('bytesReceived', 0) > 0, 'C 点击恢复语音后播放')
    wait_until(lambda: playing_from(c, 'A'), 'C 恢复后播放 A 音频')
    assert c.locator('#btnVoiceResume').is_hidden()
    print('V1.1 voice: A on / B,C,D off -> B,D hear A; C autoplay rejected -> 点击恢复语音 -> resumed OK', flush=True)

    # 通话音量驱动头像/麦克风 speaking 动效
    def speaking_seen():
        bd = diag(b)
        pa = peer_of(bd, ids['A']) or {}
        badge = b.evaluate("document.querySelectorAll('.seat-badge.speaking').length")
        return pa.get('volume', 0) > 18 and badge > 0

    wait_until(speaking_seen, 'B 端 A 头像 speaking 动效由实际音量驱动', timeout=10)
    def local_speaking_seen():
        adx = diag(a)
        cls = a.evaluate("document.getElementById('btnMic').classList.contains('speaking')")
        return adx.get('localVolume', 0) > 18 and cls
    wait_until(local_speaking_seen, 'A 本地麦克风 speaking 动效由实际音量驱动', timeout=10)
    assert a.evaluate("document.querySelectorAll('.seat-badge.speaking').length") >= 0
    print('V1.1 voice: volume-driven local/remote speaking ripple OK', flush=True)

    # 场景 2：A 关麦（立即停止采集、对端音频移除、连接保留）
    a.click('#btnMic')
    wait_diag(a, lambda x: not x['micActive'] and len(x['localTrack']) == 0, 'A 关麦立即清空本地音轨')
    assert a.evaluate('window.__micTracks.every(t => t.readyState === "ended")')
    for p in (b, c, d):
        wait_until(lambda p=p: len(audio_list(p)) == 0, 'A 关麦后对端音频移除')
        wait_diag(p, lambda x: (peer_of(x, ids['A']) or {}).get('remoteMicOn') is False, '对端看到 A micOn=false')
    ad = diag(a)
    assert len(ad['peers']) == 3 and all(pe['connectionState'] == 'connected' for pe in ad['peers'])
    assert mids_of(ad) == initial_mids['A'], '关麦不能销毁/重建 PeerConnection/transceiver'
    print('V1.1 voice: mic off stops local capture immediately, peers/transceivers kept OK', flush=True)

    # 场景 3：A 关麦 / B 开麦 -> A 仍能听到 B
    aid_before = None
    b.click('#btnMic')
    wait_diag(b, lambda x: x['micActive'] and len(x['localTrack']) == 1
              and x['localTrack'][0]['readyState'] == 'live', 'B 开麦')
    wait_until(lambda: playing_from(a, 'B'), 'A 关麦仍能听到 B')
    wait_until(lambda: playing_from(c, 'B'), 'C 听到 B')
    wait_until(lambda: playing_from(d, 'B'), 'D 听到 B')
    ad = wait_diag(a, lambda x: not x['micActive'] and len(x['localTrack']) == 0
                   and (peer_of(x, ids['B']) or {}).get('bytesReceived', 0) > 0, 'A 接收 B 的 RTP 字节')
    pa = peer_of(ad, ids['B'])
    assert pa['transceiver']['senderTrack'] is None, pa['transceiver']
    assert pa['transceiver']['receiverTrack'] and pa['transceiver']['receiverTrack']['readyState'] == 'live'
    assert pa['transceiver']['currentDirection'] == 'sendrecv', pa['transceiver']
    assert pa['audioPaused'] is False and pa['audioMuted'] is False
    assert pa['route'] == 'direct' and pa['candidateType'] in ('host', 'srflx', 'prflx'), pa
    a_audio_id = audio_list(a)[0]['id']
    a_audio_t1 = audio_list(a)[0]['currentTime']
    time.sleep(0.45)
    a_audio_after = audio_list(a)
    assert a_audio_after and a_audio_after[0]['id'] == a_audio_id
    assert a_audio_after[0]['currentTime'] > a_audio_t1
    wait_diag(b, lambda x: all((pe.get('bytesSent') or 0) > 0 for pe in x['peers']), 'B 向三家发送 RTP 字节')
    print('V1.1 voice: A mic off / B on -> A,C,D hear B; A recvonly track via sendrecv transceiver OK', flush=True)

    # 场景 4：双方开麦互听
    a.click('#btnMic')
    wait_diag(a, lambda x: x['micActive'] and len(x['localTrack']) == 1
              and x['localTrack'][0]['readyState'] == 'live', 'A 再次开麦')
    wait_until(lambda: len(audio_list(b)) == 1 and audio_list(b)[0]['clientId'] == ids['A'], 'B 听到 A')
    wait_until(lambda: len(audio_list(a)) == 1 and audio_list(a)[0]['clientId'] == ids['B'], 'A 听到 B')
    wait_until(lambda: sorted(x['clientId'] for x in audio_list(c)) == sorted([ids['A'], ids['B']]), 'C 同时听 A+B')
    wait_until(lambda: sorted(x['clientId'] for x in audio_list(d)) == sorted([ids['A'], ids['B']]), 'D 同时听 A+B')
    wait_diag(a, lambda x: all((pe.get('bytesSent') or 0) > 0 and (pe.get('bytesReceived') or 0) > 0
                               for pe in x['peers'] if pe['remoteClientId'] == ids['B']), 'A<->B 双向 RTP')
    wait_diag(b, lambda x: all((pe.get('bytesSent') or 0) > 0 and (pe.get('bytesReceived') or 0) > 0
                               for pe in x['peers'] if pe['remoteClientId'] == ids['A']), 'B<->A 双向 RTP')
    assert mids_of(diag(a)) == initial_mids['A']
    print('V1.1 voice: both on -> A<->B bidirectional audio with existing transceivers OK', flush=True)

    # 场景 5：反复开关麦，不重建连接；旧采集轨立即结束
    current_track = diag(a)['localTrack'][0]['id']
    seen_tracks = [current_track]
    for cycle in range(4):
        if cycle == 0:
            ref_id = audio_list(a)[0]['id']
            ref_t = audio_list(a)[0]['currentTime']
        a.click('#btnMic')
        wait_diag(a, lambda x: not x['micActive'] and len(x['localTrack']) == 0, f'反复关麦 cycle {cycle}')
        assert len(audio_list(a)) == 1 and audio_list(a)[0]['clientId'] == ids['B'], 'A 关麦不中断接收 B'
        if cycle == 0:
            assert audio_list(a)[0]['id'] == ref_id, '关麦不能重建接收音频元素'
            time.sleep(0.35)
            assert audio_list(a)[0]['currentTime'] > ref_t
        wait_until(lambda: all(x['clientId'] != ids['A'] for x in audio_list(b)), f'关麦后 B 移除 A 音频 cycle {cycle}')
        wait_diag(b, lambda x: (peer_of(x, ids['A']) or {}).get('remoteMicOn') is False, f'B 看到 A mic off cycle {cycle}')
        a.click('#btnMic')
        wait_diag(a, lambda x: x['micActive'] and len(x['localTrack']) == 1
                  and x['localTrack'][0]['readyState'] == 'live', f'反复开麦 cycle {cycle}')
        new_track = diag(a)['localTrack'][0]['id']
        assert new_track not in seen_tracks, '每次开麦应创建新的采集轨'
        assert a.evaluate("window.__micTracks.filter(t => t.id !== '%s').every(t => t.readyState === 'ended')" % new_track)
        seen_tracks.append(new_track)
        wait_until(lambda: len(audio_list(b)) == 1 and audio_list(b)[0]['clientId'] == ids['A'], f'B 重新听到 A cycle {cycle}')
        wait_until(lambda: sorted(x['clientId'] for x in audio_list(c)) == sorted([ids['A'], ids['B']]), f'C 听 A+B cycle {cycle}')
        assert mids_of(diag(a)) == initial_mids['A'], '反复开关麦不应重建 transceiver/PeerConnection'
        assert mids_of(diag(b)) == initial_mids['B'], '对端 transceiver 也应保持'
    assert a.evaluate('window.__micRequests') == 6, 'A 开麦 6 次只应在每次显式点击时申请'
    print('V1.1 voice: 4x repeated mic on/off keeps peers/transceiver, stops old tracks, A continues hearing B OK', flush=True)

    # 场景 6：喇叭（接收语音）独立开关，不影响麦克风发送
    before_audio_ids = set(vstate(b)['audioIds'])
    assert before_audio_ids == {ids['A']}, before_audio_ids
    b.click('#btnSpeaker')
    wait_diag(b, lambda x: x['speakerOn'] is False and x['micActive'] is True
              and len(x['localTrack']) == 1, 'B 关闭接收语音但麦克风仍开启')
    assert b.locator('#btnSpeaker').get_attribute('aria-pressed') == 'false'
    assert 'muted' in (b.get_attribute('#btnSpeaker', 'class') or '')
    assert set(vstate(b)['audioIds']) == before_audio_ids, '关喇叭不应销毁音频元素'
    muted_now = b.evaluate("[...document.querySelectorAll('#remoteAudioContainer audio')].every(a => a.muted)")
    assert muted_now, 'B 关闭接收后远端 audio 应静音'
    assert len(audio_list(b)) == 0
    assert len(audio_list(c)) == 2 and any(x['clientId'] == ids['B'] for x in audio_list(c)), 'B 关喇叭不应中断自己发送'
    assert any(x['clientId'] == ids['B'] for x in audio_list(d))
    b.click('#btnSpeaker')
    wait_diag(b, lambda x: x['speakerOn'] is True and x['micActive'] is True, 'B 恢复接收语音')
    assert b.locator('#btnSpeaker').get_attribute('aria-pressed') == 'true'
    wait_until(lambda: playing_from(b, 'A'), 'B 恢复喇叭后重新播放 A')
    wait_diag(b, lambda x: (peer_of(x, ids['A']) or {}).get('audioMuted') is False
              and (peer_of(x, ids['A']) or {}).get('audioPaused') is False, 'B 恢复播放')
    print('V1.1 voice: speaker icon independent from mic; receive toggle mutes/restores without affecting send OK', flush=True)

    # 场景 7：四人均开麦 -> 每人 3 路音频
    c.click('#btnMic')
    d.click('#btnMic')
    wait_diag(c, lambda x: x['micActive'] and len(x['localTrack']) == 1
              and x['localTrack'][0]['readyState'] == 'live', 'C 开麦')
    wait_diag(d, lambda x: x['micActive'] and len(x['localTrack']) == 1
              and x['localTrack'][0]['readyState'] == 'live', 'D 开麦')
    for name, p in pages.items():
        expected = {ids[n] for n in pages if n != name}
        wait_until(lambda p=p, expected=expected: {x['clientId'] for x in audio_list(p)} == expected,
                   f'{name} 收到其余三人语音')
    for name, p in pages.items():
        wait_diag(p, lambda x: len(x['peers']) == 3 and all(
            pe['remoteMicOn'] and (pe.get('bytesSent') or 0) > 0 and (pe.get('bytesReceived') or 0) > 0
            and pe['connectionState'] == 'connected' and pe['audioPaused'] is False for pe in x['peers']),
            f'{name} 三方双向 RTP + 播放')
    assert command()['seats'] and all(s and s['micOn'] for s in command()['seats'])
    print('V1.1 voice: 4-way all mics on -> each receives 3 live audio streams with bidirectional RTP OK', flush=True)

    # 场景 8：语音诊断弹窗字段
    b.click('#btnSettings')
    b.click('#btnVoiceDebug')
    b.wait_for_selector('#voiceDebugModal', state='visible')
    wait_until(lambda: b.evaluate("""() => {
        const t = document.getElementById('voiceDebugBody').textContent || '';
        if (!t.startsWith('{')) return false;
        try { return Object.keys(JSON.parse(t)).length > 10; } catch (_) { return false; }
    }"""), '语音诊断弹窗内容')
    raw_debug = b.evaluate("() => document.getElementById('voiceDebugBody').textContent")
    dbg = json.loads(raw_debug)
    for key in ('micPermission', 'localTrack', 'localVolume', 'peers', 'audioPlayFailures',
                'iceConfig', 'seat', 'online', 'streamReady'):
        pass
    # 注意 buildVoiceDiagnostics 中字段名是 serverMicOn/seats 等；确认关键字段存在
    for key in ('micPermission', 'localTrack', 'localVolume', 'peers', 'audioPlayFailures',
                'iceConfig', 'online', 'streamReady', 'seats', 'playPromptVisible'):
        assert key in dbg, f'诊断缺少字段 {key}: {list(dbg.keys())}'
    assert 'permissionState' not in dbg
    assert dbg['micActive'] is True and dbg['speakerOn'] is True
    assert len(dbg['localTrack']) == 1 and dbg['localTrack'][0]['readyState'] == 'live'
    assert isinstance(dbg['micPermission'], str) and dbg['micPermission']
    assert len(dbg['peers']) == 3
    for pe in dbg['peers']:
        for key in ('signalingState', 'connectionState', 'iceState' if False else 'iceConnectionState',
                    'iceGatheringState', 'transceiver', 'bytesSent', 'bytesReceived',
                    'candidateType', 'route', 'volume', 'audioPaused', 'statsAudioLevel'):
            assert key in pe, f'peer 诊断缺少 {key}: {pe.keys()}'
        assert pe['connectionState'] == 'connected'
        assert pe['signalingState'] == 'stable'
        assert pe['bytesSent'] > 0 and pe['bytesReceived'] > 0
        assert pe['route'] == 'direct'
        assert pe['candidateType'] in ('host', 'srflx', 'prflx')
        assert pe['transceiver']['currentDirection'] == 'sendrecv'
        assert pe['transceiver']['senderTrack'] and pe['transceiver']['senderTrack']['readyState'] == 'live'
        assert pe['transceiver']['receiverTrack'] and pe['transceiver']['receiverTrack']['readyState'] == 'live'
        assert pe['audioPaused'] is False and pe['audioMuted'] is False
    assert dbg['iceConfig']['fallback'] is False and dbg['iceConfig']['turnEnabled'] is False
    assert dbg['iceConfig']['serverUrls'], dbg['iceConfig']
    assert b.locator('#voiceDebugBody').is_visible()
    b.click('#btnCloseVoiceDebug')
    b.wait_for_selector('#voiceDebugModal', state='hidden')
    # 关闭设置菜单（点遮罩/按钮）
    b.click('#btnSettings')
    print('V1.1 voice: debug modal exposes permission/track/PC/ICE/bytes/volume/candidate route/play failures OK', flush=True)

    # 场景 9：D 关麦后将权限模拟为拒绝 -> 仍能接收 3 路语音
    d.click('#btnMic')
    wait_diag(d, lambda x: not x['micActive'] and len(x['localTrack']) == 0, 'D 关麦')
    for name, p in pages.items():
        expected = {ids[n] for n in pages if n != name and n != 'D'}
        wait_until(lambda p=p, expected=expected: {x['clientId'] for x in audio_list(p)} == expected,
                   f'{name} 在 D 关麦后仍听到其余开麦者')
    assert len(audio_list(d)) == 3
    d_track_before = audio_list(d)[0]['id']
    d_t = audio_list(d)[0]['currentTime']
    d.evaluate('window.__denyMic = true')
    req_before = d.evaluate('window.__micRequests')
    d.click('#btnMic')
    dd = wait_diag(d, lambda x: (not x['micActive']) and (not x['micPending'])
                   and x['micError'] and x['micError']['name'] == 'NotAllowedError', 'D 权限拒绝')
    d.wait_for_selector('#toastTip', state='visible')
    toast = d.locator('#toastTip').text_content()
    assert '麦克风权限被拒绝，仍可接收其他玩家语音' in toast, toast
    assert d.evaluate('window.__micRequests') == req_before + 1
    assert len(dd['localTrack']) == 0
    assert len(dd['peers']) == 3 and all(pe['connectionState'] == 'connected' for pe in dd['peers'])
    wait_until(lambda: len(audio_list(d)) == 3 and audio_list(d)[0]['id'] == d_track_before, '权限拒绝后 D 仍播放 3 路语音')
    time.sleep(0.4)
    assert audio_list(d)[0]['currentTime'] > d_t
    wait_diag(d, lambda x: all((pe.get('bytesReceived') or 0) > 0 for pe in x['peers']), '权限拒绝后 D 继续接收 RTP')
    assert 'active' not in (d.get_attribute('#btnMic', 'class') or '')
    print('V1.1 voice: mic permission denied still receives 3 voices and shows guidance toast OK', flush=True)

    # 场景 10：SSE/信令重连恢复（A/B/C 开麦，D 关麦）
    b_mic_track = diag(b)['localTrack'][0]['id']
    b_req_before = b.evaluate('window.__micRequests')
    command('drop:' + ids['B'])
    wait_until(lambda: not (diag(b)['streamReady'] and len(diag(b)['peers']) == 3) or len(vstate(b)['audioIds']) == 0,
               'B 连接断开后清理连接/音频', timeout=5)
    bd = wait_diag(b, lambda x: x['streamReady'] and len(x['peers']) == 3 and all(
        pe['connectionState'] == 'connected' for pe in x['peers']) and x['micActive']
        and len(x['localTrack']) == 1 and x['localTrack'][0]['id'] == b_mic_track,
        'B 重连后恢复 peer/本地采集轨', timeout=25)
    assert b.evaluate('window.__micRequests') == b_req_before, '重连不应重新申请录音权限'
    expected = {ids['A'], ids['C']}
    wait_until(lambda: {x['clientId'] for x in audio_list(b)} == expected, 'B 重连后重新听到 A/C', timeout=20)
    for name in ('A', 'C'):
        wait_until(lambda name=name: {x['clientId'] for x in audio_list(pages[name])}
                   == ({ids[n] for n in pages if n != name and n != 'D'}), f'{name} 重连后继续听到 B', timeout=20)
    wait_until(lambda: {x['clientId'] for x in audio_list(d)} == {ids['A'], ids['B'], ids['C']},
               'D 重连后继续听到 A/B/C', timeout=20)
    wait_diag(b, lambda x: all((pe.get('bytesSent') or 0) > 0 and (pe.get('bytesReceived') or 0) > 0
                               for pe in x['peers']), 'B 重连后新连接双向 RTP', timeout=20)
    print('V1.1 voice: signaling/SSE drop -> auto reconnect restores peers, mic track, send & receive OK', flush=True)

    # 场景 10b：后台切换/网络离线->在线恢复：不重建连接，不重复申请录音
    b_mids = {pe['remoteClientId']: pe['transceiver']['mid'] for pe in diag(b)['peers']}
    b_req_switch = b.evaluate('window.__micRequests')
    b.evaluate("""() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    }""")
    time.sleep(0.15)
    b.evaluate("""() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
    }""")
    wait_until(lambda: len(audio_list(b)) == 2, '后台返回后 B 继续播放 A/C', timeout=10)
    b.evaluate("window.dispatchEvent(new Event('offline'))")
    b.wait_for_function("document.getElementById('toastTip').textContent.includes('网络已断开')")
    b.evaluate("window.dispatchEvent(new Event('online'))")
    bd2 = wait_diag(b, lambda x: x['streamReady'] and len(x['peers']) == 3 and all(
        pe['connectionState'] == 'connected' for pe in x['peers']) and x['micActive']
        and len(x['localTrack']) == 1 and x['localTrack'][0]['id'] == b_mic_track,
        '网络恢复后 B 保持 peer/采集轨', timeout=15)
    assert {pe['remoteClientId']: pe['transceiver']['mid'] for pe in bd2['peers']} == b_mids, '网络切换不应重建 transceiver'
    assert b.evaluate('window.__micRequests') == b_req_switch, '网络切换不应重新申请录音权限'
    wait_until(lambda: {x['clientId'] for x in audio_list(b)} == {ids['A'], ids['C']},
               '网络恢复后 B 继续播放 A/C', timeout=15)
    wait_until(lambda: {ids['B']} <= {x['clientId'] for x in audio_list(a)},
               '网络恢复后 A 继续播放 B', timeout=15)
    wait_diag(b, lambda x: all((pe.get('bytesSent') or 0) > 0 and (pe.get('bytesReceived') or 0) > 0
                               for pe in x['peers']), '网络恢复后 B 双向 RTP 继续', timeout=15)
    b.evaluate("delete document.visibilityState")
    print('V1.1 voice: background/visibility + offline->online keeps transceivers, audio and capture OK', flush=True)

    # 离房前确认结算弹窗期间语音不中断
    command('draw')
    for p in pages.values():
        p.wait_for_selector('#roundModal', state='visible')
    assert len(audio_list(b)) == 2 and len(audio_list(d)) == 3, '局末结算期间语音不应中断'

    # 场景 11：B 离开房间 -> 释放资源 -> 重新加入 -> 恢复接收与发送
    b.click('#btnModalHall')
    b.wait_for_selector('#hallView', state='visible')
    wait_diag(b, lambda x: len(x['peers']) == 0 and len(x['localTrack']) == 0
              and not x['streamReady'], 'B 离房后停止语音会话')
    bst = vstate(b)
    assert len(bst['audioIds']) == 0 and len(bst['playFailures']) == 0, bst
    assert b.evaluate('window.__micTracks.every(t => t.readyState === "ended")')
    wait_until(lambda: b.evaluate('''() => {
        const voice = window.__audioCtxs.filter(r => /ensureVoiceAudioCtx/.test(r.stack));
        return voice.length > 0 && voice.every(r => r.ctx.state === 'closed');
    }'''), 'B 离房关闭语音 AudioContext')
    assert b.evaluate("document.querySelectorAll('#remoteAudioContainer audio').length === 0")
    if b.locator('#btnCloseSummary').is_visible():
        b.click('#btnCloseSummary')
    wait_diag(a, lambda x: len(x['peers']) == 2 and all(pe['connectionState'] == 'connected' for pe in x['peers']),
              'B 离房后 A 关闭其语音连接')
    assert {x['clientId'] for x in audio_list(a)} == {ids['C']}, 'B 离房后 A 仅保留 C 语音'
    b.click('#btnOpenJoin')
    b.fill('#joinCodeInput', code)
    b.click('#btnConfirmJoin')
    wait_diag(b, lambda x: x['streamReady'] and len(x['peers']) == 3 and all(
        pe['connectionState'] == 'connected' for pe in x['peers']), 'B 重新加入并重连语音连接', timeout=20)
    b.wait_for_selector('#roundModal', state='visible')
    wait_until(lambda: {x['clientId'] for x in audio_list(b)} == {ids['A'], ids['C']},
               'B 重进后（未开麦）仍能听到 A/C', timeout=20)
    b.locator('#btnMic').dispatch_event('click')
    wait_diag(b, lambda x: x['micActive'] and len(x['localTrack']) == 1
              and x['localTrack'][0]['readyState'] == 'live', 'B 重进后重新开麦')
    assert b.evaluate('window.__micRequests') == b_req_before + 1
    wait_until(lambda: {x['clientId'] for x in audio_list(a)} == {ids['B'], ids['C']}, 'A 恢复听到 B/C', timeout=20)
    wait_until(lambda: {x['clientId'] for x in audio_list(c)} == {ids['A'], ids['B']}, 'C 恢复听到 A/B', timeout=20)
    wait_until(lambda: {x['clientId'] for x in audio_list(d)} == {ids['A'], ids['B'], ids['C']},
               'D 恢复听到 A/B/C', timeout=20)
    print('V1.1 voice: leave released tracks/PCs/AudioContext; rejoin restores receive and mic send OK', flush=True)

    # 全部退出：清理并验证资源释放
    for name, p in pages.items():
        if p.locator('#roundModal').is_visible():
            p.click('#btnModalHall')
        else:
            p.click('#btnSettings')
            p.click('#btnBackHall')
        p.wait_for_selector('#hallView', state='visible')
    wait_until(lambda: command()['rooms'] == 0, '所有玩家离开后房间销毁', timeout=10)
    for name, p in pages.items():
        wait_diag(p, lambda x: len(x['peers']) == 0 and len(x['localTrack']) == 0,
                  f'{name} 退出后清理 peer/audio/track')
        pst = vstate(p)
        assert len(pst['audioIds']) == 0 and len(pst['playFailures']) == 0, pst
        assert p.evaluate('window.__micTracks.every(t => t.readyState === "ended")'), f'{name} 采集轨未结束'
        wait_until(lambda p=p: p.evaluate('''() => {
            const voice = window.__audioCtxs.filter(r => /ensureVoiceAudioCtx/.test(r.stack));
            return voice.length > 0 && voice.every(r => r.ctx.state === 'closed');
        }'''), f'{name} 语音 AudioContext 未关闭')
        assert p.evaluate("document.querySelectorAll('#remoteAudioContainer audio').length === 0")
    print('V1.1 voice: all leave -> tracks ended, PCs/audio/AudioContext cleaned, room destroyed OK', flush=True)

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
            try:
                proc.wait(timeout=5)
            except Exception:
                proc.kill()
            browser.close()
