'use strict';
/**
 * 台灣16張麻將大亨 PWA 多人版伺服器（零外部相依，Node >= 18）。
 * 環境變數：PORT（預設 3000）、HOST（預設 127.0.0.1）、
 * ADMIN_PASSWORD（未設定則管理後台停用）、DATA_DIR（預設 ./data）、
 * MATCH_TIMEOUT_MS（快速配對等候上限，預設 15000；逾時電腦補位開局）、
 * MATCH_STALE_MS（配對佇列心跳逾時，預設 10000；逾時移除佇列）。
 * 本專案公開於 GitHub：程式碼內不得有任何密碼/密鑰，ADMIN_PASSWORD 只經環境變數注入。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const E = require('./lib/engine');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const MATCH_TIMEOUT_MS = Math.max(100, Number(process.env.MATCH_TIMEOUT_MS) || 15000);
const MATCH_STALE_MS = Math.max(100, Number(process.env.MATCH_STALE_MS) || 10000);
const PUBLIC_DIR = path.join(__dirname, 'public');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_FILE = path.join(DATA_DIR, 'db.json');

/* ---------- 持久化：玩家戰績 / 對局紀錄 / 事件 log ---------- */
let db = { players: {}, matches: [], events: [] };
try { db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) }; } catch {}
let saveTimer = null;
function saveDb() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, DB_FILE);
  }, 300);
}
function logEvent(type, detail) {
  db.events.push({ at: new Date().toISOString(), type, detail });
  if (db.events.length > 1000) db.events.splice(0, db.events.length - 1000);
  saveDb();
}
function playerStats(id, name) {
  if (!db.players[id]) db.players[id] = {
    id, name, games: 0, wins: 0, zimo: 0, dealIns: 0, net: 0,
    firstSeen: new Date().toISOString(), lastSeen: new Date().toISOString(),
  };
  if (name) db.players[id].name = name;
  db.players[id].lastSeen = new Date().toISOString();
  return db.players[id];
}

