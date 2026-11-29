// The WorkBuddy expert avatar (E53): an original, simple drawing made here, so the package needs no outside artwork.
// A teal-to-sky gradient, a white post card with a coral play mark and two text lines. 512×512 RGBA PNG, well under 500 KB.
//   node scripts/workbuddy-avatar.mjs [out.png]
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const mix = (a, b, t) => a + (b - a) * t;
const clamp01 = value => Math.min(1, Math.max(0, value));
/** Coverage of a shape from its signed distance (negative inside), with a one-pixel soft edge. */
const cover = distance => clamp01(0.5 - distance);

function roundedRect(x, y, cx, cy, halfW, halfH, radius) {
  const qx = Math.abs(x - cx) - halfW + radius;
  const qy = Math.abs(y - cy) - halfH + radius;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}

/** Signed distance to a triangle (a, b, c), negative inside. */
function triangle(x, y, [ax, ay], [bx, by], [cx, cy]) {
  const edges = [[ax, ay, bx, by], [bx, by, cx, cy], [cx, cy, ax, ay]];
  let distance = Infinity;
  let sign = 1;
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  for (const [x1, y1, x2, y2] of edges) {
    const ex = x2 - x1; const ey = y2 - y1;
    const t = clamp01(((x - x1) * ex + (y - y1) * ey) / (ex * ex + ey * ey));
    distance = Math.min(distance, Math.hypot(x - (x1 + ex * t), y - (y1 + ey * t)));
    if ((ex * (y - y1) - ey * (x - x1)) * area < 0) sign = -1;
  }
  return sign < 0 ? distance : -distance;
}

const hex = value => [parseInt(value.slice(1, 3), 16), parseInt(value.slice(3, 5), 16), parseInt(value.slice(5, 7), 16)];
const TEAL = hex('#0f766e'); const SKY = hex('#0ea5e9'); const WHITE = [255, 255, 255]; const CORAL = hex('#f97366'); const MINT = hex('#7dd3c8');

/** RGBA pixels of the avatar at `size` × `size`. */
export function avatarPixels(size = 512) {
  const pixels = Buffer.alloc(size * size * 4);
  const s = size / 512;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const x = px + 0.5; const y = py + 0.5;
      const t = clamp01((x + y) / (2 * size));
      let color = [mix(TEAL[0], SKY[0], t), mix(TEAL[1], SKY[1], t), mix(TEAL[2], SKY[2], t)];
      const paint = (rgb, alpha) => { if (alpha > 0) color = color.map((channel, index) => mix(channel, rgb[index], alpha)); };
      // Soft shadow under the card, then the card.
      paint([8, 47, 73], 0.18 * cover(roundedRect(x, y, 256 * s, 272 * s, 150 * s, 140 * s, 44 * s) / (12 * s)));
      paint(WHITE, cover(roundedRect(x, y, 256 * s, 256 * s, 150 * s, 140 * s, 40 * s)));
      paint(CORAL, cover(triangle(x, y, [170 * s, 170 * s], [250 * s, 214 * s], [170 * s, 258 * s])));
      paint(TEAL, cover(roundedRect(x, y, 318 * s, 214 * s, 46 * s, 13 * s, 13 * s)));
      paint(TEAL, cover(roundedRect(x, y, 256 * s, 308 * s, 106 * s, 13 * s, 13 * s)));
      paint(MINT, cover(roundedRect(x, y, 212 * s, 346 * s, 62 * s, 13 * s, 13 * s)));
      const at = (py * size + px) * 4;
      pixels[at] = Math.round(color[0]); pixels[at + 1] = Math.round(color[1]); pixels[at + 2] = Math.round(color[2]); pixels[at + 3] = 255;
    }
  }
  return pixels;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([length, body, crc]);
}

/** Encodes RGBA pixels as a PNG (each row with the Sub filter, which keeps the gradient small). */
export function encodePng(pixels, width, height) {
  const stride = width * 4;
  const rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const out = y * (stride + 1);
    rows[out] = 1;
    for (let i = 0; i < stride; i++) {
      const left = i >= 4 ? pixels[y * stride + i - 4] : 0;
      rows[out + 1 + i] = (pixels[y * stride + i] - left) & 0xff;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 6; header[10] = 0; header[11] = 0; header[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

export function avatarPng(size = 512) {
  return encodePng(avatarPixels(size), size, size);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = resolve(process.argv[2] ?? 'expert.png');
  const png = avatarPng();
  writeFileSync(out, png);
  console.log(`${out} (${png.length} bytes)`);
}
