'use strict';
// Generates the LocalDrop app icon as a PNG buffer. No dependencies.

const zlib = require('zlib');

let CRC_TABLE = null;
function crc32(buf) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c;
    }
  }
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = (c >>> 8) ^ CRC_TABLE[(c ^ buf[i]) & 0xff];
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // color type RGBA
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter: none
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

// ---- drawing helpers ----
function sdRoundRect(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  const ax = Math.max(qx, 0);
  const ay = Math.max(qy, 0);
  return Math.sqrt(ax * ax + ay * ay) + Math.min(Math.max(qx, qy), 0) - r;
}

function inTri(px, py, ax, ay, bx, by, cx, cy) {
  const s1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const s2 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
  const s3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
  const neg = s1 < 0 || s2 < 0 || s3 < 0;
  const pos = s1 > 0 || s2 > 0 || s3 > 0;
  return !(neg && pos);
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const cover = (d) => clamp01(0.5 - d); // 1px feather

// Glyph in 512-design space: up arrow + tray (send/share motif)
function glyphAlpha(X, Y) {
  const shaft = cover(sdRoundRect(X, Y, 256, 242, 21, 76, 21));
  const head = inTri(X, Y, 256, 110, 172, 240, 340, 240) ? 1 : 0;
  const tray = cover(sdRoundRect(X, Y, 256, 384, 132, 26, 26));
  return Math.max(shaft, head, tray);
}

function makeIcon(size = 512, radiusFrac = 0.2237) {
  const rgba = Buffer.alloc(size * size * 4);
  const s = size / 512;
  const A = [10, 132, 255];   // #0A84FF
  const B = [100, 210, 255];  // #64D2FF
  const R = size * radiusFrac;
  const SS = 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rC = 0, gC = 0, bC = 0, aC = 0;
      for (let sy = 0; sy < SS; sy++) {
        const py = y + (sy + 0.5) / SS;
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS;
          const d = R > 0 ? sdRoundRect(px, py, size / 2, size / 2, size / 2, size / 2, R) : -1;
          const bgA = R > 0 ? clamp01(0.5 - d) : 1;
          if (bgA <= 0) continue;
          const t = clamp01((px + py) / (2 * size));
          let r = A[0] + (B[0] - A[0]) * t;
          let g = A[1] + (B[1] - A[1]) * t;
          let b = A[2] + (B[2] - A[2]) * t;
          const f = glyphAlpha(px / s, py / s);
          if (f > 0) {
            r += (255 - r) * f;
            g += (255 - g) * f;
            b += (255 - b) * f;
          }
          rC += r * bgA; gC += g * bgA; bC += b * bgA; aC += bgA;
        }
      }
      const o = (y * size + x) * 4;
      if (aC > 0) {
        rgba[o] = Math.round(rC / aC);
        rgba[o + 1] = Math.round(gC / aC);
        rgba[o + 2] = Math.round(bC / aC);
        rgba[o + 3] = Math.round(clamp01(aC / (SS * SS)) * 255);
      }
    }
  }
  return encodePNG(size, size, rgba);
}

module.exports = { makeIcon };
