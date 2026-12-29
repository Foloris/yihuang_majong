'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('自定义头像转为缓存 URL，且回放仅通过独立接口按需 gzip 拉取', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yh-bw-'));
  process.env.LEADERBOARD_FILE = path.join(dir, 'leaderboard.json');
  delete require.cache[require.resolve('../server')];
  const { server } = require('../server');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  // 1x1 transparent PNG
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  );
  const dataUrl = 'data:image/png;base64,' + pngBytes.toString('base64');

  try {
    const createRes = await fetch(`${base}/api/room/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: 'yh_bw_host_01',
        name: '房主',
        avatar: dataUrl
      })
    });
    assert.equal(createRes.status, 200);
    const created = await createRes.json();
    const avatarUrl = created.seats[0].avatar;
    assert.match(avatarUrl, /^\/api\/avatar\/[a-f0-9]{24}$/);

    const avRes = await fetch(`${base}${avatarUrl}`);
    assert.equal(avRes.status, 200);
    assert.equal(avRes.headers.get('content-type'), 'image/png');
    assert.match(String(avRes.headers.get('cache-control')), /immutable/);
    const avBuf = Buffer.from(await avRes.arrayBuffer());
    assert.deepEqual(avBuf, pngBytes);

    // 404 for unknown avatar hash
    const missingRes = await fetch(`${base}/api/avatar/000000000000000000000000`);
    assert.equal(missingRes.status, 404);

    // Open SSE briefly to mark host online, then start room and verify replay endpoint returns 409 during TURN
    const ac = new AbortController();
    const ssePromise = fetch(
      `${base}/api/room/stream?roomId=${created.roomId}&clientId=yh_bw_host_01&sessionId=${created.sessionId}`,
      { signal: ac.signal }
    ).catch(() => null);
    await new Promise(r => setTimeout(r, 80));

    const startRes = await fetch(`${base}/api/room/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roomId: created.roomId,
        clientId: 'yh_bw_host_01',
        sessionId: created.sessionId
      })
    });
    assert.equal(startRes.status, 200);

    const replayDuringPlay = await fetch(
      `${base}/api/room/replay?roomId=${created.roomId}&clientId=yh_bw_host_01&sessionId=${created.sessionId}`
    );
    assert.equal(replayDuringPlay.status, 409);

    ac.abort();
    await ssePromise;
  } finally {
    server.close();
    delete process.env.LEADERBOARD_FILE;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
