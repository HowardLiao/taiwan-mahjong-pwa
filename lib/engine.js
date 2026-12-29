'use strict';
/**
 * 台灣16張麻將引擎（伺服器權威）。
 * 牌型編碼：0-8 一至九萬，9-17 一至九筒，18-26 一至九條，
 * 27-30 東南西北，31-33 中發白，34-41 春夏秋冬梅蘭竹菊（花牌）。
 * 4人 144 張；3人拿掉二萬至八萬共 116 張（保留一萬、九萬、北風）；
 * 2人拿掉二萬至八萬＋二筒至八筒共 88 張（與 Muse 空間版 v1.2.0 一致）。
 */
const FLOWER0 = 34;
const TILE_NAMES = (() => {
  const n = [];
  const num = '一二三四五六七八九';
  for (const s of ['萬', '筒', '條']) for (let i = 0; i < 9; i++) n.push(num[i] + s);
  n.push('東風', '南風', '西風', '北風', '紅中', '青發', '白板');
  n.push('春', '夏', '秋', '冬', '梅', '蘭', '竹', '菊');
  return n;
})();

function deckFor(playerCount) {
  const deck = [];
  for (let t = 0; t < 34; t++) {
    if (playerCount < 4 && t >= 1 && t <= 7) continue; // 二萬..八萬
    if (playerCount === 2 && t >= 10 && t <= 16) continue; // 二筒..八筒
    for (let i = 0; i < 4; i++) deck.push(t);
  }
  for (let t = FLOWER0; t < FLOWER0 + 8; t++) deck.push(t);
  return deck;
}
function shuffle(a, rng) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function countsOf(tiles) {
  const c = new Array(34).fill(0);
  for (const t of tiles) if (t < 34) c[t]++;
  return c;
}
const isSuit = t => t < 27;
const suitOf = t => Math.floor(t / 9);
const rankOf = t => t % 9;

/** 回傳所有分解方式：[{pair, sets:[{kind:'seq'|'trip', tile}]}]，hand 為 counts(34)。 */
function decompositions(counts, meldCount) {
  const needSets = 5 - meldCount;
  const out = [];
  const c = counts.slice();
  function rec(sets) {
    if (sets.length === needSets) {
      if (c.every(v => v === 0)) out.push(sets.slice());
      return;
    }
    let t = 0;
    while (t < 34 && c[t] === 0) t++;
    if (t >= 34) return;
    if (c[t] >= 3) {
      c[t] -= 3; sets.push({ kind: 'trip', tile: t });
      rec(sets); sets.pop(); c[t] += 3;
    }
    if (isSuit(t) && rankOf(t) <= 6 && c[t + 1] > 0 && c[t + 2] > 0) {
      c[t]--; c[t + 1]--; c[t + 2]--;
      sets.push({ kind: 'seq', tile: t });
      rec(sets); sets.pop(); c[t]++; c[t + 1]++; c[t + 2]++;
    }
  }
  for (let p = 0; p < 34; p++) {
    if (c[p] >= 2) {
      c[p] -= 2;
      const before = out.length;
      rec([]);
      for (let i = before; i < out.length; i++) out[i] = { pair: p, sets: out[i] };
      c[p] += 2;
    }
  }
  return out.filter(d => d && d.sets);
}
function isWinningHand(handTiles, meldCount) {
  return decompositions(countsOf(handTiles), meldCount).length > 0;
}

/**
 * 計台。ctx: {seat, dealer, streak, seatWind, flowers[], melds[], handTiles(17張含胡牌),
 *  winTile, selfDraw, discardWinFrom, flags:{tianHu,diHu,haiDi,gangShang,qiangGang,baXian,qiQiang}}
 * 回傳 {tai, items:[{name,tai}]} 取最高台分解。
 */