/* ---------- 房間 ---------- */
const rooms = new Map(); // code -> room
const CHARACTERS = ['阿海', '小森', '阿珍', '阿鐵'];
function roomCode() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let code;
  do { code = Array.from({ length: 6 }, () => chars[crypto.randomInt(chars.length)]).join(''); }
  while (rooms.has(code));
  return code;
}
function newPlayer(name, character) {
  return {
    id: crypto.randomUUID(), token: crypto.randomBytes(24).toString('hex'),
    name: String(name || '玩家').slice(0, 6) || '玩家',
    character: Math.min(3, Math.max(0, Number(character) || 0)),
    isAI: false, lastSeen: Date.now(),
  };
}
function makeRoom(body, players) {
  const playerCount = [2, 3, 4].includes(Number(body.playerCount)) ? Number(body.playerCount) : 4;
  const room = {
    code: roomCode(), createdAt: Date.now(),
    playerCount,
    base: clampInt(body.base, 10, 1000, 100),
    tai: clampInt(body.tai, 5, 500, 20),
    rounds: [1, 2, 4].includes(Number(body.rounds)) ? Number(body.rounds) : 1,
    seats: Array(playerCount).fill(null),
    hostId: null, game: null, status: 'lobby', // lobby | playing | finished
    aiTimer: null, claimTimer: null, recordedHand: 0,
  };
  players.forEach((p, i) => { room.seats[i] = p; });
  room.hostId = players[0].id;
  rooms.set(room.code, room);
  return room;
}
function createRoom(body) {
  const p = newPlayer(body.name, body.character);
  const room = makeRoom(body, [p]);
  playerStats(p.id, p.name); saveDb();
  logEvent('room_create', `${p.name} 建立 ${room.playerCount} 人房間 ${room.code}（底${room.base} 台${room.tai} ${room.rounds}圈）`);
  return { room, player: p, seat: 0 };
}
function clampInt(v, min, max, dflt) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
}
function findSeat(room, playerId, token) {
  const i = room.seats.findIndex(s => s && s.id === playerId && s.token === token);
  return i;
}
function startGame(room) {
  // 空位補 AI
  for (let i = 0; i < room.playerCount; i++) {
    if (!room.seats[i]) {
      room.seats[i] = {
        id: 'ai-' + room.code + '-' + i, token: '', isAI: true,
        name: CHARACTERS[(i + 1) % 4] + '（電腦）',
        character: (i + 1) % 4, lastSeen: Date.now(),
      };
    }
  }
  room.game = E.createGame({
    playerCount: room.playerCount, base: room.base, tai: room.tai, rounds: room.rounds,
    players: room.seats.map(s => ({ name: s.name, isAI: s.isAI, character: s.character })),
  });
  room.status = 'playing';
  room.recordedHand = 0;
  E.startHand(room.game);
  logEvent('game_start', `房間 ${room.code} 開局：${room.seats.map(s => s.name).join('、')}`);
  afterAction(room);
}
function recordHandIfEnded(room) {
  const g = room.game;
  if (!g || !g.result || room.recordedHand === g.handNumber) return;
  if (g.phase !== 'handEnd' && g.phase !== 'matchEnd') return;
  room.recordedHand = g.handNumber;
  const r = g.result;
  db.matches.push({
    at: new Date().toISOString(), room: room.code, playerCount: room.playerCount,
    hand: g.handNumber, type: r.type, multiWin: r.multiWin || null,
    winners: (r.winners || []).map(w => ({ name: w.name, tai: w.tai, amount: w.amount, selfDraw: w.selfDraw })),
    discarder: r.discarder != null ? room.seats[r.discarder].name : null,
    deltas: r.deltas, players: room.seats.map(s => s.name),
  });
  if (db.matches.length > 500) db.matches.splice(0, db.matches.length - 500);
  room.seats.forEach((s, i) => {
    if (s.isAI) return;
    const st = playerStats(s.id, s.name);
    st.games++;
    st.net += r.deltas[i] || 0;
    if ((r.winners || []).some(w => w.seat === i)) {
      st.wins++;
      if (r.winners.find(w => w.seat === i).selfDraw) st.zimo++;
    }
    if (r.discarder === i && r.type === 'win') st.dealIns++;
  });
  logEvent('hand_end', `房間 ${room.code} 第${g.handNumber}局：` +
    (r.type === 'draw' ? '流局' : (r.winners || []).map(w => `${w.name} 胡 ${w.tai}台`).join('、') +
      (r.multiWin ? `（${r.multiWin}）` : '')));
  if (g.phase === 'matchEnd') room.status = 'finished';
  saveDb();
}
/** 每次動作後：記錄結算、排程 AI 與宣告逾時。 */
function afterAction(room) {
  recordHandIfEnded(room);
  const g = room.game;
  clearTimeout(room.aiTimer); clearTimeout(room.claimTimer);
  if (!g) return;
  if (g.phase === 'claim') {
    const wait = Math.max(500, (g.claim.deadline || Date.now() + 12000) - Date.now());
    room.claimTimer = setTimeout(() => { E.forceResolveClaim(g); afterAction(room); }, wait);
    return;
  }
  if (g.phase === 'playing' && g.players[g.turn].isAI) {
    room.aiTimer = setTimeout(() => { E.aiStep(g); afterAction(room); }, 750);
  }
}
/** 傳給某位玩家的狀態（隱藏他人手牌）。 */
function roomView(room, seat) {
  const g = room.game;
  const view = {
    code: room.code, status: room.status, playerCount: room.playerCount,
    base: room.base, tai: room.tai, rounds: room.rounds,
    hostSeat: room.seats.findIndex(s => s && s.id === room.hostId),
    mySeat: seat,
    seats: room.seats.map((s, i) => s ? {
      name: s.name, character: s.character, isAI: s.isAI,
      online: s.isAI || Date.now() - s.lastSeen < 15000,
      score: g ? g.players[i].score : 0,
    } : null),
    game: null,
  };
  if (g) {
    view.game = {
      phase: g.phase, dealer: g.dealer, streak: g.streak,
      roundWind: g.roundWind, handNumber: g.handNumber,
      turn: g.turn, wallLeft: E.wallLeft(g),
      lastDiscard: g.lastDiscard, result: g.result,
      events: g.events.slice(-15),
      seats: g.seats.map((s, i) => ({
        handCount: s.hand.length,
        hand: i === seat ? s.hand.slice().sort((a, b) => a - b) : null,
        melds: s.melds, flowers: s.flowers, discards: s.discards,
        seatWind: E.seatWindOf(g, i),
      })),
      myLastDrawn: g.turn === seat ? g.lastDrawn : null,
      mySelfOptions: seat >= 0 ? E.selfOptions(g, seat) : null,
      myClaimOptions: (g.phase === 'claim' && seat >= 0 && g.claim.options[seat] &&
        !g.claim.responses[seat]) ? g.claim.options[seat] : null,
      claimTile: g.phase === 'claim' ? g.claim.tile : null,
      claimFrom: g.phase === 'claim' ? g.claim.from : null,
      claimKind: g.phase === 'claim' ? g.claim.kind : null,
    };
  }
  return view;
}

