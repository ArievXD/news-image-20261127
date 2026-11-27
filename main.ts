// news-image-20261127 — "The World in One Day", Friday 27 November 2026.
// Renders a 1024x1024 newspaper infographic (entry.png) with Node 22 stdlib only.
// Architecture (written from scratch for this entry):
//   * Span-table font: every glyph is a list of [row, x0, x1] ink spans on an
//     18-row grid (row 0 = ascender top, rows 6..11 = x-height, row 12 =
//     baseline, rows 13..17 = descender). No outlines, no strokes, no bitmaps:
//     the rasteriser fills horizontal spans straight into the canvas.
//   * Palette canvas: one Uint8Array, one byte per pixel, values index a
//     5-colour palette (paper / ink / red / navy / white).
//   * Justified text engine: greedy word wrap, leftover space distributed
//     across word gaps, centred headlines, per-glyph advances.
//   * PNG writer: RGB, every scanline uses the Up filter, zlib level 9,
//     CRC32 table generated at runtime from the polynomial.
// Usage: MAKEFUN_OUTPUT_DIR=out node main.ts   (writes entry.png there,
//        or ./entry.png when the variable is unset). Deterministic.

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

// ---------------------------------------------------------------- CRC32
// Table built at runtime from the reversed polynomial; no literal table.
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
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

// ---------------------------------------------------------------- PNG
// palette: 0 paper, 1 ink, 2 red, 3 navy, 4 white
const PALETTE = [
  [245, 239, 224],
  [26, 26, 26],
  [176, 32, 32],
  [27, 42, 74],
  [255, 255, 255],
];
function writePng(canvas, w, h, outPath) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  // Every scanline uses the Up filter (type 2): each byte is stored as the
  // difference from the byte above it, which compresses flat colour well.
  const raw = Buffer.alloc(h * (1 + w * 3));
  let prev = new Uint8Array(w * 3); // ORIGINAL rgb of the row above
  for (let y = 0; y < h; y++) {
    const rowStart = y * (1 + w * 3);
    raw[rowStart] = 2;
    const cur = new Uint8Array(w * 3);
    for (let x = 0; x < w; x++) {
      const v = PALETTE[canvas[y * w + x]];
      for (let c = 0; c < 3; c++) {
        cur[x * 3 + c] = v[c];
        raw[rowStart + 1 + x * 3 + c] = (v[c] - prev[x * 3 + c]) & 0xff;
      }
    }
    prev = cur;
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  fs.writeFileSync(outPath, png);
}

// ---------------------------------------------------------------- canvas
const W = 1024;
const H = 1024;
const px = new Uint8Array(W * H); // starts as 0 = paper everywhere
function rect(x, y, w, h, colour) {
  // Round to whole pixels: a Uint8Array drops writes at fractional
  // indices, so unrounded fractional scales would silently lose spans.
  const x0 = Math.max(0, Math.round(x)), y0 = Math.max(0, Math.round(y));
  const x1 = Math.min(W, Math.round(x + w)), y1 = Math.min(H, Math.round(y + h));
  for (let yy = y0; yy < y1; yy++) {
    const base = yy * W;
    for (let xx = x0; xx < x1; xx++) px[base + xx] = colour;
  }
}
function rule(x, y, w, h, colour) { rect(x, y, w, h, colour); }

// ---------------------------------------------------------------- font
// Grid: 18 rows (0..17). Row 0 = ascender top, rows 1..11 = cap height,
// rows 6..11 = x-height, row 12 = baseline, rows 13..17 = descender.
// A glyph is { a: advance, s: [[row, x0, x1], ...] } with x1 exclusive.
// Spans were hand-drawn so the known problem glyphs read correctly:
//   m: flat crowns, middle stem at crown height; f: candy-cane hook + long
//   crossbar; t: straight stem, flat top, NO hook; y: descender curls left;
//   i: 2x2 closed dot; apostrophe: long diagonal; p: bowl on the baseline
//   with the stem DESCENDING; g: descender curls LEFT (never right like q);
//   6: curved top hook, no straight ascender; $: S-curve with a vertical
//   bar through it; q: bowl on the baseline, stem descending on the RIGHT.
const GLYPHS = {};
function G(ch, adv, spans) { GLYPHS[ch] = { a: adv, s: spans }; }

