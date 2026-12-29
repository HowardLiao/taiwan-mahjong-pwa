'use strict';
/* 台灣16張麻將大亨 PWA 多人版前端（伺服器權威，輪詢同步） */
const $ = sel => document.querySelector(sel);
const app = $('#app');
const CHAR_NAMES = ['阿海', '小森', '阿珍', '阿鐵'];
const WINDS = ['東', '南', '西', '北'];
const NUM = '一二三四五六七八九';

let session = null;      // {code, playerId, token}
let matchSession = null; // 快速配對 {playerId, token, playerCount}
let matchViewState = null;
let matchPollTimer = null;
let matchStartedAt = 0;
let view = null;         // 伺服器狀態
let selectedTile = null; // 已升起的手牌（index）
let lastEventSeq = 0;
let pollTimer = null;
let shownResultHand = 0;
let installPrompt = null;

const voiceCfg = Object.assign({ gender: 'female', rate: 1.35, sound: true },
  JSON.parse(localStorage.getItem('mahjongVoice') || '{}'));
function saveVoice() { localStorage.setItem('mahjongVoice', JSON.stringify(voiceCfg)); }

/* ---------- 原創 Q 版角色頭像（SVG） ---------- */
function avatarSVG(i, size = 44) {
  const skin = ['#c98a5e', '#ffd9b8', '#ffcf9e', '#f2c094'][i];
  const deco = [
    // 阿海：草帽＋墨鏡
    `<ellipse cx="50" cy="30" rx="42" ry="11" fill="#e8cf8f"/><path d="M28 30a22 16 0 0 1 44 0z" fill="#f2dd9e"/>
     <rect x="26" y="46" width="20" height="12" rx="5" fill="#333"/><rect x="54" y="46" width="20" height="12" rx="5" fill="#333"/>
     <rect x="44" y="50" width="12" height="4" fill="#333"/>`,
    // 小森：登山帽＋背包帶
    `<path d="M24 38a26 20 0 0 1 52 0z" fill="#7fb069"/><rect x="18" y="36" width="64" height="8" rx="4" fill="#5c8a4d"/>
     <circle cx="38" cy="54" r="3.4" fill="#333"/><circle cx="62" cy="54" r="3.4" fill="#333"/>
     <path d="M20 100 L44 74 L54 84 L32 100z" fill="#e88bb0"/>`,
    // 阿珍：頭巾＋眼鏡
    `<path d="M22 42a28 24 0 0 1 56 0l0-8a28 20 0 0 0-56 0z" fill="#e88bb0"/>
     <circle cx="30" cy="24" r="7" fill="#f7c8d8"/><circle cx="70" cy="24" r="7" fill="#f7c8d8"/>
     <circle cx="37" cy="54" r="10" fill="none" stroke="#7a4a63" stroke-width="3"/>
     <circle cx="63" cy="54" r="10" fill="none" stroke="#7a4a63" stroke-width="3"/>
     <circle cx="37" cy="54" r="3" fill="#333"/><circle cx="63" cy="54" r="3" fill="#333"/>`,
    // 阿鐵：站長帽
    `<path d="M26 34h48l-4-16H30z" fill="#3a5a8c"/><rect x="20" y="32" width="60" height="8" rx="4" fill="#2c4568"/>
     <circle cx="50" cy="24" r="5" fill="#f2c94c"/>
     <circle cx="38" cy="54" r="3.4" fill="#333"/><circle cx="62" cy="54" r="3.4" fill="#333"/>`,
  ][i];
  return `<svg width="${size}" height="${size}" viewBox="0 0 100 100" aria-label="${CHAR_NAMES[i]}">
    <circle cx="50" cy="52" r="34" fill="${skin}"/>
    ${deco}
    <path d="M40 70q10 8 20 0" stroke="#a85b4a" stroke-width="4" fill="none" stroke-linecap="round"/>
    <circle cx="30" cy="66" r="6" fill="rgba(232,139,176,.55)"/>
    <circle cx="70" cy="66" r="6" fill="rgba(232,139,176,.55)"/>
  </svg>`;
}

