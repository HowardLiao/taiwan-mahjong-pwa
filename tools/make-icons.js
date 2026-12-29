'use strict';
/**
 * 產生 public/icon-192.png 與 public/icon-512.png（零外部相依，只用內建 zlib）。
 * 圖示為原創繪製，與 public/icon.svg 同構圖：馬卡龍粉底、象牙白麻將牌、紅「中」。
 * PNG 是二進位檔，不進公開 GitHub repo；fresh clone 後 `npm start` 會經 prestart
 * 自動補產生（--if-missing 只補缺的），也可手動執行 `node tools/make-icons.js` 全部重產。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

/* ---------- PNG 編碼（RGBA, 8-bit） ---------- */
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++)
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePNG(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------- 簡單點陣繪圖（以 512 為設計座標，縮放至目標尺寸） ---------- */
function hex(c) {
  return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16),
          parseInt(c.slice(5, 7), 16), 255];
}
function drawIcon(size) {
  const px = Buffer.alloc(size * size * 4);
  const s = size / 512;
  const set = (x, y, rgba) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const o = (y * size + x) * 4;
    px[o] = rgba[0]; px[o + 1] = rgba[1]; px[o + 2] = rgba[2]; px[o + 3] = rgba[3];
  };
  // 圓角矩形（含描邊寬度 border，border=0 為實心）
  function roundRect(x0, y0, w, h, r, color, border = 0) {
    const X = Math.round(x0 * s), Y = Math.round(y0 * s);
    const W = Math.round(w * s), H = Math.round(h * s), R = Math.round(r * s);
    const B = Math.round(border * s);
    const inside = (x, y, inset) => {
      const ix = X + inset, iy = Y + inset, iw = W - inset * 2, ih = H - inset * 2;
      const ir = Math.max(0, R - inset);
      if (x < ix || y < iy || x >= ix + iw || y >= iy + ih) return false;
      const cx = x < ix + ir ? ix + ir : x >= ix + iw - ir ? ix + iw - ir - 1 : x;
      const cy = y < iy + ir ? iy + ir : y >= iy + ih - ir ? iy + ih - ir - 1 : y;
      return (x - cx) ** 2 + (y - cy) ** 2 <= ir * ir || (x === cx || y === cy);
    };
    for (let y = Y; y < Y + H; y++)
      for (let x = X; x < X + W; x++)
        if (inside(x, y, 0) && !(B > 0 && inside(x, y, B))) set(x, y, color);
  }
  function rect(x0, y0, w, h, color) {
    const X = Math.round(x0 * s), Y = Math.round(y0 * s);
    const W = Math.round(w * s), H = Math.round(h * s);
    for (let y = Y; y < Y + H; y++)
      for (let x = X; x < X + W; x++) set(x, y, color);
  }

  const pink = hex('#f7c8d8'), ivory = hex('#fffdf5'), edge = hex('#d9b8c4');
  const mint = hex('#bfe3c8'), red = hex('#c0392b'), blue = hex('#2c5f8a');
  roundRect(0, 0, 512, 512, 96, pink);                    // 馬卡龍粉底
  roundRect(116, 76, 280, 360, 36, ivory);                // 牌身
  roundRect(116, 76, 280, 360, 36, edge, 10);             // 牌緣
  roundRect(116, 396, 280, 40, 20, mint);                 // 牌底綠條
  // 紅「中」：口框 + 貫穿直筆（粗筆畫，縮小也看得清）
  roundRect(181, 146, 150, 118, 10, red, 26);             // 口
  rect(241, 106, 30, 198, red);                           // 直筆
  // 藍色小字意象：兩道橫筆代表「16張」字列
  rect(196, 330, 120, 16, blue);
  rect(216, 356, 80, 16, blue);
  return encodePNG(size, px);
}

function main() {
  const ifMissing = process.argv.includes('--if-missing');
  for (const size of [192, 512]) {
    const file = path.join(PUBLIC_DIR, `icon-${size}.png`);
    if (ifMissing && fs.existsSync(file)) continue;
    fs.writeFileSync(file, drawIcon(size));
    console.log(`generated ${path.relative(process.cwd(), file)}`);
  }
}
if (require.main === module) main();
module.exports = { drawIcon, encodePNG };