/* ---------- 快速配對 ----------
 * 依人數分佇列（2/3/4）。湊滿真人立即開桌；最久等候者超過
 * MATCH_TIMEOUT_MS（預設 15 秒）仍未湊滿，電腦補位開局。
 * 桌的圈數/底/台採該桌最早加入者的設定。
 * 防重複：同一 playerId+token 重複 join 回傳同一佇列位置，不重複排隊；
 * 已配對者重複 join 回傳已配對的房間，永遠不會進到兩桌。
 * 心跳：status 輪詢更新 lastSeen；超過 MATCH_STALE_MS 未心跳視為離開並移除。
 * Node 單執行緒同步處理佇列增刪與開桌，join/計時器不會競態重複開桌。
 */
const matchQueues = { 2: [], 3: [], 4: [] }; // playerCount -> entry[]
const matchEntries = new Map(); // playerId -> entry（waiting/matched/cancelled/expired）
function matchView(entry) {
  return {
    status: entry.status, playerCount: entry.playerCount,
    playerId: entry.player.id, token: entry.player.token,
    queueCount: matchQueues[entry.playerCount].filter(e => e.status === 'waiting').length,
    waitedMs: Date.now() - entry.joinedAt, timeoutMs: MATCH_TIMEOUT_MS,
    code: entry.code || null, seat: entry.seat != null ? entry.seat : null,
  };
}
function removeFromQueue(entry) {
  const q = matchQueues[entry.playerCount];
  const i = q.indexOf(entry);
  if (i >= 0) q.splice(i, 1);
}
function formMatchTable(entries) {
  // entries 皆為 waiting 且同人數模式；同步標記 matched 並移出佇列後開桌
  const first = entries[0];
  const room = makeRoom(
    { playerCount: first.playerCount, rounds: first.rounds, base: first.base, tai: first.tai },
    entries.map(e => e.player));
  entries.forEach((e, i) => {
    e.status = 'matched'; e.code = room.code; e.seat = i;
    removeFromQueue(e);
  });
  const humans = entries.length, ais = room.playerCount - humans;
  logEvent('match_matched',
    `快速配對 ${room.playerCount} 人桌 ${room.code} 開局：真人 ${humans} 位` +
    (ais ? `＋電腦 ${ais} 位補位` : '') +
    `（${entries.map(e => e.player.name).join('、')}；底${room.base} 台${room.tai} ${room.rounds}圈）`);
  startGame(room);
  return room;
}
function tryMatchmaking(now = Date.now()) {
  for (const pc of [2, 3, 4]) {
    // 移除心跳逾時的等候者
    for (const e of [...matchQueues[pc]]) {
      if (e.status === 'waiting' && now - e.lastSeen > MATCH_STALE_MS) {
        e.status = 'expired';
        removeFromQueue(e);
        logEvent('match_expired', `${e.player.name} 配對等候心跳逾時，移出 ${pc} 人佇列`);
      }
    }
    // 湊滿真人：依加入順序逐桌開
    while (matchQueues[pc].length >= pc)
      formMatchTable(matchQueues[pc].slice(0, pc));
    // 最久等候者逾時：現有等候者全上桌，電腦補位
    const q = matchQueues[pc];
    if (q.length && now - q[0].joinedAt >= MATCH_TIMEOUT_MS)
      formMatchTable(q.slice());
  }
  // 清掉太舊的已結束 entry（保留 10 分鐘供 status 查詢配對結果）
  for (const [id, e] of matchEntries)
    if (e.status !== 'waiting' && now - e.joinedAt > 10 * 60 * 1000)
      matchEntries.delete(id);
}
const matchTimer = setInterval(() => tryMatchmaking(), 250);
matchTimer.unref();
function joinMatchmaking(body) {
  // 同一身分重複 join：回傳既有狀態，不重複排隊、不進第二桌
  if (body.playerId && body.token) {
    const existing = matchEntries.get(body.playerId);
    if (existing && existing.player.token === body.token &&
        (existing.status === 'waiting' || existing.status === 'matched')) {
      existing.lastSeen = Date.now();
      existing.player.lastSeen = Date.now();
      return matchView(existing);
    }
    // 已在某個房間座位上（例如房間代碼流程）：不另開配對桌
    for (const room of rooms.values())
      if (findSeat(room, body.playerId, body.token) >= 0 && room.status !== 'finished')
        return { status: 'in_room', code: room.code,
                 seat: findSeat(room, body.playerId, body.token),
                 playerId: body.playerId, token: body.token };
  }
  const playerCount = [2, 3, 4].includes(Number(body.playerCount)) ? Number(body.playerCount) : 4;
  const player = newPlayer(body.name, body.character);
  const entry = {
    player, playerCount,
    rounds: [1, 2, 4].includes(Number(body.rounds)) ? Number(body.rounds) : 1,
    base: clampInt(body.base, 10, 1000, 100),
    tai: clampInt(body.tai, 5, 500, 20),
    joinedAt: Date.now(), lastSeen: Date.now(),
    status: 'waiting', code: null, seat: null,
  };
  matchEntries.set(player.id, entry);
  matchQueues[playerCount].push(entry);
  playerStats(player.id, player.name); saveDb();
  logEvent('match_join',
    `${player.name} 加入快速配對 ${playerCount} 人佇列（目前 ${matchQueues[playerCount].length} 人等候）`);
  tryMatchmaking();
  return matchView(entry);
}
function matchEntryOf(playerId, token) {
  const e = matchEntries.get(playerId);
  return e && e.player.token === token ? e : null;
}