/* ---------- 牌面繪製 ---------- */
function tileName(t) {
  if (t < 27) return NUM[t % 9] + ['萬', '筒', '條'][Math.floor(t / 9)];
  return ['東風', '南風', '西風', '北風', '紅中', '青發', '白板',
          '春', '夏', '秋', '冬', '梅', '蘭', '竹', '菊'][t - 27];
}
function dotsHTML(n) {
  const cols = n <= 3 ? 1 : n <= 6 ? 2 : 3;
  const colors = ['#2c5f8a', '#c0392b', '#2f7d4f'];
  let s = `<span class="dots" style="grid-template-columns:repeat(${cols},1fr)">`;
  for (let i = 0; i < n; i++)
    s += `<span class="dot" style="color:${colors[i % 3]};width:${n > 6 ? 11 : 15}px;height:${n > 6 ? 11 : 15}px"></span>`;
  return s + '</span>';
}
function bamboosHTML(n) {
  if (n === 1) return '<span class="bird">🐦</span>';
  const cols = n <= 4 ? 2 : 3;
  let s = `<span class="bamboos" style="grid-template-columns:repeat(${cols},1fr)">`;
  for (let i = 0; i < n; i++) s += '<span class="bamboo"></span>';
  return s + '</span>';
}
function tileFace(t) {
  if (t < 9) return `<span class="small" style="color:#2c5f8a">${NUM[t]}</span><span class="small" style="color:#c0392b">萬</span>`;
  if (t < 18) return dotsHTML(t - 8);
  if (t < 27) return bamboosHTML(t - 17);
  if (t < 31) return `<span class="big" style="color:#333">${WINDS[t - 27]}</span>`;
  if (t === 31) return '<span class="big" style="color:#c0392b">中</span>';
  if (t === 32) return '<span class="big" style="color:#2f7d4f">發</span>';
  if (t === 33) return '<span style="width:62%;height:72%;border:3px double #2c5f8a;border-radius:6px"></span>';
  const flowerColors = ['#e88bb0', '#57a773', '#e0a458', '#7aa5d2'];
  return `<span class="small" style="color:${flowerColors[(t - 34) % 4]}">✿</span><span class="small" style="color:#7a4a63">${tileName(t)}</span>`;
}
function tileHTML(t, cls = '', extra = '') {
  return `<span class="tile ${cls}" title="${tileName(t)}" ${extra}>${tileFace(t)}</span>`;
}
const backHTML = cls => `<span class="tile back ${cls}"></span>`;

/* ---------- 語音 ---------- */
let voices = [];
function refreshVoices() { voices = speechSynthesis.getVoices(); }
if ('speechSynthesis' in window) {
  refreshVoices();
  speechSynthesis.onvoiceschanged = refreshVoices;
}
const FEMALE_HINTS = ['女', 'female', 'mei', 'yating', '雅婷', 'hsiao', '曉', 'ting', '婷', 'sin-ji', '善怡'];
const MALE_HINTS = ['男', 'male', 'yun', '雲', 'kangkang', '康康', 'zhiwei', '志偉', 'danny'];
function pickVoice() {
  const zh = voices.filter(v => /^zh[-_]?(tw|hk|cn)?/i.test(v.lang) || /chinese|中文|國語|普通話/i.test(v.name));
  const tw = zh.filter(v => /tw/i.test(v.lang));
  const pool = tw.length ? tw : zh;
  const hints = voiceCfg.gender === 'female' ? FEMALE_HINTS : MALE_HINTS;
  const match = pool.find(v => hints.some(h => v.name.toLowerCase().includes(h)));
  return { voice: match || pool[0] || null, genderMatched: !!match };
}
function speak(text) {
  if (!voiceCfg.sound || !('speechSynthesis' in window)) return;
  speechSynthesis.cancel(); // 立即唸，不排隊
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'zh-TW';
  u.volume = 1;
  u.rate = voiceCfg.rate;
  const { voice, genderMatched } = pickVoice();
  if (voice) u.voice = voice;
  if (!genderMatched) u.pitch = voiceCfg.gender === 'female' ? 1.35 : 0.7; // pitch 備援分男女
  speechSynthesis.speak(u);
}
function showBanner(word, who) {
  const b = $('#eventBanner');
  b.innerHTML = `<div class="word">${word}</div><div class="who">${who || ''}</div>`;
  b.classList.remove('show');
  void b.offsetWidth;
  b.classList.add('show');
}