// --- lowercase ---
G("a", 10, [[6,2,8],[7,1,3],[7,6,9],[8,1,3],[8,6,9],[9,1,9],[10,1,3],[10,6,9],[11,2,8]]);
G("b", 10, [[0,1,3],[1,1,3],[2,1,3],[3,1,3],[4,1,3],[5,1,3],[6,1,8],[7,1,3],[7,6,9],[8,1,3],[8,6,9],[9,1,9],[10,1,3],[10,6,9],[11,2,8]]);
G("c", 9, [[6,2,8],[7,1,3],[8,1,3],[9,1,3],[10,1,3],[11,2,8]]);
G("d", 10, [[0,7,9],[1,7,9],[2,7,9],[3,7,9],[4,7,9],[5,7,9],[6,2,8],[7,1,3],[7,6,9],[8,1,3],[8,6,9],[9,1,9],[10,1,3],[10,6,9],[11,2,8]]);
G("e", 9, [[6,2,8],[7,1,3],[8,1,3],[9,1,9],[10,1,3],[11,2,8]]);
G("f", 9, [[0,6,8],[1,5,8],[2,4,6],[3,4,6],[4,4,6],[5,2,9],[6,4,6],[7,4,6],[8,4,6],[9,4,6],[10,4,6],[11,4,6]]);
G("g", 10, [[6,2,8],[7,1,3],[7,6,9],[8,1,3],[8,6,9],[9,1,9],[10,1,3],[10,6,9],[11,2,8],[12,6,9],[13,6,9],[14,6,9],[15,2,9],[16,1,5]]);
G("h", 10, [[0,1,3],[1,1,3],[2,1,3],[3,1,3],[4,1,3],[5,1,3],[6,1,9],[7,1,3],[7,7,9],[8,1,3],[8,7,9],[9,1,3],[9,7,9],[10,1,3],[10,7,9],[11,1,3],[11,7,9]]);
G("i", 8, [[2,4,6],[3,4,6],[6,4,6],[7,4,6],[8,4,6],[9,4,6],[10,4,6],[11,4,6]]);
G("j", 8, [[2,5,7],[3,5,7],[6,5,7],[7,5,7],[8,5,7],[9,5,7],[10,5,7],[11,5,7],[12,5,7],[13,5,7],[14,5,7],[15,2,7],[16,1,5]]);
G("k", 10, [[0,1,3],[1,1,3],[2,1,3],[3,1,3],[4,1,3],[5,1,3],[6,1,3],[6,6,8],[7,1,3],[7,5,7],[8,1,3],[8,3,6],[9,1,3],[9,4,7],[10,1,3],[10,5,8],[11,1,3],[11,6,9]]);
G("l", 6, [[0,2,4],[1,2,4],[2,2,4],[3,2,4],[4,2,4],[5,2,4],[6,2,4],[7,2,4],[8,2,4],[9,2,4],[10,2,4],[11,2,4]]);
G("m", 12, [[6,1,11],[7,1,3],[7,5,7],[7,9,11],[8,1,3],[8,5,7],[8,9,11],[9,1,3],[9,5,7],[9,9,11],[10,1,3],[10,5,7],[10,9,11],[11,1,3],[11,5,7],[11,9,11]]);
G("n", 10, [[6,1,9],[7,1,3],[7,7,9],[8,1,3],[8,7,9],[9,1,3],[9,7,9],[10,1,3],[10,7,9],[11,1,3],[11,7,9]]);
G("o", 10, [[6,2,8],[7,1,3],[7,7,9],[8,1,3],[8,7,9],[9,1,3],[9,7,9],[10,1,3],[10,7,9],[11,2,8]]);
G("p", 10, [[6,1,8],[7,1,3],[7,6,9],[8,1,3],[8,6,9],[9,1,9],[10,1,3],[10,6,9],[11,1,3],[11,2,8],[12,1,3],[13,1,3],[14,1,3],[15,1,3],[16,1,3],[17,1,3]]);
G("q", 10, [[6,2,8],[7,1,3],[7,7,9],[8,1,3],[8,7,9],[9,1,9],[10,1,3],[10,7,9],[11,2,8],[12,7,9],[13,7,9],[14,7,9],[15,7,9],[16,7,9],[17,7,9]]);
G("r", 9, [[6,1,8],[7,1,3],[7,6,8],[8,1,3],[8,6,8],[9,1,3],[10,1,3],[11,1,3]]);
G("s", 9, [[6,2,8],[7,1,3],[8,1,4],[9,2,8],[10,6,9],[11,2,8]]);
G("t", 9, [[1,4,6],[2,4,6],[3,4,6],[4,4,6],[5,1,9],[6,4,6],[7,4,6],[8,4,6],[9,4,6],[10,4,6],[11,4,7]]);
G("u", 10, [[6,1,3],[6,7,9],[7,1,3],[7,7,9],[8,1,3],[8,7,9],[9,1,3],[9,7,9],[10,1,3],[10,7,9],[11,2,8]]);
G("v", 10, [[6,1,3],[6,7,9],[7,1,3],[7,7,9],[8,2,4],[8,6,8],[9,3,5],[9,5,7],[10,3,6],[11,4,6]]);
G("w", 12, [[6,1,3],[6,5,7],[6,9,11],[7,1,3],[7,5,7],[7,9,11],[8,2,4],[8,5,7],[8,8,10],[9,2,4],[9,6,8],[10,3,5],[10,6,8],[11,4,7]]);
G("x", 10, [[6,1,3],[6,7,9],[7,2,4],[7,6,8],[8,3,6],[9,3,6],[10,2,4],[10,6,8],[11,1,3],[11,7,9]]);
G("y", 10, [[6,1,3],[6,7,9],[7,1,3],[7,7,9],[8,2,4],[8,6,8],[9,3,5],[9,5,7],[10,4,6],[11,5,7],[12,5,7],[13,5,7],[14,5,7],[15,2,7],[16,1,5]]);
G("z", 10, [[6,1,9],[7,7,9],[8,5,8],[9,3,6],[10,1,4],[11,1,9]]);