function scoreWin(ctx) {
  const items = [];
  const add = (name, tai) => { if (tai) items.push({ name, tai }); };
  const melds = ctx.melds;
  const exposed = melds.filter(m => !m.concealed);
  const menqing = exposed.length === 0;
  if (ctx.flags.baXian) { add('八仙過海', 8); }
  if (ctx.flags.qiQiang) { add('七搶一', 8); }
  if (ctx.seat === ctx.dealer) {
    add('莊家', 1);
    if (ctx.streak > 0) add(`連莊${ctx.streak}拉${ctx.streak}`, ctx.streak * 2);
  }
  if (menqing && ctx.selfDraw && !ctx.flags.baXian && !ctx.flags.qiQiang) add('門清自摸', 3);
  else {
    if (ctx.selfDraw) add('自摸', 1);
    if (menqing && !ctx.flags.baXian && !ctx.flags.qiQiang) add('門清', 1);
  }
  if (!ctx.selfDraw && melds.length === 4 && exposed.length === 4) add('全求人', 2);
  if (ctx.flags.tianHu) add('天胡', 24);
  if (ctx.flags.diHu) add('地胡', 16);
  if (ctx.flags.haiDi) add('海底撈月', 1);
  if (ctx.flags.gangShang) add('槓上開花', 1);
  if (ctx.flags.qiangGang) add('搶槓', 1);
  const zhengHua = ctx.flowers.filter(f => (f - FLOWER0) % 4 === ctx.seatWind).length;
  if (zhengHua) add('正花', zhengHua);

  // 牌型台（取最高分解）
  let best = { tai: -1, items: [] };
  const decomps = (ctx.flags.baXian || ctx.flags.qiQiang)
    ? [{ pair: -1, sets: [] }]
    : decompositions(countsOf(ctx.handTiles), melds.length);
  for (const d of decomps) {
    const it = [];
    const a = (name, tai) => { if (tai) it.push({ name, tai }); };
    const allSets = [
      ...melds.map(m => ({ kind: m.kind === 'chi' ? 'seq' : 'trip', tile: m.tiles[0], concealed: !!m.concealed, kong: m.kind.includes('kong') })),
      ...d.sets.map(s => {
        // 放槍胡的刻子（胡牌張組成）視為明刻，不算暗刻
        const fromDiscard = !ctx.selfDraw && s.kind === 'trip' && s.tile === ctx.winTile;
        return { ...s, concealed: !fromDiscard, kong: false };
      }),
    ];
    const allTiles = [...ctx.handTiles, ...melds.flatMap(m => m.tiles)];
    const suits = new Set(allTiles.filter(isSuit).map(suitOf));
    const hasHonor = allTiles.some(t => t >= 27);
    if (allTiles.every(t => t >= 27)) a('字一色', 16);
    else if (suits.size === 1 && !hasHonor) a('清一色', 8);
    else if (suits.size === 1 && hasHonor) a('混一色', 4);
    if (allSets.length === 5 && allSets.every(s => s.kind === 'trip')) a('碰碰胡', 4);
    const tripTiles = allSets.filter(s => s.kind === 'trip').map(s => s.tile);
    const dragonTrips = tripTiles.filter(t => t >= 31).length;
    if (dragonTrips === 3) a('大三元', 8);
    else if (dragonTrips === 2 && d.pair >= 31) a('小三元', 4);
    const windTrips = tripTiles.filter(t => t >= 27 && t <= 30).length;
    if (windTrips === 4) a('大四喜', 16);
    else if (windTrips === 3 && d.pair >= 27 && d.pair <= 30) a('小四喜', 8);
    const anke = allSets.filter(s => s.kind === 'trip' && s.concealed).length;
    if (anke === 3) a('三暗刻', 2);
    else if (anke === 4) a('四暗刻', 5);
    else if (anke >= 5) a('五暗刻', 8);
    const tai = it.reduce((s, x) => s + x.tai, 0);
    if (tai > best.tai) best = { tai, items: it };
  }
  const all = [...items, ...best.items];
  return { tai: all.reduce((s, x) => s + x.tai, 0), items: all };
}