/* ---------- API ---------- */
async function api(path, body) {
  const r = await fetch(path, body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  } : undefined);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || '連線失敗');
  return data;
}
function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2600);
}
function saveSession() { localStorage.setItem('mahjongSession', JSON.stringify(session)); }
async function act(body) {
  try {
    view = await api(`/api/rooms/${session.code}/action`,
      { ...body, playerId: session.playerId, token: session.token });
    render();
  } catch (e) { toast(e.message); }
}
async function poll() {
  if (!session) return;
  try {
    const v = await api(`/api/rooms/${session.code}/state?playerId=${session.playerId}&token=${session.token}`);
    const changed = JSON.stringify(v) !== JSON.stringify(view);
    view = v;
    handleEvents();
    if (changed) render();
  } catch (e) {
    if (/身分|找不到/.test(e.message)) { session = null; localStorage.removeItem('mahjongSession'); renderHome(); }
  }
}
function startPolling() {
  clearInterval(pollTimer);
  pollTimer = setInterval(poll, 750);
  poll();
}
function handleEvents() {
  if (!view?.game) return;
  for (const ev of view.game.events) {
    if (ev.seq <= lastEventSeq) continue;
    lastEventSeq = ev.seq;
    if (ev.speech) {
      const word = { chi: '吃！', pong: '碰！', kong: '槓！', ankong: '暗槓！', addkong: '加槓！',
        hu: '胡！', zimo: '自摸！', draw: '流局', baxian: '八仙過海！', qiqiang: '七搶一！',
        multiwin: ev.speech + '！' }[ev.type] || ev.speech + '！';
      showBanner(word, ev.text);
      speak(ev.speech);
    }
  }
  // 結算彈窗
  const g = view.game;
  if ((g.phase === 'handEnd' || g.phase === 'matchEnd') && g.result &&
      shownResultHand !== g.handNumber) {
    shownResultHand = g.handNumber;
    showResult();
  }
}

/* ---------- 首頁 ---------- */
let homeState = { character: 1, playerCount: 4, rounds: 1, base: 100, tai: 20 };
function renderHome() {
  clearInterval(pollTimer);
  const joinCode = new URLSearchParams(location.search).get('room') || '';
  app.innerHTML = `
  <div class="page">
    <div class="logo">
      <div>${tileHTML(31, 'meld-tile')}</div>
      <h1>台灣16張麻將大亨</h1>
      <div class="sub">摸打吃碰・自摸胡牌</div>
    </div>
    <div class="card">
      <h2>你的名字與角色</h2>
      <div class="row"><label>名字</label>
        <input type="text" id="nameInput" maxlength="6" placeholder="最多 6 字"
          value="${localStorage.getItem('mahjongName') || ''}"></div>
      <div class="chars">${CHAR_NAMES.map((n, i) => `
        <button class="char-pick ${homeState.character === i ? 'on' : ''}" data-char="${i}">
          ${avatarSVG(i, 52)}<div>${n}</div></button>`).join('')}
      </div>
    </div>
    <div class="card">
      <h2>快速配對</h2>
      <div class="row"><label>人數</label>
        <span class="seg">${[2, 3, 4].map(n =>
          `<button data-pc="${n}" class="${homeState.playerCount === n ? 'on' : ''}">${n}人麻將</button>`).join('')}
        </span></div>
      <div class="row"><label>圈數</label>
        <span class="seg">${[1, 2, 4].map(n =>
          `<button data-rounds="${n}" class="${homeState.rounds === n ? 'on' : ''}">${n}圈</button>`).join('')}
        </span></div>
      <div class="row"><label>底／台</label>
        底 <input type="number" id="baseInput" value="${homeState.base}" min="10" max="1000" step="10">
        每台 <input type="number" id="taiInput" value="${homeState.tai}" min="5" max="500" step="5"></div>
      <button class="btn big" id="matchBtn">快速配對</button>
      <p class="notice">與同時在線的玩家湊成一桌；等候約 15 秒仍未湊滿，電腦補位開局。
      圈數與底／台以該桌最早加入者的設定為準。</p>
    </div>
    <div class="card">
      <h2>建立房間</h2>
      <p class="notice">用上方的人數、圈數、底／台建立房間，把代碼或連結傳給朋友同桌。</p>
      <button class="btn big" id="createBtn">建立房間</button>
      <p class="notice">空位會由電腦補齊，一個人也能開局；把房間代碼或連結傳給朋友即可同桌。</p>
    </div>
    <div class="card">
      <h2>加入房間</h2>
      <div class="row"><label>房間代碼</label>
        <input type="text" id="joinInput" maxlength="6" placeholder="例如 AB3K9Q"
          value="${joinCode}" style="text-transform:uppercase"></div>
      <button class="btn big mint" id="joinBtn">加入</button>
    </div>
    <div class="row" style="justify-content:center">
      <button class="btn ghost" id="helpBtn">說明與語音設定</button>
      <button class="btn ghost" id="installBtn" ${installPrompt ? '' : 'hidden'}>安裝到桌面／主畫面</button>
    </div>
    <p class="notice">本遊戲為原創娛樂作品，虛擬點數不具任何價值、不涉及賭博與真錢交易。
    為了統計戰績與管理房間，系統會記錄遊戲內行為（加入房間、胡牌、輸贏等），不記錄遊戲外資料。請理性遊戲、適度休息。</p>
  </div>`;
  app.querySelectorAll('[data-char]').forEach(b => b.onclick = () => {
    homeState.character = Number(b.dataset.char); renderHome();
  });
  app.querySelectorAll('[data-pc]').forEach(b => b.onclick = () => {
    homeState.playerCount = Number(b.dataset.pc); renderHome();
  });
  app.querySelectorAll('[data-rounds]').forEach(b => b.onclick = () => {
    homeState.rounds = Number(b.dataset.rounds); renderHome();
  });
  const myName = () => {
    const n = $('#nameInput').value.trim().slice(0, 6) || '玩家';
    localStorage.setItem('mahjongName', n);
    return n;
  };
  $('#baseInput').oninput = e => { homeState.base = Number(e.target.value) || 100; };
  $('#taiInput').oninput = e => { homeState.tai = Number(e.target.value) || 20; };
  $('#matchBtn').onclick = async () => {
    try {
      const saved = JSON.parse(localStorage.getItem('mahjongMatch') || 'null');
      const r = await api('/api/matchmaking/join', {
        name: myName(), character: homeState.character,
        playerCount: homeState.playerCount, rounds: homeState.rounds,
        base: homeState.base, tai: homeState.tai,
        playerId: saved?.playerId, token: saved?.token,
      });
      matchSession = { playerId: r.playerId, token: r.token, playerCount: r.playerCount };
      localStorage.setItem('mahjongMatch', JSON.stringify(matchSession));
      matchStartedAt = Date.now() - (r.waitedMs || 0);
      if (r.status === 'matched' || r.status === 'in_room') return enterMatchedRoom(r);
      matchViewState = r;
      renderMatchmaking();
      startMatchPolling();
    } catch (e) { toast(e.message); }
  };
  $('#createBtn').onclick = async () => {
    try {
      const r = await api('/api/rooms', {
        name: myName(), character: homeState.character,
        playerCount: homeState.playerCount, rounds: homeState.rounds,
        base: homeState.base, tai: homeState.tai,
      });
      session = { code: r.code, playerId: r.playerId, token: r.token };
      saveSession(); shownResultHand = 0; startPolling();
    } catch (e) { toast(e.message); }
  };
  $('#joinBtn').onclick = async () => {
    const code = $('#joinInput').value.trim().toUpperCase();
    if (!code) return toast('請輸入房間代碼');
    try {
      const r = await api(`/api/rooms/${code}/join`,
        { name: myName(), character: homeState.character });
      session = { code: r.code, playerId: r.playerId, token: r.token };
      saveSession(); shownResultHand = 0; startPolling();
    } catch (e) { toast(e.message); }
  };
  $('#helpBtn').onclick = showHelp;
  const ib = $('#installBtn');
  if (ib) ib.onclick = async () => { installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; renderHome(); };
}