// --- uppercase ---
G("A", 11, [[1,4,7],[2,3,8],[3,2,4],[3,7,9],[4,1,3],[4,8,10],[5,1,3],[5,8,10],[6,1,10],[7,1,3],[7,8,10],[8,1,3],[8,8,10],[9,1,3],[9,8,10],[10,1,3],[10,8,10],[11,1,3],[11,8,10]]);
G("B", 11, [[1,1,9],[2,1,3],[2,7,10],[3,1,3],[3,7,10],[4,1,3],[4,7,10],[5,1,9],[6,1,3],[6,7,10],[7,1,3],[7,7,10],[8,1,3],[8,7,10],[9,1,3],[9,7,10],[10,1,3],[10,7,10],[11,1,9]]);
G("C", 10, [[1,3,9],[2,1,4],[3,1,3],[4,1,3],[5,1,3],[6,1,3],[7,1,3],[8,1,3],[9,1,3],[10,1,4],[11,3,9]]);
G("D", 11, [[1,1,8],[2,1,3],[2,7,10],[3,1,3],[3,8,11],[4,1,3],[4,8,11],[5,1,3],[5,8,11],[6,1,3],[6,8,11],[7,1,3],[7,8,11],[8,1,3],[8,8,11],[9,1,3],[9,7,10],[10,1,3],[10,7,10],[11,1,8]]);
G("E", 11, [[1,1,10],[2,1,3],[3,1,3],[4,1,3],[5,1,8],[6,1,8],[7,1,3],[8,1,3],[9,1,3],[10,1,3],[11,1,10]]);
G("F", 11, [[1,1,10],[2,1,3],[3,1,3],[4,1,3],[5,1,8],[6,1,8],[7,1,3],[8,1,3],[9,1,3],[10,1,3],[11,1,3]]);
G("G", 11, [[1,3,9],[2,1,4],[3,1,3],[4,1,3],[5,1,3],[6,1,3],[6,6,10],[7,1,3],[7,7,9],[8,1,3],[8,7,9],[9,1,3],[9,7,9],[10,1,4],[10,6,10],[11,3,9]]);
G("H", 11, [[1,1,3],[1,8,10],[2,1,3],[2,8,10],[3,1,3],[3,8,10],[4,1,3],[4,8,10],[5,1,3],[5,8,10],[6,1,10],[7,1,3],[7,8,10],[8,1,3],[8,8,10],[9,1,3],[9,8,10],[10,1,3],[10,8,10],[11,1,3],[11,8,10]]);
G("I", 11, [[1,1,10],[2,4,7],[3,4,7],[4,4,7],[5,4,7],[6,4,7],[7,4,7],[8,4,7],[9,4,7],[10,4,7],[11,1,10]]);
G("J", 11, [[1,5,10],[2,7,10],[3,7,10],[4,7,10],[5,7,10],[6,7,10],[7,7,10],[8,7,10],[9,4,10],[10,1,5],[11,1,3]]);
G("K", 11, [[1,1,3],[1,7,10],[2,1,3],[2,6,9],[3,1,3],[3,5,8],[4,1,3],[4,4,7],[5,1,3],[5,3,6],[6,1,3],[6,2,5],[7,1,3],[7,3,6],[8,1,3],[8,4,7],[9,1,3],[9,5,8],[10,1,3],[10,6,9],[11,1,3],[11,7,10]]);
G("L", 11, [[1,1,3],[2,1,3],[3,1,3],[4,1,3],[5,1,3],[6,1,3],[7,1,3],[8,1,3],[9,1,3],[10,1,3],[11,1,10]]);
G("M", 12, [[1,1,11],[2,1,3],[2,5,7],[2,9,11],[3,1,3],[3,5,7],[3,9,11],[4,1,3],[4,4,8],[4,9,11],[5,1,3],[5,4,8],[5,9,11],[6,1,3],[6,5,7],[6,9,11],[7,1,3],[7,9,11],[8,1,3],[8,9,11],[9,1,3],[9,9,11],[10,1,3],[10,9,11],[11,1,3],[11,9,11]]);
G("N", 12, [[1,1,3],[1,9,11],[2,1,3],[2,3,5],[2,9,11],[3,1,3],[3,4,6],[3,9,11],[4,1,3],[4,4,6],[4,9,11],[5,1,3],[5,5,7],[5,9,11],[6,1,3],[6,5,7],[6,9,11],[7,1,3],[7,6,8],[7,9,11],[8,1,3],[8,6,8],[8,9,11],[9,1,3],[9,7,9],[9,9,11],[10,1,3],[10,7,9],[10,9,11],[11,1,3],[11,9,11]]);
G("O", 12, [[1,3,9],[2,1,4],[2,8,11],[3,1,3],[3,9,11],[4,1,3],[4,9,11],[5,1,3],[5,9,11],[6,1,3],[6,9,11],[7,1,3],[7,9,11],[8,1,3],[8,9,11],[9,1,3],[9,9,11],[10,1,4],[10,8,11],[11,3,9]]);
G("P", 11, [[1,1,9],[2,1,3],[2,7,10],[3,1,3],[3,7,10],[4,1,3],[4,7,10],[5,1,9],[6,1,3],[7,1,3],[8,1,3],[9,1,3],[10,1,3],[11,1,3]]);
G("Q", 13, [[1,3,9],[2,1,4],[2,8,11],[3,1,3],[3,9,11],[4,1,3],[4,9,11],[5,1,3],[5,9,11],[6,1,3],[6,9,11],[7,1,3],[7,9,11],[8,1,3],[8,9,11],[9,1,3],[9,8,11],[10,1,4],[10,8,11],[11,3,9],[11,10,12]]);
G("R", 13, [[1,1,9],[2,1,3],[2,7,10],[3,1,3],[3,7,10],[4,1,3],[4,7,10],[5,1,9],[6,1,3],[6,4,7],[7,1,3],[7,5,8],[8,1,3],[8,6,9],[9,1,3],[9,7,10],[10,1,3],[10,8,11],[11,1,3],[11,9,12]]);
G("S", 11, [[1,3,9],[2,1,4],[3,1,3],[4,1,4],[5,2,9],[6,3,9],[7,8,10],[8,8,10],[9,7,10],[10,8,10],[11,3,9]]);
G("T", 12, [[1,1,11],[2,5,7],[3,5,7],[4,5,7],[5,5,7],[6,5,7],[7,5,7],[8,5,7],[9,5,7],[10,5,7],[11,5,7]]);
G("U", 11, [[1,1,3],[1,8,10],[2,1,3],[2,8,10],[3,1,3],[3,8,10],[4,1,3],[4,8,10],[5,1,3],[5,8,10],[6,1,3],[6,8,10],[7,1,3],[7,8,10],[8,1,3],[8,8,10],[9,1,3],[9,8,10],[10,1,3],[10,8,10],[11,2,9]]);
G("V", 12, [[1,1,3],[1,9,11],[2,1,3],[2,9,11],[3,2,4],[3,8,10],[4,2,4],[4,8,10],[5,3,5],[5,7,9],[6,3,5],[6,7,9],[7,4,6],[7,6,8],[8,4,7],[9,4,7],[10,5,7],[11,5,7]]);
G("W", 12, [[1,1,3],[1,5,7],[1,9,11],[2,1,3],[2,5,7],[2,9,11],[3,1,3],[3,5,7],[3,9,11],[4,1,3],[4,5,7],[4,9,11],[5,2,4],[5,5,7],[5,8,10],[6,2,4],[6,5,7],[6,8,10],[7,2,4],[7,6,8],[8,3,5],[8,6,8],[9,3,5],[9,6,8],[10,4,6],[11,4,6]]);
G("X", 12, [[1,1,3],[1,9,11],[2,2,4],[2,8,10],[3,3,5],[3,7,9],[4,4,6],[4,6,8],[5,5,7],[6,5,7],[7,4,6],[7,6,8],[8,3,5],[8,7,9],[9,2,4],[9,8,10],[10,1,3],[10,9,11],[11,1,3],[11,9,11]]);
G("Y", 12, [[1,1,3],[1,9,11],[2,2,4],[2,8,10],[3,3,5],[3,7,9],[4,4,6],[4,6,8],[5,5,7],[6,5,7],[7,5,7],[8,5,7],[9,5,7],[10,5,7],[11,5,7]]);
G("Z", 12, [[1,1,11],[2,9,11],[3,8,10],[4,7,9],[5,6,8],[6,5,7],[7,4,6],[8,3,5],[9,2,4],[10,1,3],[11,1,11]]);