/* ---------------- 遊戲狀態 ---------------- */
let eventSeq = 0;
function createGame(opts) {
  const pc = opts.playerCount;
  const g = {
    playerCount: pc,
    base: opts.base, taiPoints: opts.tai,
    roundsTotal: opts.rounds,
    players: opts.players.map(p => ({ name: p.name, isAI: !!p.isAI, character: p.character || 0, score: 0 })),
    dealer: 0, streak: 0, roundWind: 0, handsInRound: 0, handNumber: 0,
    phase: 'idle', // playing | claim | handEnd | matchEnd
    seats: [], wall: [], front: 0, back: 0,
    turn: 0, lastDrawn: null, lastDiscard: null, claim: null,
    discardCount: 0, result: null, events: [],
    rng: opts.rng || Math.random,
  };
  return g;
}
function emit(g, type, text, speech, seat) {
  g.events.push({ seq: ++eventSeq, type, text, speech: speech || null, seat: seat ?? null, at: Date.now() });
  if (g.events.length > 60) g.events.splice(0, g.events.length - 60);
}
function seatWindOf(g, seat) { return (seat - g.dealer + g.playerCount) % g.playerCount; }
function wallLeft(g) { return Math.max(0, g.back - g.front + 1); }

function startHand(g) {
  g.wall = shuffle(deckFor(g.playerCount), g.rng);
  g.front = 0; g.back = g.wall.length - 1;
  g.seats = g.players.map(() => ({ hand: [], melds: [], flowers: [], discards: [] }));
  g.handNumber++;
  g.discardCount = 0; g.result = null; g.claim = null; g.lastDiscard = null;
  // 發牌：每人16，莊家17
  for (let i = 0; i < 16; i++)
    for (let s = 0; s < g.playerCount; s++) g.seats[s].hand.push(g.wall[g.front++]);
  g.seats[g.dealer].hand.push(g.wall[g.front++]);
  // 補花（依座位順序，摸到花再補）
  for (let s = 0; s < g.playerCount; s++) {
    let guard = 0;
    while (g.seats[s].hand.some(t => t >= FLOWER0) && guard++ < 20) {
      const idx = g.seats[s].hand.findIndex(t => t >= FLOWER0);
      const f = g.seats[s].hand.splice(idx, 1)[0];
      g.seats[s].flowers.push(f);
      if (checkFlowerWin(g, s, f)) return;
      g.seats[s].hand.push(g.wall[g.back--]);
    }
    g.seats[s].hand.sort((a, b) => a - b);
  }
  g.turn = g.dealer;
  g.lastDrawn = null;
  g.phase = 'playing';
  g.dealerFirstTurn = true;
  emit(g, 'handStart', `第${g.handNumber}局開始，${g.players[g.dealer].name}坐莊`, null, g.dealer);
  // 天胡
  if (isWinningHand(g.seats[g.dealer].hand, 0)) {
    settleWins(g, [{ seat: g.dealer, selfDraw: true, winTile: null, flags: { tianHu: true } }], null);
  }
}
/** 花牌特殊胡：八仙過海（自摸）／七搶一（別人摸到第8張花）。回傳是否已結算。 */
function checkFlowerWin(g, drawer, flower) {
  if (g.seats[drawer].flowers.length === 8) {
    emit(g, 'baxian', `${g.players[drawer].name} 八仙過海！`, '八仙過海', drawer);
    settleWins(g, [{ seat: drawer, selfDraw: true, winTile: flower, flags: { baXian: true } }], null);
    return true;
  }
  for (let s = 0; s < g.playerCount; s++) {
    if (s !== drawer && g.seats[s].flowers.length === 7) {
      // 七搶一：把花移到胡牌者
      g.seats[drawer].flowers = g.seats[drawer].flowers.filter(f => f !== flower);
      g.seats[s].flowers.push(flower);
      emit(g, 'qiqiang', `${g.players[s].name} 七搶一！`, '七搶一', s);
      settleWins(g, [{ seat: s, selfDraw: false, winTile: flower, flags: { qiQiang: true } }], drawer);
      return true;
    }
  }
  return false;
}
/** 摸牌（含補花）。fromBack=槓/花補牌。回傳 'ok'|'exhausted'|'settled' */
function drawTile(g, seat, fromBack, isKongReplacement) {
  while (true) {
    if (wallLeft(g) <= 0) return 'exhausted';
    const t = fromBack ? g.wall[g.back--] : g.wall[g.front++];
    if (t >= FLOWER0) {
      g.seats[seat].flowers.push(t);
      emit(g, 'flower', `${g.players[seat].name} 補花 ${TILE_NAMES[t]}`, null, seat);
      if (checkFlowerWin(g, seat, t)) return 'settled';
      fromBack = true;
      continue;
    }
    g.seats[seat].hand.push(t);
    g.lastDrawn = t;
    g.drewLastTile = wallLeft(g) === 0;
    g.kongReplacement = !!isKongReplacement;
    return 'ok';
  }
}
function nextSeat(g, s) { return (s + 1) % g.playerCount; }