/* ---------- 快速配對等候 ---------- */
function enterMatchedRoom(r) {
  clearInterval(matchPollTimer);
  session = { code: r.code, playerId: r.playerId, token: r.token };
  saveSession();
  shownResultHand = 0;
  toast('配對成功，開局！');
  startPolling();
}
function renderMatchmaking() {
  const pc = matchSession?.playerCount || homeState.playerCount;
  const waited = Math.max(0, Math.floor((Date.now() - matchStartedAt) / 1000));
  const queueCount = matchViewState?.queueCount ?? 1;
  app.innerHTML = `
  <div class="page">
    <div class="logo"><h1>快速配對中…</h1>
      <div class="sub">${pc}人麻將</div></div>
    <div class="card" style="text-align:center">
      <p style="font-size:20px;font-weight:900">佇列中 ${queueCount} 人等候</p>
      <p class="notice">已等候 ${waited} 秒。湊滿真人立即開桌；
      等候約 15 秒仍未湊滿，電腦補位開局。</p>
      <div class="row" style="justify-content:center">
        <button class="btn ghost" id="matchCancelBtn">取消配對</button>
      </div>
    </div>
  </div>`;
  $('#matchCancelBtn').onclick = async () => {
    try {
      const r = await api('/api/matchmaking/cancel',
        { playerId: matchSession.playerId, token: matchSession.token });
      clearInterval(matchPollTimer);
      matchSession = null; matchViewState = null;
      localStorage.removeItem('mahjongMatch');
      toast(r.status === 'cancelled' ? '已取消配對' : '配對已結束');
      renderHome();
    } catch (e) {
      if (e.message.includes('配對成功')) { matchPoll(); return; }
      toast(e.message);
    }
  };
}
async function matchPoll() {
  if (!matchSession) return;
  try {
    const r = await api(`/api/matchmaking/status?playerId=${matchSession.playerId}&token=${matchSession.token}`);
    matchViewState = r;
    if (r.status === 'matched') return enterMatchedRoom(r);
    if (r.status === 'cancelled' || r.status === 'expired') {
      clearInterval(matchPollTimer);
      matchSession = null; matchViewState = null;
      localStorage.removeItem('mahjongMatch');
      toast(r.status === 'expired' ? '配對等候逾時，請重新配對' : '配對已取消');
      return renderHome();
    }
    renderMatchmaking();
  } catch (e) {
    if (/不存在/.test(e.message)) {
      clearInterval(matchPollTimer);
      matchSession = null;
      localStorage.removeItem('mahjongMatch');
      renderHome();
    }
  }
}
function startMatchPolling() {
  clearInterval(matchPollTimer);
  matchPollTimer = setInterval(matchPoll, 750);
}

