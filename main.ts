// PNG Squeeze: a lossless PNG compressor (Node 22, standard library only).
// It reads each /input/<id>/image.png (a stored RGBA PNG, 1280x720), and
// writes the same image as the smallest PNG it can: colour-type reduction
// (palette, grey, RGB, grey+alpha, RGBA), per-row filter choice by the
// minimum-sum heuristic, and zlib level 9 under the better of the filtered
// and default deflate strategies. Everything is a pure function of the
// input bytes: two runs write byte-identical files.
//
// Run: MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
import { inflateSync, deflateSync, constants as zlibConstants } from 'node:zlib';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const W = 1280;
const H = 720;

// ---- CRC32 (PNG's chunk checksum) ----
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
function concat(parts) {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

// ---- Decode: the input is a stored colour-type-6 PNG, rows unfiltered. ----
function decodeStoredPng(bytes) {
  if (bytes[0] !== 0x89 || bytes[1] !== 0x50) throw new Error('not a PNG');
  let pos = 8;
  let width = 0;
  let height = 0;
  let colourType = 0;
  const idat = [];
  while (pos < bytes.length) {
    const len = new DataView(bytes.buffer, bytes.byteOffset + pos).getUint32(0);
    const type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
    const data = bytes.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      const dv = new DataView(data.buffer, data.byteOffset);
      width = dv.getUint32(0);
      height = dv.getUint32(4);
      colourType = data[9];
      if (data[8] !== 8 || colourType !== 6) throw new Error(`unexpected input: depth ${data[8]} type ${colourType}`);
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat.map((d) => Buffer.from(d))));
  const stride = width * 4;
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    if (raw[rowStart] !== 0) throw new Error(`input row ${y} is filtered`);
    rgba.set(raw.subarray(rowStart + 1, rowStart + 1 + stride), y * stride);
  }
  return { rgba, width, height };
}

// ---- Filters ----
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}
function filterRow(type, cur, prev, bpp, out) {
  const n = cur.length;
  if (type === 0) {
    out.set(cur);
    return;
  }
  if (type === 1) {
    for (let i = 0; i < n; i += 1) out[i] = cur[i] - (i >= bpp ? cur[i - bpp] : 0);
    return;
  }
  if (type === 2) {
    if (!prev) { out.set(cur); return; }
    for (let i = 0; i < n; i += 1) out[i] = cur[i] - prev[i];
    return;
  }
  if (type === 3) {
    for (let i = 0; i < n; i += 1) {
      const left = i >= bpp ? cur[i - bpp] : 0;
      const up = prev ? prev[i] : 0;
      out[i] = cur[i] - ((left + up) >> 1);
    }
    return;
  }
  for (let i = 0; i < n; i += 1) {
    const left = i >= bpp ? cur[i - bpp] : 0;
    const up = prev ? prev[i] : 0;
    const upLeft = prev && i >= bpp ? prev[i - bpp] : 0;
    out[i] = cur[i] - paeth(left, up, upLeft);
  }
}
function entropyCost(out) {
  // Zero-order entropy of the row, in bytes: a better predictor of what
  // deflate will do with it than the sum of absolute values, which rewards
  // filters that make many small residuals even when they spread the bytes.
  const hist = new Uint32Array(256);
  for (let i = 0; i < out.length; i += 1) hist[out[i]] += 1;
  let bits = 0;
  for (let i = 0; i < 256; i += 1) {
    if (hist[i]) {
      const p = hist[i] / out.length;
      bits -= p * Math.log2(p);
    }
  }
  return (bits * out.length) / 8;
}

function minSum(out) {
  let s = 0;
  for (let i = 0; i < out.length; i += 1) {
    const v = out[i];
    s += v < 128 ? v : 256 - v;
  }
  return s;
}

function luminance(key) {
  return 0.299 * ((key >>> 24) & 0xff) + 0.587 * ((key >>> 16) & 0xff) + 0.114 * ((key >>> 8) & 0xff);
}