// --- digits ---
G("0", 10, [[1,3,8],[2,1,3],[2,7,9],[3,1,3],[3,7,9],[4,1,3],[4,7,9],[5,1,3],[5,7,9],[6,1,3],[6,7,9],[7,1,3],[7,7,9],[8,1,3],[8,7,9],[9,1,3],[9,7,9],[10,1,3],[10,7,9],[11,3,8]]);
G("1", 10, [[1,4,6],[2,5,7],[3,5,7],[4,5,7],[5,5,7],[6,5,7],[7,5,7],[8,5,7],[9,5,7],[10,5,7],[11,3,9]]);
G("2", 11, [[1,2,8],[2,1,3],[2,7,9],[3,7,9],[4,6,9],[5,4,7],[6,3,6],[7,2,4],[8,1,3],[9,1,3],[10,1,3],[11,1,10]]);
G("3", 11, [[1,2,9],[2,7,10],[3,7,10],[4,7,10],[5,3,9],[6,4,9],[7,7,10],[8,7,10],[9,7,10],[10,7,10],[11,2,9]]);
G("4", 11, [[1,7,9],[2,6,9],[3,5,8],[4,4,7],[5,3,6],[6,1,10],[7,7,9],[8,7,9],[9,7,9],[10,7,9],[11,7,9]]);
G("5", 10, [[1,1,9],[2,1,3],[3,1,3],[4,1,3],[5,1,8],[6,2,9],[7,7,9],[8,7,9],[9,7,9],[10,1,3],[10,7,9],[11,2,8]]);
G("6", 10, [[1,6,9],[2,4,7],[3,3,5],[4,2,4],[5,1,3],[6,1,9],[7,1,3],[7,7,9],[8,1,3],[8,7,9],[9,1,9],[10,1,3],[10,7,9],[11,2,8]]);
G("7", 11, [[1,1,10],[2,8,10],[3,7,9],[4,6,8],[5,5,7],[6,5,7],[7,4,6],[8,4,6],[9,3,5],[10,3,5],[11,3,5]]);
G("8", 10, [[1,3,8],[2,1,3],[2,7,9],[3,1,3],[3,7,9],[4,1,3],[4,7,9],[5,2,8],[6,3,8],[7,1,3],[7,7,9],[8,1,3],[8,7,9],[9,1,3],[9,7,9],[10,1,3],[10,7,9],[11,3,8]]);
G("9", 10, [[1,2,8],[2,1,3],[2,7,9],[3,1,3],[3,7,9],[4,1,3],[4,7,9],[5,2,8],[6,7,9],[7,7,9],[8,7,9],[9,6,9],[10,4,8],[11,3,6]]);

