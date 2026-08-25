import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ICO = path.join(process.cwd(), 'build', 'icon.ico');
const PNG = path.join(process.cwd(), 'build', 'icon.png');
const SVG = path.join(process.cwd(), 'public', 'favicon.svg');

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const have = (f) => fs.existsSync(f);
const skipReason = 'run `npm run icons` first';

test('icon.ico is a well-formed multi-size icon', { skip: have(ICO) ? false : skipReason }, () => {
  const buf = fs.readFileSync(ICO);

  assert.equal(buf.readUInt16LE(0), 0, 'reserved field');
  assert.equal(buf.readUInt16LE(2), 1, 'type must be 1 (icon)');
  const count = buf.readUInt16LE(4);
  assert.ok(count >= 5, `expected several sizes, got ${count}`);

  const seen = [];
  for (let i = 0; i < count; i++) {
    const o = 6 + i * 16;
    const w = buf[o] === 0 ? 256 : buf[o];
    const h = buf[o + 1] === 0 ? 256 : buf[o + 1];
    assert.equal(w, h, 'icons must be square');

    assert.equal(buf.readUInt16LE(o + 4), 1, 'colour planes');
    assert.equal(buf.readUInt16LE(o + 6), 32, 'bits per pixel');

    const bytes = buf.readUInt32LE(o + 8);
    const offset = buf.readUInt32LE(o + 12);
    assert.ok(offset + bytes <= buf.length, `entry ${w}px runs past end of file`);

    // Each entry is a PNG payload; check the signature and the declared size.
    const img = buf.subarray(offset, offset + bytes);
    assert.ok(img.subarray(0, 8).equals(PNG_MAGIC), `entry ${w}px is not a PNG`);
    assert.equal(img.readUInt32BE(16), w, `IHDR width disagrees with directory for ${w}px`);
    assert.equal(img.readUInt32BE(20), h, `IHDR height disagrees with directory for ${w}px`);

    seen.push(w);
  }

  assert.ok(seen.includes(16), 'needs a 16px entry for the title bar');
  assert.ok(seen.includes(32), 'needs a 32px entry for the taskbar');
  assert.ok(seen.includes(256), 'needs a 256px entry for large tiles');
  assert.equal(new Set(seen).size, seen.length, 'duplicate sizes');
});

test('icon.png is a 1024px RGBA image', { skip: have(PNG) ? false : skipReason }, () => {
  const buf = fs.readFileSync(PNG);
  assert.ok(buf.subarray(0, 8).equals(PNG_MAGIC));
  assert.equal(buf.readUInt32BE(16), 1024);
  assert.equal(buf.readUInt32BE(20), 1024);
  assert.equal(buf[24], 8, 'bit depth');
  assert.equal(buf[25], 6, 'colour type must be RGBA so corners stay transparent');
});

test('favicon.svg and the raster generator describe the same artwork', () => {
  const svg = fs.readFileSync(SVG, 'utf8');
  const gen = fs.readFileSync(path.join(process.cwd(), 'scripts', 'make-icons.js'), 'utf8');

  // The shaft and arrowhead coordinates must not drift apart silently.
  assert.ok(svg.includes('M13 45 L25 33 L34 40 L45 24'), 'svg shaft path changed');
  assert.ok(svg.includes('M51 15.5 L50.75 28.12 L39.25 20.12 Z'), 'svg arrowhead changed');

  for (const n of ['13, 45', '25, 33', '34, 40', '45, 24']) {
    assert.ok(gen.includes(`[${n}]`), `generator shaft point ${n} missing`);
  }
  for (const n of ['51, 15.5', '50.75, 28.12', '39.25, 20.12']) {
    assert.ok(gen.includes(`[${n}]`), `generator arrowhead point ${n} missing`);
  }
});
