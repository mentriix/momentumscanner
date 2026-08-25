#!/usr/bin/env node
/**
 * Application icon generator.
 *
 *   node scripts/make-icons.js
 *
 * Produces build/icon.ico (Windows) and build/icon.png (macOS/Linux, which
 * electron-builder converts), plus a few loose PNGs for eyeballing.
 *
 * Why draw instead of rasterising public/favicon.svg: turning SVG into pixels
 * needs a rendering engine, and the options are a native module (breaks
 * installs on machines without build tools) or a headless browser (a heavy
 * dependency for one build step). The icon is simple geometry, so this file
 * redraws the same shapes with a small supersampling rasteriser and a
 * hand-rolled PNG/ICO encoder — no dependencies at all.
 *
 * Keep this and public/favicon.svg in sync; they are the same picture.
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const S = 64; // design space — every coordinate below is in a 64x64 grid

// ─────────────────────────────────────────────────────────────────────────────
// Colour helpers
// ─────────────────────────────────────────────────────────────────────────────

/** Hex to linear 0..1 channels — the whole pipeline works in 0..1 so that
 *  premultiplied accumulation and the final clamp stay in the same units. */
const hex = (h) => [
  parseInt(h.slice(1, 3), 16) / 255,
  parseInt(h.slice(3, 5), 16) / 255,
  parseInt(h.slice(5, 7), 16) / 255,
];

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Interpolate a multi-stop gradient. stops = [[offset, [r,g,b]], ...] */
function gradientAt(stops, t) {
  t = clamp01(t);
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const [o0, c0] = stops[i - 1];
      const [o1, c1] = stops[i];
      const k = o1 === o0 ? 0 : (t - o0) / (o1 - o0);
      return [lerp(c0[0], c1[0], k), lerp(c0[1], c1[1], k), lerp(c0[2], c1[2], k)];
    }
  }
  return stops[stops.length - 1][1];
}

/** Projection of p onto the line p0->p1, normalised to [0,1]. */
function linearT(px, py, x0, y0, x1, y1) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy;
  return clamp01(((px - x0) * dx + (py - y0) * dy) / len2);
}

// ─────────────────────────────────────────────────────────────────────────────
// Signed distance fields
// ─────────────────────────────────────────────────────────────────────────────

/** Signed distance to a rounded rectangle. Negative inside. */
function sdRoundRect(px, py, x, y, w, h, r) {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const qx = Math.abs(px - cx) - (w / 2 - r);
  const qy = Math.abs(py - cy) - (h / 2 - r);
  const ax = Math.max(qx, 0);
  const ay = Math.max(qy, 0);
  return Math.sqrt(ax * ax + ay * ay) + Math.min(Math.max(qx, qy), 0) - r;
}

/** Distance from a point to a line segment. */
function sdSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : clamp01(((px - ax) * dx + (py - ay) * dy) / len2);
  const qx = ax + dx * t - px;
  const qy = ay + dy * t - py;
  return Math.sqrt(qx * qx + qy * qy);
}

/** Distance to the nearest segment in a polyline — round joins and caps for free. */
function sdPolyline(px, py, pts) {
  let d = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const s = sdSegment(px, py, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
    if (s < d) d = s;
  }
  return d;
}

/** Signed distance to a triangle (Inigo Quilez's formulation). Negative inside. */
function sdTriangle(px, py, p0, p1, p2) {
  const e0x = p1[0] - p0[0];
  const e0y = p1[1] - p0[1];
  const e1x = p2[0] - p1[0];
  const e1y = p2[1] - p1[1];
  const e2x = p0[0] - p2[0];
  const e2y = p0[1] - p2[1];

  const v0x = px - p0[0];
  const v0y = py - p0[1];
  const v1x = px - p1[0];
  const v1y = py - p1[1];
  const v2x = px - p2[0];
  const v2y = py - p2[1];

  const proj = (vx, vy, ex, ey) => {
    const t = clamp01((vx * ex + vy * ey) / (ex * ex + ey * ey));
    return [vx - ex * t, vy - ey * t];
  };
  const q0 = proj(v0x, v0y, e0x, e0y);
  const q1 = proj(v1x, v1y, e1x, e1y);
  const q2 = proj(v2x, v2y, e2x, e2y);

  const s = Math.sign(e0x * e2y - e0y * e2x);
  const dx = Math.min(q0[0] * q0[0] + q0[1] * q0[1], q1[0] * q1[0] + q1[1] * q1[1], q2[0] * q2[0] + q2[1] * q2[1]);
  const dy = Math.min(
    s * (v0x * e0y - v0y * e0x),
    s * (v1x * e1y - v1y * e1x),
    s * (v2x * e2y - v2y * e2x),
  );
  return -Math.sqrt(dx) * Math.sign(dy);
}