/* ---------- HTTP ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
const adminSessions = new Set();
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 65536) reject(new Error('too large')); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('bad json')); } });
  });
}
function isAdmin(req) {
  const cookie = req.headers.cookie || '';
  const m = cookie.match(/admin_session=([a-f0-9]+)/);
  return m && adminSessions.has(m[1]);
}
function adminData() {
  const now = Date.now();
  const online = [];
  for (const room of rooms.values())
    room.seats.forEach((s, i) => {
      if (s && !s.isAI && now - s.lastSeen < 15000)
        online.push({ name: s.name, room: room.code, seat: i });
    });
  const queueWaiting = [2, 3, 4].flatMap(pc =>
    matchQueues[pc].filter(e => e.status === 'waiting').map(e => ({
      name: e.player.name, playerCount: pc,
      waitedSec: Math.round((now - e.joinedAt) / 1000),
    })));
  return {
    online,
    matchmaking: {
      queues: { 2: queueWaiting.filter(w => w.playerCount === 2).length,
                3: queueWaiting.filter(w => w.playerCount === 3).length,
                4: queueWaiting.filter(w => w.playerCount === 4).length },
      waiting: queueWaiting,
      timeoutMs: MATCH_TIMEOUT_MS,
    },
    rooms: [...rooms.values()].map(r => ({
      code: r.code, playerCount: r.playerCount, status: r.status,
      base: r.base, tai: r.tai, rounds: r.rounds,
      players: r.seats.map(s => s ? s.name : null),
      hand: r.game ? r.game.handNumber : 0,
      scores: r.game ? r.game.players.map(p => p.score) : [],
      createdAt: new Date(r.createdAt).toISOString(),
    })),
    players: Object.values(db.players).sort((a, b) => b.net - a.net),
    matches: db.matches.slice(-50).reverse(),
    events: db.events.slice(-100).reverse(),
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    /* ----- API ----- */
    if (p === '/api/rooms' && req.method === 'POST') {
      const { room, player, seat } = createRoom(await readBody(req));
      return sendJson(res, 200, { code: room.code, playerId: player.id, token: player.token, seat });
    }
    if (p === '/api/matchmaking/join' && req.method === 'POST') {
      return sendJson(res, 200, joinMatchmaking(await readBody(req)));
    }
    if (p === '/api/matchmaking/status' && req.method === 'GET') {
      const entry = matchEntryOf(url.searchParams.get('playerId'), url.searchParams.get('token'));
      if (!entry) return sendJson(res, 404, { error: '配對紀錄不存在，請重新配對' });
      entry.lastSeen = Date.now(); // 心跳
      entry.player.lastSeen = Date.now();
      tryMatchmaking();
      return sendJson(res, 200, matchView(entry));
    }
    if (p === '/api/matchmaking/cancel' && req.method === 'POST') {
      const body = await readBody(req);
      const entry = matchEntryOf(body.playerId, body.token);
      if (!entry) return sendJson(res, 404, { error: '配對紀錄不存在' });
      if (entry.status === 'matched')
        return sendJson(res, 409, { error: '已經配對成功，無法取消', ...matchView(entry) });
      if (entry.status === 'waiting') {
        entry.status = 'cancelled';
        removeFromQueue(entry);
        logEvent('match_cancel', `${entry.player.name} 取消快速配對（${entry.playerCount} 人佇列）`);
      }
      return sendJson(res, 200, matchView(entry));
    }
    const roomMatch = p.match(/^\/api\/rooms\/([A-Z0-9]{6})(\/.*)?$/);
    if (roomMatch) {
      const room = rooms.get(roomMatch[1]);
      if (!room) return sendJson(res, 404, { error: '找不到這個房間代碼' });
      const sub = roomMatch[2] || '';
      if (sub === '/join' && req.method === 'POST') {
        const body = await readBody(req);
        if (room.status !== 'lobby') return sendJson(res, 409, { error: '這一局已經開始了' });
        const seat = room.seats.findIndex(s => !s);
        if (seat < 0) return sendJson(res, 409, { error: '房間已滿' });
        const player = newPlayer(body.name, body.character);
        room.seats[seat] = player;
        playerStats(player.id, player.name); saveDb();
        logEvent('room_join', `${player.name} 加入房間 ${room.code}`);
        return sendJson(res, 200, { code: room.code, playerId: player.id, token: player.token, seat });
      }
      if (sub === '/state' && req.method === 'GET') {
        const seat = findSeat(room, url.searchParams.get('playerId'), url.searchParams.get('token'));
        if (seat < 0) return sendJson(res, 403, { error: '身分驗證失敗，請重新加入房間' });
        room.seats[seat].lastSeen = Date.now();
        return sendJson(res, 200, roomView(room, seat));
      }
      if (sub === '/action' && req.method === 'POST') {
        const body = await readBody(req);
        const seat = findSeat(room, body.playerId, body.token);
        if (seat < 0) return sendJson(res, 403, { error: '身分驗證失敗' });
        room.seats[seat].lastSeen = Date.now();
        const g = room.game;
        let r = { ok: true };
        if (body.type === 'start') {
          if (room.seats[seat].id !== room.hostId) r = { error: '只有房主可以開始' };
          else if (room.status === 'lobby' || room.status === 'finished') startGame(room);
          else r = { error: '遊戲進行中' };
        } else if (!g) r = { error: '遊戲尚未開始' };
        else if (body.type === 'discard') r = E.applyDiscard(g, seat, Number(body.tile));
        else if (body.type === 'claim') r = E.applyClaimResponse(g, seat,
          { action: body.action, tiles: body.tiles });
        else if (body.type === 'self') r = E.applySelfAction(g, seat, body.action, Number(body.tile));
        else if (body.type === 'nextHand') {
          if (room.seats[seat].id !== room.hostId) r = { error: '只有房主可以開下一局' };
          else if (g.phase === 'handEnd') E.startHand(g);
          else if (g.phase === 'matchEnd') startGame(room);
          else r = { error: '本局尚未結束' };
        } else r = { error: '未知動作' };
        if (r.error) return sendJson(res, 400, r);
        afterAction(room);
        return sendJson(res, 200, roomView(room, seat));
      }
      return sendJson(res, 404, { error: 'not found' });
    }
    /* ----- 管理後台 ----- */
    if (p === '/admin' || p.startsWith('/api/admin/')) {
      if (!ADMIN_PASSWORD) {
        if (p === '/admin') {
          res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end('<meta charset="utf-8"><h1>管理後台未啟用</h1><p>請設定環境變數 ADMIN_PASSWORD 後重新啟動伺服器。</p>');
        }
        return sendJson(res, 503, { error: '管理後台未啟用：未設定 ADMIN_PASSWORD' });
      }
      if (p === '/api/admin/login' && req.method === 'POST') {
        const body = await readBody(req);
        const ok = typeof body.password === 'string' &&
          crypto.timingSafeEqual(
            crypto.createHash('sha256').update(body.password).digest(),
            crypto.createHash('sha256').update(ADMIN_PASSWORD).digest());
        if (!ok) return sendJson(res, 401, { error: '密碼錯誤' });
        const sid = crypto.randomBytes(24).toString('hex');
        adminSessions.add(sid);
        res.setHeader('Set-Cookie', `admin_session=${sid}; HttpOnly; Path=/; SameSite=Strict; Max-Age=86400`);
        return sendJson(res, 200, { ok: true });
      }
      if (p === '/admin') return serveFile(res, path.join(PUBLIC_DIR, 'admin.html'));
      if (!isAdmin(req)) return sendJson(res, 401, { error: '請先登入管理後台' });
      if (p === '/api/admin/data') return sendJson(res, 200, adminData());
      if (p === '/api/admin/export.json') {
        res.setHeader('Content-Disposition', 'attachment; filename="mahjong-export.json"');
        return sendJson(res, 200, { players: db.players, matches: db.matches, events: db.events });
      }
      if (p === '/api/admin/export.csv') {
        const rows = [['id', 'name', 'games', 'wins', 'zimo', 'dealIns', 'net', 'lastSeen']];
        for (const pl of Object.values(db.players))
          rows.push([pl.id, pl.name, pl.games, pl.wins, pl.zimo, pl.dealIns, pl.net, pl.lastSeen]);
        const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="mahjong-players.csv"' });
        return res.end('﻿' + csv);
      }
      return sendJson(res, 404, { error: 'not found' });
    }
    /* ----- 靜態檔案 ----- */
    if (req.method === 'GET') {
      const file = p === '/' ? 'index.html' : p.slice(1);
      const full = path.join(PUBLIC_DIR, path.normalize(file));
      if (full.startsWith(PUBLIC_DIR) && fs.existsSync(full) && fs.statSync(full).isFile())
        return serveFile(res, full);
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404');
  } catch (err) {
    sendJson(res, 500, { error: '伺服器錯誤' });
  }
});
function serveFile(res, full) {
  const ext = path.extname(full);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600' });
  fs.createReadStream(full).pipe(res);
}
// 清理超過 6 小時沒活動的房間
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    const last = Math.max(...room.seats.filter(Boolean).map(s => s.lastSeen), room.createdAt);
    if (now - last > 6 * 3600 * 1000) rooms.delete(code);
  }
}, 600000).unref();

if (require.main === module) {
  server.listen(PORT, HOST, () =>
    console.log(`台灣16張麻將大亨 PWA：http://${HOST}:${PORT}（管理後台 ${ADMIN_PASSWORD ? '已啟用' : '未啟用，未設定 ADMIN_PASSWORD'}）`));
}
module.exports = { server };