// --- punctuation ---
G(".", 8, [[10,4,6],[11,4,6]]);
G(",", 8, [[10,4,6],[11,4,6],[12,4,6],[13,3,5],[14,2,4]]);
G("'", 8, [[1,6,8],[2,5,7],[3,4,6],[4,3,5]]);
G('"', 10, [[1,2,4],[2,2,4],[1,6,8],[2,6,8]]);
G("-", 8, [[8,1,7]]);
G("—", 13, [[8,1,12]]);
G(":", 8, [[6,4,6],[7,4,6],[10,4,6],[11,4,6]]);
G(";", 8, [[6,4,6],[7,4,6],[10,4,6],[11,4,6],[12,4,6],[13,3,5],[14,2,4]]);
G("!", 8, [[1,4,6],[2,4,6],[3,4,6],[4,4,6],[5,4,6],[6,4,6],[7,4,6],[8,4,6],[10,4,6],[11,4,6]]);
G("?", 10, [[1,3,8],[2,2,4],[2,7,9],[3,7,9],[4,7,9],[5,4,7],[6,4,6],[7,4,6],[10,4,6],[11,4,6]]);
G("$", 11, [[0,4,6],[1,3,9],[2,1,4],[3,1,3],[4,1,4],[5,2,9],[6,3,9],[7,4,6],[8,4,6],[9,7,10],[10,8,10],[11,3,9],[12,4,6]]);
G("(", 9, [[1,6,8],[2,4,6],[3,3,5],[4,2,4],[5,2,4],[6,2,4],[7,2,4],[8,2,4],[9,3,5],[10,4,6],[11,6,8]]);
G(")", 9, [[1,2,4],[2,4,6],[3,5,7],[4,6,8],[5,6,8],[6,6,8],[7,6,8],[8,6,8],[9,5,7],[10,4,6],[11,2,4]]);
G("/", 10, [[1,8,10],[2,7,9],[3,6,8],[4,5,7],[5,4,6],[6,4,6],[7,3,5],[8,2,4],[9,1,3],[10,1,3],[11,0,2]]);
G(" ", 6, []);
G("–", 10, [[8,1,9]]);