// ---- One image: analyse, reduce, filter, deflate, write. ----
function encode(rgba, width, height) {
  const px = width * height;
  // Analyse: distinct colours (cap the count at 257), grey?, alpha?
  const colours = new Map();
  let grey = true;
  let opaque = true;
  for (let i = 0; i < px; i += 1) {
    const o = i * 4;
    const r = rgba[o];
    const g = rgba[o + 1];
    const b = rgba[o + 2];
    const a = rgba[o + 3];
    if (r !== g || g !== b) grey = false;
    if (a !== 255) opaque = false;
    if (colours.size <= 256) {
      const key = ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
      colours.set(key, (colours.get(key) ?? 0) + 1);
    }
  }
  const palette = colours.size <= 256;

  // Build the sample rows for the chosen colour type.
  let colourType;
  let bpp;
  let samples;
  let plte = null;
  let trns = null;
  if (palette) {
    colourType = 3;
    bpp = 1;
    // Order the palette by luminance, not by frequency: neighbouring colours
    // get neighbouring indices, so Sub and Paeth residuals stay small. A
    // frequency order is a trap on photo-like images — two adjacent grey
    // levels can land 200 indices apart and the filters explode.
    const entries = [...colours.keys()].sort((a, b) => luminance(a) - luminance(b) || a - b);
    const indexOf = new Map();
    plte = new Uint8Array(entries.length * 3);
    const alphas = [];
    entries.forEach((key, idx) => {
      indexOf.set(key, idx);
      plte[idx * 3] = (key >>> 24) & 0xff;
      plte[idx * 3 + 1] = (key >>> 16) & 0xff;
      plte[idx * 3 + 2] = (key >>> 8) & 0xff;
      alphas.push(key & 0xff);
    });
    if (alphas.some((a) => a !== 255)) {
      // tRNS lists alpha for the first N entries; trailing 255s are dropped.
      let n = alphas.length;
      while (n > 0 && alphas[n - 1] === 255) n -= 1;
      trns = new Uint8Array(alphas.slice(0, n));
    }
    samples = new Uint8Array(px);
    for (let i = 0; i < px; i += 1) {
      const o = i * 4;
      const key = ((rgba[o] << 24) | (rgba[o + 1] << 16) | (rgba[o + 2] << 8) | rgba[o + 3]) >>> 0;
      samples[i] = indexOf.get(key);
    }
  } else if (grey) {
    if (opaque) {
      colourType = 0;
      bpp = 1;
      samples = new Uint8Array(px);
      for (let i = 0; i < px; i += 1) samples[i] = rgba[i * 4];
    } else {
      colourType = 4;
      bpp = 2;
      samples = new Uint8Array(px * 2);
      for (let i = 0; i < px; i += 1) {
        samples[i * 2] = rgba[i * 4];
        samples[i * 2 + 1] = rgba[i * 4 + 3];
      }
    }
  } else if (opaque) {
    colourType = 2;
    bpp = 3;
    samples = new Uint8Array(px * 3);
    for (let i = 0; i < px; i += 1) {
      samples[i * 3] = rgba[i * 4];
      samples[i * 3 + 1] = rgba[i * 4 + 1];
      samples[i * 3 + 2] = rgba[i * 4 + 2];
    }
  } else {
    colourType = 6;
    bpp = 4;
    samples = rgba;
  }

  // Filter candidates, each a whole filtered stream: per-row minimum-sum,
  // per-row minimum-entropy, all-None and all-Paeth. Every candidate is
  // deflated for real and the smallest wins — the heuristics only nominate.
  const stride = width * bpp;
  const trial = new Uint8Array(stride);
  function buildFiltered(pick) {
    const out = new Uint8Array((stride + 1) * height);
    let prev = null;
    for (let y = 0; y < height; y += 1) {
      const cur = samples.subarray(y * stride, (y + 1) * stride);
      const mo = y * (stride + 1);
      let type = 0;
      if (pick === 'minsum' || pick === 'entropy') {
        let bestCost = Infinity;
        for (let t = 0; t <= 4; t += 1) {
          filterRow(t, cur, prev, bpp, trial);
          const cost = pick === 'minsum' ? minSum(trial) : entropyCost(trial);
          if (cost < bestCost) {
            bestCost = cost;
            type = t;
          }
        }
      } else {
        type = pick;
      }
      filterRow(type, cur, prev, bpp, trial);
      out[mo] = type;
      out.set(trial, mo + 1);
      prev = cur;
    }
    return out;
  }
  const filtered = [buildFiltered('minsum'), buildFiltered('entropy'), buildFiltered(0), buildFiltered(4)];

  // Deflate: level 9, memLevel 9; the filtered strategy is made for filtered
  // data, the default strategy sometimes wins on palette rows. Keep the
  // smallest of every candidate under both strategies.
  const deflate = (data, strategy) => deflateSync(data, { level: 9, memLevel: 9, strategy });
  let best = null;
  for (const f of filtered) {
    for (const s of [zlibConstants.Z_FILTERED, zlibConstants.Z_DEFAULT_STRATEGY]) {
      const c = deflate(f, s);
      if (best === null || c.length < best.length) best = c;
    }
  }

  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = colourType;
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)];
  if (plte) parts.push(chunk('PLTE', plte));
  if (trns) parts.push(chunk('tRNS', trns));
  parts.push(chunk('IDAT', new Uint8Array(best)));
  parts.push(chunk('IEND', new Uint8Array(0)));
  return concat(parts);
}

for (const id of readdirSync(I).sort()) {
  const { rgba, width, height } = decodeStoredPng(new Uint8Array(readFileSync(join(I, id, 'image.png'))));
  if (width !== W || height !== H) throw new Error(`${id}: ${width}x${height}, expected ${W}x${H}`);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), encode(rgba, width, height));
}