function startTurnDraw(g, seat) {
  g.turn = seat;
  const r = drawTile(g, seat, false, false);
  if (r === 'exhausted') return settleDraw(g);
  if (r === 'settled') return;
  g.phase = 'playing';
}
function settleDraw(g) {
  g.phase = 'handEnd';
  g.result = { type: 'draw', deltas: g.players.map(() => 0), winners: [], discarder: null };
  emit(g, 'draw', '流局，莊家連莊', '流局', g.dealer);
  advanceDealer(g, null);
}
/** 依胡牌結果決定下一局莊家；回傳是否整場結束。 */
function advanceDealer(g, winners) {
  const dealerWon = winners && winners.includes(g.dealer);
  if (winners === null || dealerWon) {
    g.streak++; // 流局連莊 / 莊家胡連莊
  } else {
    g.streak = 0;
    g.dealer = nextSeat(g, g.dealer);
    g.handsInRound++;
    if (g.handsInRound >= g.playerCount) {
      g.handsInRound = 0;
      g.roundWind++;
      if (g.roundWind >= g.roundsTotal) { g.phase = 'matchEnd'; return true; }
    }
  }
  return false;
}
/**
 * 結算。wins: [{seat,selfDraw,winTile,flags}]，discarder: 放槍者 seat 或 null（自摸）。
 * 自摸：其他每家各付 底+台*每台；放槍：放槍者付每位胡牌者 底+台*每台（一炮多響全包）。
 */
function settleWins(g, wins, discarder) {
  const deltas = g.players.map(() => 0);
  const winners = wins.map(w => {
    const seat = g.seats[w.seat];
    const handTiles = w.selfDraw || w.flags.baXian || w.flags.qiQiang
      ? seat.hand.slice()
      : [...seat.hand, w.winTile];
    const scored = scoreWin({
      seat: w.seat, dealer: g.dealer, streak: g.streak,
      seatWind: seatWindOf(g, w.seat), flowers: seat.flowers, melds: seat.melds,
      handTiles, winTile: w.winTile, selfDraw: w.selfDraw, flags: w.flags || {},
    });
    const amount = g.base + scored.tai * g.taiPoints;
    const payers = w.selfDraw
      ? g.players.map((_, i) => i).filter(i => i !== w.seat)
      : [discarder];
    for (const p of payers) { deltas[p] -= amount; deltas[w.seat] += amount; }
    return { seat: w.seat, name: g.players[w.seat].name, selfDraw: w.selfDraw,
             tai: scored.tai, items: scored.items, amount, payers };
  });
  winners.forEach((w, i) => { g.players[w.seat].score += deltas[w.seat]; });
  g.players.forEach((p, i) => { if (!winners.some(w => w.seat === i)) p.score += deltas[i]; });
  const multi = !wins[0].selfDraw && wins.length > 1;
  g.result = {
    type: 'win', winners, deltas, discarder,
    multiWin: wins.length >= 3 ? '一炮三響' : wins.length === 2 && !wins[0].selfDraw ? '一炮雙響' : null,
    scores: g.players.map(p => p.score),
  };
  g.phase = 'handEnd';
  g.claim = null;
  if (multi) emit(g, 'multiwin', `${g.result.multiWin}！`, g.result.multiWin, discarder);
  advanceDealer(g, wins.map(w => w.seat));
  if (g.phase === 'matchEnd') emit(g, 'matchEnd', '整場結束', null, null);
  return g.result;
}