// ---------------------------------------------------------------- text engine
// Anisotropic scales: xs multiplies unit widths, ys multiplies unit heights.
// Body copy runs condensed (xs < ys) like a newspaper face.
function glyphOf(ch) {
  const g = GLYPHS[ch];
  if (!g) throw new Error("missing glyph: " + JSON.stringify(ch));
  return g;
}
function textWidth(text, xs) {
  let w = 0;
  for (const ch of text) w += glyphOf(ch).a * xs;
  return w;
}
// Stamp one glyph's spans into the canvas at (x, yTop) where yTop is the
// pixel row of grid row 0.
function drawGlyph(ch, x, yTop, xs, ys, colour) {
  const g = glyphOf(ch);
  for (const [row, x0, x1] of g.s) {
    const yy0 = yTop + row * ys;
    const xx0 = x + x0 * xs;
    const w = (x1 - x0) * xs;
    rect(xx0, yy0, w, ys, colour);
  }
  return g.a * xs;
}
function drawWord(word, x, yTop, xs, ys, colour) {
  let cx = x;
  for (const ch of word) cx += drawGlyph(ch, cx, yTop, xs, ys, colour);
  return cx;
}
function drawText(text, x, yTop, xs, ys, colour) {
  return drawWord(text, x, yTop, xs, ys, colour);
}
// Greedy word wrap. Returns lines of words; each line fits maxWidth.
function wrapWords(text, maxWidth, xs) {
  const words = text.split(" ");
  const lines = [];
  let line = "";
  for (const w of words) {
    const trial = line ? line + " " + w : w;
    if (textWidth(trial, xs) <= maxWidth || !line) line = trial;
    else { lines.push(line); line = w; }
  }
  if (line) lines.push(line);
  return lines;
}
// Draw a justified paragraph: extra space spread across word gaps.
function drawPara(text, x, yTop, maxWidth, xs, ys, colour, lineGap) {
  const lines = wrapWords(text, maxWidth, xs);
  let y = yTop;
  for (let i = 0; i < lines.length; i++) {
    const words = lines[i].split(" ");
    const wordsW = words.reduce((s, w) => s + textWidth(w, xs), 0);
    const gaps = words.length - 1;
    const spaceW = textWidth(" ", xs);
    let extra = 0;
    // Spread only the leftover AFTER the normal spaces, so the line
    // still ends exactly at maxWidth.
    if (gaps > 0 && i < lines.length - 1)
      extra = Math.max(0, (maxWidth - wordsW - gaps * spaceW) / gaps);
    let cx = x;
    for (let j = 0; j < words.length; j++) {
      cx = drawWord(words[j], cx, y, xs, ys, colour);
      if (j < gaps) cx += textWidth(" ", xs) + extra;
    }
    y += 18 * ys + lineGap;
  }
  return y;
}
function drawCentered(text, cx, yTop, xs, ys, colour) {
  const w = textWidth(text, xs);
  return drawText(text, cx - w / 2, yTop, xs, ys, colour);
}
function drawCenteredLines(lines, cx, yTop, xs, ys, colour, lineGap) {
  let y = yTop;
  for (const ln of lines) {
    drawCentered(ln, cx, y, xs, ys, colour);
    y += 18 * ys + lineGap;
  }
  return y;
}
// Draw centred paragraph lines (no justification), returns end y.
function drawCenteredPara(text, cx, yTop, maxWidth, xs, ys, colour, lineGap) {
  const lines = wrapWords(text, maxWidth, xs);
  return drawCenteredLines(lines, cx, yTop, xs, ys, colour, lineGap);
}