// ─────────────────────────────────────────────────────────────────────────────
// The artwork
// ─────────────────────────────────────────────────────────────────────────────

const BG_STOPS = [
  [0, hex('#1b2030')],
  [1, hex('#0a0c12')],
];
const STROKE_STOPS = [
  [0, hex('#4d8dff')],
  [0.55, hex('#3fc0c9')],
  [1, hex('#22c98a')],
];
const GLOW_COLOR = hex('#22c98a');
const WHITE = [1, 1, 1];

const RADIUS = 14;
const STROKE_W = 6;
const HALF_W = STROKE_W / 2;

// A corner-bracket arrowhead was tried first and read as a "7" — two strokes
// running alongside the shaft rather than a point. A solid triangle, with its
// base perpendicular to the shaft, is unambiguous down to 16px.
const SHAFT = [
  [13, 45],
  [25, 33],
  [34, 40],
  [45, 24],
];
const HEAD = [
  [51, 15.5],
  [50.75, 28.12],
  [39.25, 20.12],
];
const HEAD_ROUND = 1.4; // softens the triangle's points to match the round caps

const GLOW = { x: 50, y: 17, r: 15, alpha: 0.3 };

/** Source-over compositing in premultiplied space. */
function over(dst, sr, sg, sb, sa) {
  if (sa <= 0) return;
  const inv = 1 - sa;
  dst[0] = sr * sa + dst[0] * inv;
  dst[1] = sg * sa + dst[1] * inv;
  dst[2] = sb * sa + dst[2] * inv;
  dst[3] = sa + dst[3] * inv;
}

/**
 * Colour of one sample point, in premultiplied RGBA.
 * `aa` is the width in design units over which edges fade — one output pixel.
 */
function sampleAt(px, py, aa, out) {
  out[0] = out[1] = out[2] = out[3] = 0;

  // 1. Badge
  const dBadge = sdRoundRect(px, py, 0, 0, S, S, RADIUS);
  const badgeA = clamp01(0.5 - dBadge / aa);
  if (badgeA <= 0) return;
  const bg = gradientAt(BG_STOPS, linearT(px, py, 0, 0, 0.35 * S, S));
  over(out, bg[0], bg[1], bg[2], badgeA);

  // 2. Inner hairline
  const dRing = Math.abs(sdRoundRect(px, py, 0.75, 0.75, S - 1.5, S - 1.5, RADIUS - 0.75));
  const ringA = clamp01(0.5 - (dRing - 0.75) / aa) * 0.09;
  over(out, WHITE[0], WHITE[1], WHITE[2], ringA * badgeA);

  // 3. Breakout glow. Squared falloff, not linear — a linear ramp reaches zero
  //    at a constant rate and leaves a visible circular seam, which stood out
  //    once the background chart bars were removed.
  const gd = Math.hypot(px - GLOW.x, py - GLOW.y);
  if (gd < GLOW.r) {
    const f = 1 - gd / GLOW.r;
    over(out, GLOW_COLOR[0], GLOW_COLOR[1], GLOW_COLOR[2], f * f * GLOW.alpha * badgeA);
  }

  // 4. The move — shaft (stroked) unioned with the arrowhead (filled)
  const dShaft = sdPolyline(px, py, SHAFT) - HALF_W;
  const dHead = sdTriangle(px, py, HEAD[0], HEAD[1], HEAD[2]) - HEAD_ROUND;
  const dStroke = Math.min(dShaft, dHead);
  const strokeA = clamp01(0.5 - dStroke / aa);
  if (strokeA > 0) {
    const sc = gradientAt(STROKE_STOPS, linearT(px, py, 0.1 * S, 0.9 * S, 0.9 * S, 0.1 * S));
    over(out, sc[0], sc[1], sc[2], strokeA * badgeA);
  }
}

/** Render the icon at `size` px into a straight-alpha RGBA buffer. */
function render(size) {
  const ss = size <= 64 ? 4 : size <= 256 ? 3 : 2; // supersampling factor
  const scale = S / size;
  const aa = scale / ss; // edge softness in design units
  const rgba = Buffer.alloc(size * size * 4);
  const acc = [0, 0, 0, 0];
  const s = [0, 0, 0, 0];
  const n = ss * ss;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      acc[0] = acc[1] = acc[2] = acc[3] = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          sampleAt((x + (sx + 0.5) / ss) * scale, (y + (sy + 0.5) / ss) * scale, aa, s);
          acc[0] += s[0];
          acc[1] += s[1];
          acc[2] += s[2];
          acc[3] += s[3];
        }
      }
      const a = acc[3] / n;
      const i = (y * size + x) * 4;
      if (a <= 0.0001) continue;
      // Un-premultiply back to straight alpha for PNG.
      rgba[i] = Math.round(clamp01(acc[0] / n / a) * 255);
      rgba[i + 1] = Math.round(clamp01(acc[1] / n / a) * 255);
      rgba[i + 2] = Math.round(clamp01(acc[2] / n / a) * 255);
      rgba[i + 3] = Math.round(clamp01(a) * 255);
    }
  }
  return rgba;
}