/* ---------- 大廳 ---------- */
function renderLobby() {
  const isHost = view.mySeat === view.hostSeat;
  const link = `${location.origin}${location.pathname}?room=${view.code}`;
  app.innerHTML = `
  <div class="page">
    <div class="logo"><h1>${view.playerCount}人麻將房間</h1>
      <div class="sub">底 ${view.base}・每台 ${view.tai}・${view.rounds} 圈</div></div>
    <div class="card">
      <div class="code-big">${view.code}</div>
      <div class="row" style="justify-content:center">
        <button class="btn ghost" id="copyBtn">複製邀請連結</button>
      </div>
      <div class="seat-list">${view.seats.map((s, i) => s ? `
        <div class="seat-row">${avatarSVG(s.character, 44)} ${s.name}
          <span class="tag">${i === view.hostSeat ? '房主' : s.online ? '已加入' : '離線'}</span></div>`
        : `<div class="seat-row">${backHTML('mini')} 等待玩家…
          <span class="tag wait">空位（電腦補）</span></div>`).join('')}
      </div>
    </div>
    ${isHost
      ? '<button class="btn big" id="startBtn">開始遊戲（空位電腦補齊）</button>'
      : '<p class="notice" style="text-align:center">等待房主開始…</p>'}
    <div class="row" style="justify-content:center;margin-top:14px">
      <button class="btn ghost" id="leaveBtn">離開房間</button>
      <button class="btn ghost" id="helpBtn">說明</button>
    </div>
  </div>`;
  $('#copyBtn').onclick = async () => {
    try { await navigator.clipboard.writeText(link); toast('邀請連結已複製'); }
    catch { toast(link); }
  };
  const sb = $('#startBtn');
  if (sb) sb.onclick = () => act({ type: 'start' });
  $('#leaveBtn').onclick = leaveRoom;
  $('#helpBtn').onclick = showHelp;
}
function leaveRoom() {
  session = null; view = null;
  matchSession = null; matchViewState = null;
  clearInterval(matchPollTimer);
  localStorage.removeItem('mahjongSession');
  localStorage.removeItem('mahjongMatch');
  renderHome();
}

