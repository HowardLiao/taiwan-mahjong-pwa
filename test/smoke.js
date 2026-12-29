'use strict';
/** localhost smoke test：首頁/manifest/sw、admin 停用與啟用、建房/加入/開局/隱藏手牌/打牌、
 * 快速配對（加入/重複加入防護/取消/逾時電腦補位/湊滿真人/心跳逾時移除）。 */
const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

async function waitUp(port) {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/`); if (r.ok) return; } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}
async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mahjong-test-'));
  // 1) 未設 ADMIN_PASSWORD：後台停用
  let proc = spawn('node', ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: '3211', HOST: '127.0.0.1', DATA_DIR: dataDir, ADMIN_PASSWORD: '' },
    stdio: 'ignore',
  });
  try {
    await waitUp(3211);
    const home = await (await fetch('http://127.0.0.1:3211/')).text();
    assert.ok(home.includes('台灣16張麻將大亨'), '首頁標題');
    const manifest = await (await fetch('http://127.0.0.1:3211/manifest.webmanifest')).json();
    assert.strictEqual(manifest.display, 'standalone');
    assert.ok(manifest.icons.length >= 2);
    const sw = await (await fetch('http://127.0.0.1:3211/sw.js')).text();
    assert.ok(sw.includes('mahjong-pwa'), 'service worker');
    const admin = await fetch('http://127.0.0.1:3211/admin');
    assert.strictEqual(admin.status, 503, '未設密碼後台應停用');
    assert.ok((await admin.text()).includes('ADMIN_PASSWORD'));
    console.log('smoke 1: 首頁/manifest/sw 正常，未設密碼後台停用 (503)');
  } finally { proc.kill(); }

  // 2) 設定 ADMIN_PASSWORD：登入、建房、加入、開局、隱藏手牌
  proc = spawn('node', ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: '3212', HOST: '127.0.0.1', DATA_DIR: dataDir, ADMIN_PASSWORD: 'test-pw' },
    stdio: 'ignore',
  });
  try {
    await waitUp(3212);
    const base = 'http://127.0.0.1:3212';
    const post = async (p, body, headers = {}) => {
      const r = await fetch(base + p, { method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body) });
      return { status: r.status, data: await r.json().catch(() => ({})), headers: r.headers };
    };
    // 後台未登入拒絕、錯誤密碼拒絕、正確密碼可看資料
    assert.strictEqual((await fetch(base + '/api/admin/data')).status, 401);
    assert.strictEqual((await post('/api/admin/login', { password: 'wrong' })).status, 401);
    const login = await post('/api/admin/login', { password: 'test-pw' });
    assert.strictEqual(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const adminData = await (await fetch(base + '/api/admin/data', { headers: { Cookie: cookie } })).json();
    assert.ok(Array.isArray(adminData.rooms) && Array.isArray(adminData.players));
    // 建房（3人）+ 第二位玩家加入 + 房主開局（空位 AI 補）
    const room = (await post('/api/rooms', { name: '玩家甲', character: 0, playerCount: 3, base: 100, tai: 20, rounds: 1 })).data;
    assert.ok(room.code && room.token);
    const guest = (await post(`/api/rooms/${room.code}/join`, { name: '朋友', character: 2 })).data;
    assert.strictEqual(guest.seat, 1);
    let state = (await post(`/api/rooms/${room.code}/action`,
      { type: 'start', playerId: room.playerId, token: room.token })).data;
    assert.strictEqual(state.status, 'playing');
    assert.strictEqual(state.seats.length, 3);
    assert.ok(state.seats[2].isAI, '空位應由 AI 補齊');
    // 隱藏手牌：自己看得到、別人 hand 為 null
    assert.ok(Array.isArray(state.game.seats[0].hand));
    assert.strictEqual(state.game.seats[1].hand, null);
    assert.strictEqual(state.game.seats[2].hand, null);
    assert.ok(state.game.seats[1].handCount >= 16);
    // 房主是莊家先打一張
    const tile = state.game.seats[0].hand[0];
    state = (await post(`/api/rooms/${room.code}/action`,
      { type: 'discard', tile, playerId: room.playerId, token: room.token })).data;
    assert.ok(state.game, '打牌後應回傳狀態');
    // 偽造 token 被拒
    const forged = await fetch(`${base}/api/rooms/${room.code}/state?playerId=${room.playerId}&token=forged`);
    assert.strictEqual(forged.status, 403);
    // 後台看得到房間與玩家
    const after = await (await fetch(base + '/api/admin/data', { headers: { Cookie: cookie } })).json();
    assert.strictEqual(after.rooms.length, 1);
    assert.ok(after.players.some(p => p.name === '玩家甲'));
    assert.ok(after.events.length > 0);
    const csv = await (await fetch(base + '/api/admin/export.csv', { headers: { Cookie: cookie } })).text();
    assert.ok(csv.includes('玩家甲'), 'CSV 匯出');
    console.log('smoke 2: 後台登入/建房/加入/AI補位/隱藏手牌/打牌/匯出 正常');
  } finally { proc.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); }
  // 3) 快速配對：短逾時（700ms）驗證取消/重複加入/逾時補位/湊滿真人
  const dataDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'mahjong-test-mm-'));
  proc = spawn('node', ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: '3213', HOST: '127.0.0.1', DATA_DIR: dataDir2,
           ADMIN_PASSWORD: 'test-pw', MATCH_TIMEOUT_MS: '700', MATCH_STALE_MS: '4000' },
    stdio: 'ignore',
  });
  try {
    await waitUp(3213);
    const base = 'http://127.0.0.1:3213';
    const post = async (p, body, headers = {}) => {
      const r = await fetch(base + p, { method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body) });
      return { status: r.status, data: await r.json().catch(() => ({})), headers: r.headers };
    };
    const status = async e => (await fetch(
      `${base}/api/matchmaking/status?playerId=${e.playerId}&token=${e.token}`)).json();
    const waitMatched = async e => {
      for (let i = 0; i < 40; i++) {
        const s = await status(e);
        if (s.status === 'matched') return s;
        await new Promise(r => setTimeout(r, 150));
      }
      throw new Error('matchmaking did not match in time');
    };
    // 加入 4 人佇列 + 同身分重複加入不重複排隊 + 取消
    const a = (await post('/api/matchmaking/join',
      { name: '配對甲', character: 0, playerCount: 4, rounds: 1, base: 100, tai: 20 })).data;
    assert.strictEqual(a.status, 'waiting');
    assert.strictEqual(a.queueCount, 1);
    const dup = (await post('/api/matchmaking/join',
      { name: '配對甲', character: 0, playerCount: 4, playerId: a.playerId, token: a.token })).data;
    assert.strictEqual(dup.status, 'waiting');
    assert.strictEqual(dup.playerId, a.playerId, '重複加入應回同一身分');
    assert.strictEqual(dup.queueCount, 1, '重複加入不應增加佇列人數');
    const cancelled = (await post('/api/matchmaking/cancel',
      { playerId: a.playerId, token: a.token })).data;
    assert.strictEqual(cancelled.status, 'cancelled');
    assert.strictEqual(cancelled.queueCount, 0);
    // 逾時電腦補位：單人加入 3 人佇列，等候逾時後開桌（2 位 AI）
    const solo = (await post('/api/matchmaking/join',
      { name: '單人', character: 1, playerCount: 3, rounds: 1, base: 100, tai: 20 })).data;
    assert.strictEqual(solo.status, 'waiting');
    const soloMatched = await waitMatched(solo);
    assert.ok(soloMatched.code && soloMatched.seat === 0);
    const soloState = await (await fetch(
      `${base}/api/rooms/${soloMatched.code}/state?playerId=${solo.playerId}&token=${solo.token}`)).json();
    assert.strictEqual(soloState.status, 'playing');
    assert.strictEqual(soloState.seats.length, 3);
    assert.ok(soloState.seats[1].isAI && soloState.seats[2].isAI, '逾時應由電腦補位');
    assert.ok(Array.isArray(soloState.game.seats[0].hand));
    assert.strictEqual(soloState.game.seats[1].hand, null, '配對桌仍隱藏他人手牌');
    // 已配對者重複 join：回同一桌，不進第二桌
    const again = (await post('/api/matchmaking/join',
      { name: '單人', character: 1, playerCount: 3, playerId: solo.playerId, token: solo.token })).data;
    assert.strictEqual(again.status, 'matched');
    assert.strictEqual(again.code, soloMatched.code);
    // 湊滿真人：2 人模式兩位真人立即同桌、無 AI
    const p1 = (await post('/api/matchmaking/join',
      { name: '真人一', character: 2, playerCount: 2, rounds: 1, base: 100, tai: 20 })).data;
    assert.strictEqual(p1.status, 'waiting');
    const p2 = (await post('/api/matchmaking/join',
      { name: '真人二', character: 3, playerCount: 2, rounds: 1, base: 100, tai: 20 })).data;
    assert.strictEqual(p2.status, 'matched', '湊滿真人應立即開桌');
    const p1Matched = await waitMatched(p1);
    assert.strictEqual(p1Matched.code, p2.code, '兩位真人應在同一桌');
    assert.notStrictEqual(p1Matched.seat, p2.seat);
    const p2State = await (await fetch(
      `${base}/api/rooms/${p2.code}/state?playerId=${p2.playerId}&token=${p2.token}`)).json();
    assert.strictEqual(p2State.status, 'playing');
    assert.ok(!p2State.seats[0].isAI && !p2State.seats[1].isAI, '湊滿真人不應有 AI');
    // 後台：配對佇列計數與事件 log
    const login = await post('/api/admin/login', { password: 'test-pw' });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const adminData = await (await fetch(base + '/api/admin/data', { headers: { Cookie: cookie } })).json();
    assert.ok(adminData.matchmaking && adminData.matchmaking.queues, '後台應有配對佇列');
    assert.strictEqual(adminData.matchmaking.waiting.length, 0);
    const types = adminData.events.map(e => e.type);
    for (const t of ['match_join', 'match_cancel', 'match_matched'])
      assert.ok(types.includes(t), `事件 log 應含 ${t}`);
    console.log('smoke 3: 快速配對加入/重複防護/取消/逾時補位/湊滿真人/後台佇列 正常');
  } finally { proc.kill(); }

  // 4) 配對心跳逾時：加入後不再輪詢，佇列應自動移除（不開桌）
  proc = spawn('node', ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: '3214', HOST: '127.0.0.1', DATA_DIR: dataDir2,
           ADMIN_PASSWORD: '', MATCH_TIMEOUT_MS: '60000', MATCH_STALE_MS: '300' },
    stdio: 'ignore',
  });
  try {
    await waitUp(3214);
    const base = 'http://127.0.0.1:3214';
    const joined = await (await fetch(base + '/api/matchmaking/join', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '斷線者', character: 0, playerCount: 4 }),
    })).json();
    assert.strictEqual(joined.status, 'waiting');
    await new Promise(r => setTimeout(r, 900)); // 不送心跳，等待 stale 移除
    const s = await (await fetch(
      `${base}/api/matchmaking/status?playerId=${joined.playerId}&token=${joined.token}`)).json();
    assert.strictEqual(s.status, 'expired', '心跳逾時應移出佇列');
    assert.strictEqual(s.queueCount, 0);
    console.log('smoke 4: 配對心跳逾時自動移除 正常');
  } finally { proc.kill(); fs.rmSync(dataDir2, { recursive: true, force: true }); }
  console.log('ALL SMOKE TESTS PASSED');
}
main().catch(e => { console.error(e); process.exit(1); });
