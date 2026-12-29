'use strict';
/** AI 對 AI 模擬：2/3/4 人不卡死、牌數守恆、結算零和；門清自摸與一炮雙響單元測試。 */
const assert = require('assert');
const E = require('../lib/engine');

let totalHands = 0, totalWins = 0, multiWins = 0, draws = 0;
const EXPECTED_TILES = { 2: 88, 3: 116, 4: 144 };

for (const pc of [2, 3, 4]) {
  const MATCHES = 25;
  for (let m = 0; m < MATCHES; m++) {
    const g = E.createGame({
      playerCount: pc, base: 100, tai: 20, rounds: 1,
      players: Array.from({ length: pc }, (_, i) => ({ name: 'AI' + i, isAI: true })),
    });
    let steps = 0;
    while (g.phase !== 'matchEnd') {
      assert.ok(steps++ < 100000, `${pc}人模擬卡死`);
      if (g.phase === 'idle' || g.phase === 'handEnd') {
        // 上一局結束時驗證守恆與零和
        if (g.result) {
          assert.strictEqual(E.countAllTiles(g), EXPECTED_TILES[pc],
            `${pc}人牌數不守恆: ${E.countAllTiles(g)}`);
          assert.strictEqual(g.result.deltas.reduce((a, b) => a + b, 0), 0, '結算非零和');
          if (g.result.type === 'win') totalWins++;
          if (g.result.multiWin) multiWins++;
          if (g.result.type === 'draw') draws++;
        }
        E.startHand(g);
        totalHands++;
        continue;
      }
      if (g.phase === 'claim') { E.forceResolveClaim(g); continue; }
      assert.ok(E.aiStep(g), `${pc}人 AI 無動作 phase=${g.phase}`);
    }
    assert.strictEqual(g.players.reduce((a, p) => a + p.score, 0), 0, '整場分數非零和');
  }
  console.log(`${pc}人：${MATCHES} 場模擬完成`);
}
console.log(`總計 ${totalHands} 局，胡牌局 ${totalWins}，流局 ${draws}，一炮多響 ${multiWins}`);

/* --- 門清自摸：列 3 台，不拆門清+自摸重複計算 --- */
{
  // 234萬 234筒 234條 345條 678條 東東（17張）
  const hand = [1,2,3, 10,11,12, 19,20,21, 20,21,22, 23,24,25, 27,27];
  const scored = E.scoreWin({
    seat: 1, dealer: 0, streak: 0, seatWind: 1, flowers: [], melds: [],
    handTiles: hand, winTile: 27, selfDraw: true, flags: {},
  });
  const names = scored.items.map(i => i.name);
  assert.ok(names.includes('門清自摸'), '應列門清自摸: ' + names);
  assert.ok(!names.includes('門清') && !names.includes('自摸'), '不可重複計算: ' + names);
  assert.strictEqual(scored.items.find(i => i.name === '門清自摸').tai, 3);
  console.log('門清自摸 3 台單元測試通過，明細:', scored.items);
}

/* --- 一炮雙響：兩家同時胡，放槍者全包逐位計台 --- */
{
  const g = E.createGame({
    playerCount: 4, base: 100, tai: 20, rounds: 1,
    players: [0,1,2,3].map(i => ({ name: 'P' + i, isAI: i > 0 })),
  });
  E.startHand(g);
  // 兩家聽東風：234萬 234筒 234條 345條 678條 東（16張）
  const tenpai = [1,2,3, 10,11,12, 19,20,21, 20,21,22, 23,24,25, 27];
  g.seats[1].hand = tenpai.slice(); g.seats[1].melds = []; g.seats[1].flowers = [];
  g.seats[2].hand = tenpai.slice(); g.seats[2].melds = []; g.seats[2].flowers = [];
  g.seats[3].hand = [0,0,8,8,9,9,17,17,18,18,26,26,28,28,29,29];
  g.seats[3].melds = []; g.seats[3].flowers = [];
  g.dealer = 0; g.turn = 0; g.phase = 'playing'; g.discardCount = 5;
  g.seats[0].hand = [27, 0,0,0, 8,8,8, 9,9,9, 17,17,17, 18,18,18, 26];
  g.seats[0].melds = []; g.seats[0].flowers = [];
  const r = E.applyDiscard(g, 0, 27);
  assert.ok(r.ok, JSON.stringify(r));
  // AI 已自動回應胡；若還有真人待回應則強制結算
  if (g.phase === 'claim') E.forceResolveClaim(g);
  assert.strictEqual(g.result.multiWin, '一炮雙響', JSON.stringify(g.result));
  assert.strictEqual(g.result.winners.length, 2);
  assert.strictEqual(g.result.deltas.reduce((a, b) => a + b, 0), 0);
  const paid = g.result.winners.reduce((a, w) => a + w.amount, 0);
  assert.strictEqual(g.result.deltas[0], -paid, '放槍者應全包兩家');
  console.log('一炮雙響單元測試通過，放槍者付', paid, '明細:',
    g.result.winners.map(w => `${w.name} ${w.tai}台 ${w.amount}`));
}
console.log('ALL SIMULATION TESTS PASSED');