/* ---------- 牌桌 ---------- */
function posFor(offset, pc) {
  if (pc === 2) return 'top';
  if (pc === 3) return offset === 1 ? 'right' : 'left';
  return ['me', 'right', 'top', 'left'][offset];
}
function meldsHTML(seat) {
  return seat.melds.map(m => `<span class="meld">${m.tiles.map((t, i) =>
    m.concealed && i > 0 && i < 3 ? backHTML('mini') : tileHTML(t, 'mini')).join('')}</span>`).join('');
}
function renderTable() {
  const g = view.game;
  const me = view.mySeat, pc = view.playerCount;
  const mySeat = g.seats[me];
  const isMyTurn = g.phase === 'playing' && g.turn === me;
  let opponents = '', rivers = '';
  for (let i = 0; i < pc; i++) {
    const offset = (i - me + pc) % pc;
    const pos = posFor(offset, pc);
    const s = view.seats[i], gs = g.seats[i];
    const riverCls = offset === 0 ? 'river-me' : `river-${pos}`;
    rivers += `<div class="river ${riverCls}">${gs.discards.map((t, di) =>
      tileHTML(t, 'discard-tile' + (g.lastDiscard && g.lastDiscard.from === i &&
        di === gs.discards.length - 1 ? ' last-discard' : ''))).join('')}</div>`;
    if (offset === 0) continue;
    opponents += `
    <div class="seat-box pos-${pos} ${g.turn === i && g.phase === 'playing' ? 'turn' : ''}">
      <div class="who">${avatarSVG(s.character, 34)} ${s.name}
        <span class="wind-mark">${WINDS[gs.seatWind]}</span>
        ${g.dealer === i ? `<span class="dealer-mark">莊${g.streak ? '連' + g.streak : ''}</span>` : ''}
        <span>${s.score}</span>${s.online ? '' : '<span>（離線）</span>'}
      </div>
      <div class="backs">${backHTML('mini').repeat(gs.handCount)}</div>
      <div class="flowers">${gs.flowers.map(t => tileHTML(t, 'mini')).join('')}</div>
      <div class="melds">${meldsHTML(gs)}</div>
    </div>`;
  }
  // 我的手牌（摸到的牌分開）
  const hand = mySeat.hand.slice();
  let drawnTile = null;
  if (isMyTurn && view.game.myLastDrawn != null && hand.length % 3 === 2) {
    const idx = hand.lastIndexOf(view.game.myLastDrawn);
    if (idx >= 0) drawnTile = hand.splice(idx, 1)[0];
  }
  const handTiles = hand.map((t, i) =>
    tileHTML(t, 'hand-tile' + (selectedTile === i ? ' sel' : ''), `data-hand="${i}" data-tile="${t}"`)).join('');
  const drawnHTML = drawnTile != null
    ? `<span class="drawn-gap"></span>` + tileHTML(drawnTile, 'hand-tile' +
        (selectedTile === 'drawn' ? ' sel' : ''), `data-hand="drawn" data-tile="${drawnTile}"`)
    : '';
  // 宣告 / 自摸按鈕
  let actions = '';
  const claim = g.myClaimOptions;
  if (claim) {
    const fromName = view.seats[g.claimFrom].name;
    actions = `<div id="actions"><div class="hint">${fromName} 打出 ${tileName(g.claimTile)}，你要？</div>
      ${claim.hu ? '<button class="act-btn hu" data-claim="hu">胡</button>' : ''}
      ${claim.kong ? '<button class="act-btn" data-claim="kong">槓</button>' : ''}
      ${claim.pong ? '<button class="act-btn" data-claim="pong">碰</button>' : ''}
      ${claim.chi.map((c, i) => `<button class="act-btn" data-chi="${i}">吃 ${c.map(t => tileHTML(t, 'mini')).join('')}${tileHTML(g.claimTile, 'mini')}</button>`).join('')}
      <button class="act-btn pass" data-claim="pass">過</button></div>`;
  } else if (isMyTurn && g.mySelfOptions) {
    const o = g.mySelfOptions;
    const btns = [
      o.hu ? '<button class="act-btn hu" data-self="hu">自摸</button>' : '',
      ...o.ankong.map(t => `<button class="act-btn" data-self="ankong" data-tile="${t}">暗槓 ${tileHTML(t, 'mini')}</button>`),
      ...o.addkong.map(t => `<button class="act-btn" data-self="addkong" data-tile="${t}">加槓 ${tileHTML(t, 'mini')}</button>`),
    ].join('');
    if (btns) actions = `<div id="actions">${btns}</div>`;
  }
  const turnHint = g.phase === 'playing'
    ? (isMyTurn ? (hand.length + (drawnTile != null ? 1 : 0)) % 3 === 2 ? '輪到你：點牌升起，再點一次打出' : '輪到你'
      : `等待 ${view.seats[g.turn].name}…`)
    : g.phase === 'claim' ? '等待宣告…' : '';
  app.innerHTML = `
  <div id="tableWrap">
    <div class="topbar">
      <span>台灣16張麻將大亨</span>
      <span class="pill">${WINDS[g.roundWind]}圈 第${g.handNumber}局</span>
      <span class="pill">剩 ${g.wallLeft} 張</span>
      <span class="pill">莊 ${view.seats[g.dealer].name}${g.streak ? ' 連' + g.streak : ''}</span>
      <span class="pill">底${view.base}・台${view.tai}</span>
      <span class="spacer"></span>
      <button id="helpBtn">說明</button>
      <button id="leaveBtn">離開</button>
    </div>
    <div id="table">
      ${opponents}${rivers}
      <div class="center-info">${WINDS[g.roundWind]}圈<br>${turnHint}</div>
      ${actions}
    </div>
    <div id="myArea">
      <div id="myInfo">${avatarSVG(view.seats[me].character, 38)}
        ${view.seats[me].name} <span class="wind-mark">${WINDS[mySeat.seatWind]}</span>
        ${g.dealer === me ? `<span class="dealer-mark">莊${g.streak ? '連' + g.streak : ''}</span>` : ''}
        <span>${view.seats[me].score} 分</span>
        <span id="myMelds"><span class="flowers">${mySeat.flowers.map(t => tileHTML(t, 'meld-tile')).join('')}</span>
        <span class="melds">${meldsHTML(mySeat)}</span></span>
      </div>
      <div id="hand">${handTiles}${drawnHTML}</div>
    </div>
  </div>`;
  $('#helpBtn').onclick = showHelp;
  $('#leaveBtn').onclick = () => {
    if (confirm('離開牌桌？進度保留在房間，重新整理或重開可回到座位。')) leaveRoom();
  };
  app.querySelectorAll('[data-hand]').forEach(el => el.onclick = () => {
    if (!isMyTurn) return;
    const key = el.dataset.hand === 'drawn' ? 'drawn' : Number(el.dataset.hand);
    if (selectedTile === key) {
      selectedTile = null;
      act({ type: 'discard', tile: Number(el.dataset.tile) });
    } else { selectedTile = key; render(); }
  });
  app.querySelectorAll('[data-claim]').forEach(b => b.onclick = () =>
    act({ type: 'claim', action: b.dataset.claim }));
  app.querySelectorAll('[data-chi]').forEach(b => b.onclick = () =>
    act({ type: 'claim', action: 'chi', tiles: g.myClaimOptions.chi[Number(b.dataset.chi)] }));
  app.querySelectorAll('[data-self]').forEach(b => b.onclick = () =>
    act({ type: 'self', action: b.dataset.self, tile: Number(b.dataset.tile || 0) }));
}
function render() {
  if (!session || !view) return renderHome();
  if (view.status === 'lobby') return renderLobby();
  renderTable();
}