/* ---------------- 動作 ---------------- */
function claimOptionsFor(g, seat, tile, fromSeat, kind) {
  const hand = g.seats[seat].hand;
  const meldCount = g.seats[seat].melds.length;
  const opts = { hu: false, pong: false, kong: false, chi: [] };
  if (isWinningHand([...hand, tile], meldCount)) opts.hu = true;
  if (kind === 'robKong') return opts; // 搶槓只能胡
  const cnt = hand.filter(t => t === tile).length;
  if (cnt >= 2) opts.pong = true;
  if (cnt >= 3) opts.kong = true;
  if (seat === nextSeat(g, fromSeat) && isSuit(tile)) {
    const has = t => hand.includes(t);
    const r = rankOf(tile);
    if (r >= 2 && has(tile - 2) && has(tile - 1)) opts.chi.push([tile - 2, tile - 1]);
    if (r >= 1 && r <= 7 && has(tile - 1) && has(tile + 1)) opts.chi.push([tile - 1, tile + 1]);
    if (r <= 6 && has(tile + 1) && has(tile + 2)) opts.chi.push([tile + 1, tile + 2]);
  }
  return opts;
}
function hasAnyOption(o) { return o.hu || o.pong || o.kong || o.chi.length > 0; }

function applyDiscard(g, seat, tile) {
  if (g.phase !== 'playing' || g.turn !== seat) return { error: '還沒輪到你' };
  const hand = g.seats[seat].hand;
  const idx = hand.indexOf(tile);
  if (idx < 0) return { error: '手上沒有這張牌' };
  if (hand.length % 3 !== 2) return { error: '現在不能打牌' };
  hand.splice(idx, 1);
  hand.sort((a, b) => a - b);
  g.seats[seat].discards.push(tile);
  g.discardCount++;
  g.lastDiscard = { tile, from: seat };
  g.lastDrawn = null;
  const isDealerFirstDiscard = seat === g.dealer && g.discardCount === 1;
  // 計算其他家可宣告
  const options = {};
  for (let s = 0; s < g.playerCount; s++) {
    if (s === seat) continue;
    const o = claimOptionsFor(g, s, tile, seat, 'discard');
    if (hasAnyOption(o)) options[s] = o;
  }
  if (Object.keys(options).length === 0) {
    startTurnDraw(g, nextSeat(g, seat));
    return { ok: true };
  }
  g.phase = 'claim';
  g.claim = { tile, from: seat, kind: 'discard', options, responses: {},
              isDealerFirstDiscard, deadline: Date.now() + 12000 };
  // AI 立即回應
  for (const s of Object.keys(options)) {
    if (g.players[s].isAI) g.claim.responses[s] = aiClaimDecision(g, Number(s));
  }
  maybeResolveClaim(g);
  return { ok: true };
}
function applyClaimResponse(g, seat, resp) {
  if (g.phase !== 'claim' || !g.claim.options[seat]) return { error: '現在不能宣告' };
  const o = g.claim.options[seat];
  const action = resp.action;
  if (action === 'hu' && !o.hu) return { error: '不能胡這張' };
  if (action === 'pong' && !o.pong) return { error: '不能碰' };
  if (action === 'kong' && !o.kong) return { error: '不能槓' };
  if (action === 'chi') {
    const ok = o.chi.some(c => c[0] === resp.tiles?.[0] && c[1] === resp.tiles?.[1]);
    if (!ok) return { error: '不能這樣吃' };
  }
  if (!['hu', 'pong', 'kong', 'chi', 'pass'].includes(action)) return { error: '未知動作' };
  g.claim.responses[seat] = resp;
  maybeResolveClaim(g);
  return { ok: true };
}
function maybeResolveClaim(g) {
  if (g.phase !== 'claim') return;
  const seats = Object.keys(g.claim.options);
  if (!seats.every(s => g.claim.responses[s])) return;
  resolveClaim(g);
}
function forceResolveClaim(g) {
  if (g.phase !== 'claim') return;
  for (const s of Object.keys(g.claim.options))
    if (!g.claim.responses[s]) g.claim.responses[s] = { action: 'pass' };
  resolveClaim(g);
}
function resolveClaim(g) {
  const { tile, from, kind, responses, isDealerFirstDiscard } = g.claim;
  const huSeats = Object.keys(responses).filter(s => responses[s].action === 'hu').map(Number);
  if (huSeats.length) {
    const wins = huSeats.map(seat => ({
      seat, selfDraw: false, winTile: tile,
      flags: {
        diHu: !!isDealerFirstDiscard,
        qiangGang: kind === 'robKong',
      },
    }));
    for (const seat of huSeats)
      emit(g, 'hu', `${g.players[seat].name} 胡牌！`,
           kind === 'robKong' ? '搶槓' : isDealerFirstDiscard ? '地胡' : '胡牌', seat);
    g.claim = null;
    settleWins(g, wins, from);
    return;
  }
  if (kind === 'robKong') {
    // 無人搶槓，完成加槓並補牌
    const seat = g.pendingAddedKong.seat, kTile = g.pendingAddedKong.tile;
    g.pendingAddedKong = null;
    completeAddedKong(g, seat, kTile);
    return;
  }
  const pongSeat = Object.keys(responses).find(s => ['pong', 'kong'].includes(responses[s].action));
  if (pongSeat !== undefined) {
    const seat = Number(pongSeat);
    const isKong = responses[pongSeat].action === 'kong';
    removeFromDiscardRiver(g, from, tile);
    removeTiles(g.seats[seat].hand, tile, isKong ? 3 : 2);
    g.seats[seat].melds.push({ kind: isKong ? 'kong' : 'pong',
      tiles: Array(isKong ? 4 : 3).fill(tile), concealed: false });
    emit(g, isKong ? 'kong' : 'pong', `${g.players[seat].name} ${isKong ? '槓' : '碰'}！`,
         isKong ? '槓牌' : '碰牌', seat);
    g.claim = null;
    g.turn = seat;
    g.lastDrawn = null;
    if (isKong) {
      const r = drawTile(g, seat, true, true);
      if (r === 'exhausted') return settleDraw(g);
      if (r === 'settled') return;
    }
    g.phase = 'playing';
    return;
  }
  const chiSeat = Object.keys(responses).find(s => responses[s].action === 'chi');
  if (chiSeat !== undefined) {
    const seat = Number(chiSeat);
    const tiles = responses[chiSeat].tiles;
    removeFromDiscardRiver(g, from, tile);
    for (const t of tiles) removeTiles(g.seats[seat].hand, t, 1);
    g.seats[seat].melds.push({ kind: 'chi', tiles: [...tiles, tile].sort((a, b) => a - b), concealed: false });
    emit(g, 'chi', `${g.players[seat].name} 吃！`, '吃牌', seat);
    g.claim = null;
    g.turn = seat;
    g.lastDrawn = null;
    g.phase = 'playing';
    return;
  }
  g.claim = null;
  startTurnDraw(g, nextSeat(g, from));
}
function removeFromDiscardRiver(g, seat, tile) {
  const d = g.seats[seat].discards;
  const i = d.lastIndexOf(tile);
  if (i >= 0) d.splice(i, 1);
}
function removeTiles(hand, tile, n) {
  for (let i = 0; i < n; i++) {
    const idx = hand.indexOf(tile);
    if (idx >= 0) hand.splice(idx, 1);
  }
}
/** 自摸／暗槓／加槓（自己回合、摸牌後）。 */
function applySelfAction(g, seat, action, tile) {
  if (g.phase !== 'playing' || g.turn !== seat) return { error: '還沒輪到你' };
  const s = g.seats[seat];
  if (s.hand.length % 3 !== 2) return { error: '現在不能宣告' };
  if (action === 'hu') {
    if (!isWinningHand(s.hand, s.melds.length)) return { error: '還沒胡牌' };
    const menqing = s.melds.every(m => m.concealed);
    emit(g, 'zimo', `${g.players[seat].name} 自摸！`,
         menqing ? '門清一摸三' : '自摸', seat);
    settleWins(g, [{ seat, selfDraw: true, winTile: g.lastDrawn,
      flags: { haiDi: !!g.drewLastTile, gangShang: !!g.kongReplacement } }], null);
    return { ok: true };
  }
  if (action === 'ankong') {
    if (s.hand.filter(t => t === tile).length < 4) return { error: '沒有四張可暗槓' };
    removeTiles(s.hand, tile, 4);
    s.melds.push({ kind: 'ankong', tiles: [tile, tile, tile, tile], concealed: true });
    emit(g, 'ankong', `${g.players[seat].name} 暗槓！`, '暗槓', seat);
    const r = drawTile(g, seat, true, true);
    if (r === 'exhausted') settleDraw(g);
    return { ok: true };
  }
  if (action === 'addkong') {
    const meld = s.melds.find(m => m.kind === 'pong' && m.tiles[0] === tile);
    if (!meld || !s.hand.includes(tile)) return { error: '不能加槓' };
    // 先給其他家搶槓機會
    const options = {};
    for (let i = 0; i < g.playerCount; i++) {
      if (i === seat) continue;
      const o = claimOptionsFor(g, i, tile, seat, 'robKong');
      if (o.hu) options[i] = o;
    }
    if (Object.keys(options).length === 0) {
      completeAddedKong(g, seat, tile);
      return { ok: true };
    }
    g.pendingAddedKong = { seat, tile };
    g.phase = 'claim';
    g.claim = { tile, from: seat, kind: 'robKong', options, responses: {},
                deadline: Date.now() + 12000 };
    for (const i of Object.keys(options))
      if (g.players[i].isAI) g.claim.responses[i] = { action: 'hu' };
    maybeResolveClaim(g);
    return { ok: true };
  }
  return { error: '未知動作' };
}
function completeAddedKong(g, seat, tile) {
  const s = g.seats[seat];
  removeTiles(s.hand, tile, 1);
  const meld = s.melds.find(m => m.kind === 'pong' && m.tiles[0] === tile);
  meld.kind = 'addkong'; meld.tiles.push(tile);
  emit(g, 'addkong', `${g.players[seat].name} 加槓！`, '加槓', seat);
  g.claim = null;
  g.turn = seat;
  const r = drawTile(g, seat, true, true);
  if (r === 'exhausted') settleDraw(g);
  else if (r === 'ok') g.phase = 'playing';
}
function selfOptions(g, seat) {
  const s = g.seats[seat];
  const out = { hu: false, ankong: [], addkong: [] };
  if (g.phase !== 'playing' || g.turn !== seat || s.hand.length % 3 !== 2) return out;
  out.hu = isWinningHand(s.hand, s.melds.length);
  const c = countsOf(s.hand);
  for (let t = 0; t < 34; t++) if (c[t] === 4) out.ankong.push(t);
  for (const m of s.melds)
    if (m.kind === 'pong' && s.hand.includes(m.tiles[0])) out.addkong.push(m.tiles[0]);
  return out;
}
function countAllTiles(g) {
  let n = wallLeft(g);
  for (const s of g.seats) {
    n += s.hand.length + s.flowers.length + s.discards.length;
    n += s.melds.reduce((sum, m) => sum + m.tiles.length, 0);
  }
  if (g.pendingAddedKong) n += 0; // 加槓牌仍在手牌中
  return n;
}