// ─────────────────────────────────────────────────────────────────────────────
// PNG encoder
// ─────────────────────────────────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePNG(size, rgba) {
  return encodePNGSized(size, size, rgba);
}

function encodePNGSized(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  // One filter byte (0 = none) per scanline.
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ─────────────────────────────────────────────────────────────────────────────
// ICO container (PNG-compressed entries, supported since Windows Vista)
// ─────────────────────────────────────────────────────────────────────────────

function encodeICO(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);

  const dir = Buffer.alloc(16 * entries.length);
  let offset = header.length + dir.length;

  entries.forEach((e, i) => {
    const o = i * 16;
    dir[o] = e.size >= 256 ? 0 : e.size; // 0 means 256
    dir[o + 1] = e.size >= 256 ? 0 : e.size;
    dir[o + 2] = 0; // palette size
    dir[o + 3] = 0; // reserved
    dir.writeUInt16LE(1, o + 4); // colour planes
    dir.writeUInt16LE(32, o + 6); // bits per pixel
    dir.writeUInt32LE(e.png.length, o + 8); // bytes in this entry
    dir.writeUInt32LE(offset, o + 12);
    offset += e.png.length;
  });

  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

// ─────────────────────────────────────────────────────────────────────────────

const buildDir = path.join(process.cwd(), 'build');
fs.mkdirSync(buildDir, { recursive: true });

const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const entries = [];

console.log('\nRendering icon…');
for (const size of ICO_SIZES) {
  const t0 = Date.now();
  const png = encodePNG(size, render(size));
  entries.push({ size, png });
  console.log(`  ${String(size).padStart(4)}px  ${String(png.length).padStart(7)} bytes  ${Date.now() - t0}ms`);
}

fs.writeFileSync(path.join(buildDir, 'icon.ico'), encodeICO(entries));
console.log(`\n  build/icon.ico   ${ICO_SIZES.length} sizes`);

// electron-builder derives the macOS .icns and Linux icons from this one.
const big = encodePNG(1024, render(1024));
fs.writeFileSync(path.join(buildDir, 'icon.png'), big);
console.log(`  build/icon.png   1024px, ${(big.length / 1024).toFixed(0)} KB`);

// A 256px copy for the window icon and for quick visual checks.
const png256 = entries.find((e) => e.size === 256).png;
fs.writeFileSync(path.join(buildDir, 'icon-256.png'), png256);
console.log('  build/icon-256.png');

// Contact sheet: every ICO size on one canvas, nearest-neighbour magnified so
// small-size legibility can actually be judged. Taskbar and tab icons live at
// 16-32px, which is exactly where a busy design falls apart.
const SHEET_ZOOM = 6;
const SHEET_PAD = 8;
const sheetSizes = [16, 24, 32, 48, 64];
const sheetW = sheetSizes.reduce((a, s) => a + s * SHEET_ZOOM + SHEET_PAD, SHEET_PAD);
const sheetH = 64 * SHEET_ZOOM + SHEET_PAD * 2;
const sheet = Buffer.alloc(sheetW * sheetH * 4);
for (let i = 0; i < sheet.length; i += 4) {
  sheet[i] = 24;
  sheet[i + 1] = 26;
  sheet[i + 2] = 32;
  sheet[i + 3] = 255;
}
let cursor = SHEET_PAD;
for (const size of sheetSizes) {
  const src = render(size);
  const drawW = size * SHEET_ZOOM;
  const top = SHEET_PAD + (64 * SHEET_ZOOM - drawW);
  for (let y = 0; y < drawW; y++) {
    for (let x = 0; x < drawW; x++) {
      const s = (Math.floor(y / SHEET_ZOOM) * size + Math.floor(x / SHEET_ZOOM)) * 4;
      const d = ((top + y) * sheetW + cursor + x) * 4;
      const a = src[s + 3] / 255;
      sheet[d] = Math.round(src[s] * a + sheet[d] * (1 - a));
      sheet[d + 1] = Math.round(src[s + 1] * a + sheet[d + 1] * (1 - a));
      sheet[d + 2] = Math.round(src[s + 2] * a + sheet[d + 2] * (1 - a));
    }
  }
  cursor += drawW + SHEET_PAD;
}
fs.writeFileSync(path.join(buildDir, 'icon-sizes.png'), encodePNGSized(sheetW, sheetH, sheet));
console.log(`  build/icon-sizes.png   contact sheet (${sheetSizes.join(', ')} px at ${SHEET_ZOOM}x)`);

console.log('\nDone.\n');