// ---------------------------------------------------------------- layout
const MX = 64;                 // side margin
const CW = W - 2 * MX;         // content width = 896
const CX = W / 2;              // page centre x

function supportBlock(y, label, headline, body) {
  // Headline: red label + black rest, one line.
  let cx = MX;
  cx = drawText(label + " — ", cx, y, 1.5, 2, 2);
  drawText(headline, cx, y, 1.5, 2, 1);
  const bodyY = drawPara(body, MX, y + 40, CW, 1, 1.75, 1, 0);
  return bodyY + 2; // gap to next block
}

function alsoItem(y, label, text) {
  let cx = MX + 14;
  cx = drawText(label + " — ", cx, y, 1, 1.5, 2);
  drawText(text, cx, y, 1, 1.5, 1);
  return y + 27;
}

function compose() {
  let y = 26;
  rule(MX, y, CW, 3, 1); y += 4;
  // Masthead title
  drawCentered("THE WORLD IN ONE DAY", CX, y, 4, 4, 1);
  y += 18 * 4 + 6; // 78
  // Dateline row
  drawText("VOL. I — No. 332", MX, y, 1.25, 1.5, 1);
  drawCentered("FRIDAY, 27 NOVEMBER 2026", CX, y, 1.5, 2, 1);
  const right = "ONE DAY, ONE PAGE";
  drawText(right, W - MX - textWidth(right, 1.25), y, 1.25, 1.5, 1);
  y += 18 * 2 + 6; // 42
  rule(MX, y, CW, 4, 1); y += 7;
  rule(MX, y, CW, 2, 1); y += 8;
  // Kicker
  drawCentered("KUWAIT — IRAN BLAMED, TEHRAN DENIES", CX, y, 1.5, 2, 2);
  y += 18 * 2 + 4; // 40
  // Lead headline (balanced manual break)
  y = drawCenteredLines(
    ["TWO ITALIANS KILLED", "IN KUWAIT DRONE STRIKE"],
    CX, y, 2.5, 4, 1, 2);
  y += 4;
  // Dek (centred, 2 lines)
  y = drawCenteredPara(
    "Two Rheinmetall Italia technicians died of their wounds after a drone strike hit a Skyguard air-defence site in Kuwait on Thursday. Rome and Kuwait blame Iran; Tehran denies it and offers a joint inquiry.",
    CX, y, CW, 1, 2, 1, 0);
  y += 4;
  // Stat band
  const bandY = y;
  rect(MX, bandY, CW, 70, 3);
  const stats = [
    ["2", "KILLED"],
    ["4", "WOUNDED"],
    ["9", "HURT IN BANGKOK"],
    ["$49BN", "LOAN STALLED"],
  ];
  for (let i = 0; i < 4; i++) {
    const cellX = MX + i * (CW / 4);
    drawCentered(stats[i][0], cellX + CW / 8, bandY + 6, 2, 2.5, 4);
    drawCentered(stats[i][1], cellX + CW / 8, bandY + 50, 1, 1.25, 4);
    if (i > 0) rect(cellX, bandY + 8, 2, 54, 4);
  }
  y = bandY + 70 + 4;
  rule(MX, y, CW, 2, 1); y += 4;
  // Supports
  y = supportBlock(y,
    "BANGKOK",
    "BLAST AT REFINERY HURTS NINE",
    "An explosion and fire at Bangchak's Phra Khanong refinery injured at least nine people, three critically, on Thursday. The blaze was out in about 30 minutes and all units were shut.");
  y = supportBlock(y,
    "EUROPE",
    "EU SUMMIT ENDS WITH NO BUDGET DEAL",
    "After more than 12 hours of talks, EU leaders failed to agree on the 2028-2034 budget or a $49 billion loan for Ukraine. Macron set an end-of-year deadline; leaders meet again on Dec. 17-18.");
  y = supportBlock(y,
    "GAZA",
    "ISRAELI STRIKES KILL 10 IN GAZA",
    "Five strikes and a shooting overnight killed 10 Palestinians, hospital officials said. A Deir al-Balah strike killed Hamas official Khaled Abu Nada and his wife; Hamas is weighing a response.");
  // Also today
  drawText("ALSO TODAY", MX, y, 1.5, 2, 2);
  y += 18 * 2 + 4;
  y = alsoItem(y, "ECB", "Eurozone leaders pick Spain's Hernandez de Cos to succeed Lagarde in February.");
  y = alsoItem(y, "KOREA", "Kim vows more nuclear weapons after touring two nuclear-material plants.");
  y = alsoItem(y, "CHESS", "Game 3 ends in a 60-move draw; match level 1.5-1.5, Friday a rest day.");
  y += 4;
  rule(MX, y, CW, 2, 1); y += 6;
  drawCentered("THE WORLD IN ONE DAY — FRIDAY, 27 NOVEMBER 2026", CX, y, 1, 1.25, 1);
  y += 18 * 1.25 + 4;
  console.error("final y = " + y + " (page height " + H + ")");
  if (y > H) throw new Error("layout overflow: final y " + y + " > " + H);
}

// Alphabet test sheet: every glyph at large scale, for visual font QC.
function alphabetSheet() {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.,'\"-—:;!?$()/ ";
  let y = 30;
  for (let row = 0; row < Math.ceil(chars.length / 16); row++) {
    const slice = chars.slice(row * 16, row * 16 + 16);
    let x = 40;
    for (const ch of slice) {
      x += drawGlyph(ch, x, y, 3, 3, 1) + 12;
    }
    y += 18 * 3 + 16;
  }
  console.error("alphabet sheet rows end y = " + y);
}

function main() {
  const outDir = process.env.MAKEFUN_OUTPUT_DIR || ".";
  const outPath = path.join(outDir, "entry.png");
  if (process.env.TEST_ALPHABET === "1") {
    alphabetSheet();
    writePng(px, W, H, path.join(outDir, "alphabet.png"));
    console.error("wrote " + path.join(outDir, "alphabet.png"));
    return;
  }
  compose();
  writePng(px, W, H, outPath);
  console.error("wrote " + outPath);
}
main();