/* ---------------- AI ---------------- */
function handValue(hand) {
  const c = countsOf(hand);
  let v = 0;
  for (let t = 0; t < 34; t++) {
    if (!c[t]) continue;
    if (c[t] >= 3) v += 34;
    else if (c[t] === 2) v += t >= 27 ? 20 : 15;
    else v += t >= 27 ? -3 : (rankOf(t) === 0 || rankOf(t) === 8 ? -1 : 2);
    if (isSuit(t)) {
      if (rankOf(t) <= 7 && c[t + 1]) v += 7;
      if (rankOf(t) <= 6 && c[t + 2]) v += 4;
    }
  }
  return v;
}
function aiChooseDiscard(g, seat) {
  const hand = g.seats[seat].hand;
  let best = null, bestScore = -Infinity;
  for (const t of [...new Set(hand)]) {
    const rest = hand.slice();
    rest.splice(rest.indexOf(t), 1);
    // 保留價值高者；同分優先打字牌/邊張
    let score = handValue(rest);
    if (t >= 27) score += 0.5;
    if (isSuit(t) && (rankOf(t) === 0 || rankOf(t) === 8)) score += 0.3;
    score += g.rng() * 0.4;
    if (score > bestScore) { bestScore = score; best = t; }
  }
  return best;
}
function aiClaimDecision(g, seat) {
  const o = g.claim.options[seat];
  const tile = g.claim.tile;
  if (o.hu) return { action: 'hu' };
  const hand = g.seats[seat].hand;
  if (o.kong) return { action: 'kong' };
  if (o.pong) {
    // 字牌/三元必碰；數牌看手牌價值與已亮牌數
    if (tile >= 27 || g.seats[seat].melds.length >= 2 || g.rng() < 0.55)
      return { action: 'pong' };
  }
  if (o.chi.length) {
    let bestChi = null, bestGain = 6; // 需明顯改善才吃
    const base = handValue(hand);
    for (const c of o.chi) {
      const rest = hand.slice();
      for (const t of c) rest.splice(rest.indexOf(t), 1);
      const gain = handValue(rest) + 30 - base;
      if (gain > bestGain) { bestGain = gain; bestChi = c; }
    }
    if (bestChi) return { action: 'chi', tiles: bestChi };
  }
  return { action: 'pass' };
}
/** 推進一步 AI（自己回合）。回傳是否有動作。 */
function aiStep(g) {
  if (g.phase === 'claim') {
    // AI 回應已在宣告當下填入；若全 AI 應已結算
    maybeResolveClaim(g);
    return false;
  }
  if (g.phase !== 'playing') return false;
  const seat = g.turn;
  if (!g.players[seat].isAI) return false;
  const opts = selfOptions(g, seat);
  if (opts.hu) { applySelfAction(g, seat, 'hu'); return true; }
  if (opts.ankong.length) { applySelfAction(g, seat, 'ankong', opts.ankong[0]); return true; }
  if (opts.addkong.length) { applySelfAction(g, seat, 'addkong', opts.addkong[0]); return true; }
  applyDiscard(g, seat, aiChooseDiscard(g, seat));
  return true;
}

module.exports = {
  TILE_NAMES, FLOWER0, deckFor, countsOf, isWinningHand, decompositions, scoreWin,
  createGame, startHand, applyDiscard, applyClaimResponse, applySelfAction,
  forceResolveClaim, selfOptions, aiStep, aiChooseDiscard, countAllTiles,
  wallLeft, seatWindOf, settleWins,
};