/* ---------- 結算 / 說明 ---------- */
function closeModal() { $('#modalRoot').innerHTML = ''; }
function showResult() {
  const g = view.game, r = g.result;
  const isHost = view.mySeat === view.hostSeat;
  const matchEnd = g.phase === 'matchEnd';
  let body = '';
  if (r.type === 'draw') {
    body = '<p style="font-size:22px;font-weight:900;text-align:center">流局，莊家連莊</p>';
  } else {
    if (r.multiWin) body += `<p style="font-size:24px;font-weight:900;color:var(--red);text-align:center">${r.multiWin}！</p>`;
    body += r.winners.map(w => `
      <div class="card" style="margin:8px 0">
        <b>${w.name}</b> ${w.selfDraw ? '自摸' : '胡牌'}・${w.tai} 台・每家付 ${w.amount}
        <div class="tai-items">${w.items.map(i => `${i.name} ${i.tai}台`).join('、') || '無台（底）'}</div>
      </div>`).join('');
  }
  body += `<table><tr><th>玩家</th><th>本局</th><th>累計</th></tr>
    ${view.seats.map((s, i) => `<tr><td>${s.name}</td>
      <td>${r.deltas[i] > 0 ? '+' : ''}${r.deltas[i]}</td><td>${s.score}</td></tr>`).join('')}
    </table>`;
  if (matchEnd) {
    const rank = view.seats.map((s, i) => ({ name: s.name, score: s.score }))
      .sort((a, b) => b.score - a.score);
    body += `<h3>最終排名</h3><table>${rank.map((x, i) =>
      `<tr><td>第${i + 1}名</td><td>${x.name}</td><td>${x.score}</td></tr>`).join('')}</table>`;
  }
  $('#modalRoot').innerHTML = `
  <div class="modal-bg"><div class="modal">
    <h2>${matchEnd ? '整場結束' : `第${g.handNumber}局結算`}</h2>
    ${body}
    <div class="row" style="justify-content:center">
      ${isHost ? `<button class="btn" id="nextBtn">${matchEnd ? '再來一場' : '下一局'}</button>`
               : '<span class="notice">等待房主開下一局…</span>'}
      <button class="btn ghost" id="closeResultBtn">看牌桌</button>
      <button class="btn ghost" id="homeBtn">回首頁</button>
    </div>
  </div></div>`;
  const nb = $('#nextBtn');
  if (nb) nb.onclick = () => { closeModal(); act({ type: 'nextHand' }); };
  $('#closeResultBtn').onclick = closeModal;
  $('#homeBtn').onclick = () => { closeModal(); leaveRoom(); };
}
const TAI_TABLE = [
  ['莊家', 1], ['連莊', '每連1加2（連一拉一 2台）'], ['自摸', 1], ['門清', 1],
  ['門清自摸', 3], ['全求人', 2], ['碰碰胡', 4], ['混一色', 4], ['清一色', 8],
  ['小三元', 4], ['大三元', 8], ['小四喜', 8], ['大四喜', 16], ['字一色', 16],
  ['三暗刻', 2], ['四暗刻', 5], ['五暗刻', 8], ['正花', '每張1'],
  ['八仙過海', 8], ['七搶一', 8], ['海底撈月', 1], ['槓上開花', 1],
  ['搶槓', 1], ['天胡', 24], ['地胡', 16], ['流局連莊', '莊家連莊'],
];
function showHelp() {
  $('#modalRoot').innerHTML = `
  <div class="modal-bg"><div class="modal">
    <h2>說明</h2>
    <h3>語音設定</h3>
    <div class="row"><label>聲音</label>
      <span class="seg">
        <button id="vFemale" class="${voiceCfg.gender === 'female' ? 'on' : ''}">女聲</button>
        <button id="vMale" class="${voiceCfg.gender === 'male' ? 'on' : ''}">男聲</button>
      </span>
      <button class="btn ghost" id="vTest">試聽</button>
      <label style="min-width:auto"><input type="checkbox" id="vSound" ${voiceCfg.sound ? 'checked' : ''}> 開聲音</label>
    </div>
    <div class="row"><label>語速</label>
      <input type="range" id="vRate" min="0.8" max="2" step="0.05" value="${voiceCfg.rate}" style="flex:1">
      <b id="vRateVal">${voiceCfg.rate.toFixed(2)} 倍</b>
    </div>
    <h3>玩法</h3>
    <p>台灣 16 張：每人 16 張、莊家 17 張先打，花牌自動補花。吃只能吃上家，
    優先順序 胡 ＞ 碰／槓 ＞ 吃。自摸其他每家各付「底＋台數×每台」；
    放槍由放槍者全付，一炮雙響／三響逐位計台加總。門清自摸直接列 3 台，不重複計算。</p>
    <p><b>四人</b> 144 張。<b>三人</b>拿掉二萬至八萬共 116 張（保留一萬、九萬、北風），
    門風東南西，保留吃牌。<b>二人</b>拿掉二萬至八萬＋二筒至八筒共 88 張，
    門風東南，保留吃牌（對方即上家）。</p>
    <p>點手牌一次升起、再點一次打出。斷線或重新整理後，回到本頁會自動回座位。</p>
    <p><b>快速配對</b>：首頁選人數後按「快速配對」，系統與同時在線的玩家湊成一桌；
    等候約 15 秒仍未湊滿真人，電腦補位開局，等候中可隨時取消。
    圈數與底／台以該桌最早加入者的設定為準。也可以建立房間，把代碼或連結傳給朋友同桌。</p>
    <h3>台數表</h3>
    <table>${TAI_TABLE.map(([n, t]) => `<tr><td>${n}</td><td>${t} 台</td></tr>`).join('')}</table>
    <p class="notice">規則與台數依台灣 16 張常見玩法整理，各地算法可能不同，僅供娛樂參考。
    虛擬點數不具價值、不涉及真錢。系統僅記錄遊戲內行為供戰績與管理後台使用。</p>
    <div class="row" style="justify-content:center">
      <button class="btn" id="closeHelpBtn">關閉</button></div>
  </div></div>`;
  $('#vFemale').onclick = () => { voiceCfg.gender = 'female'; saveVoice(); showHelp(); };
  $('#vMale').onclick = () => { voiceCfg.gender = 'male'; saveVoice(); showHelp(); };
  $('#vTest').onclick = () => speak('碰牌');
  $('#vSound').onchange = e => {
    voiceCfg.sound = e.target.checked; saveVoice();
    if (!voiceCfg.sound && 'speechSynthesis' in window) speechSynthesis.cancel();
  };
  $('#vRate').oninput = e => {
    voiceCfg.rate = Number(e.target.value); saveVoice();
    $('#vRateVal').textContent = voiceCfg.rate.toFixed(2) + ' 倍';
  };
  $('#closeHelpBtn').onclick = closeModal;
}

/* ---------- 啟動 ---------- */
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault(); installPrompt = e;
  if (!session) renderHome();
});
document.addEventListener('pointerdown', () => {
  // 第一次互動解鎖語音並預載聲音清單
  if ('speechSynthesis' in window) refreshVoices();
}, { once: true });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
try {
  const saved = JSON.parse(localStorage.getItem('mahjongSession') || 'null');
  const savedMatch = JSON.parse(localStorage.getItem('mahjongMatch') || 'null');
  if (saved && saved.code) { session = saved; startPolling(); }
  else if (savedMatch && savedMatch.playerId) {
    // 重新整理後回到配對等候（或直接進已配對的桌）
    matchSession = savedMatch;
    matchStartedAt = Date.now();
    renderMatchmaking();
    startMatchPolling();
    matchPoll();
  }
  else renderHome();
} catch { renderHome(); }
