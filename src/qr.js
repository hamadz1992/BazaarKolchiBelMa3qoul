// Small QR Code encoder (byte mode, error correction M, versions 1-6).
// Enough for short pairing links; no external dependency.
const BLOCKS = [null,
  { ec: 10, blocks: 1, data: 16 }, { ec: 16, blocks: 1, data: 28 }, { ec: 26, blocks: 1, data: 44 },
  { ec: 18, blocks: 2, data: 32 }, { ec: 24, blocks: 2, data: 43 }, { ec: 16, blocks: 4, data: 27 }];
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34]];

const EXP = new Array(512), LOG = new Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function reedSolomon(data, ecLen) {
  let gen = [1];
  for (let i = 0; i < ecLen; i++) {
    const next = new Array(gen.length + 1).fill(0);
    gen.forEach((c, j) => { next[j] ^= c; next[j + 1] ^= mul(c, EXP[i]); });
    gen = next;
  }
  const out = new Array(ecLen).fill(0);
  for (const byte of data) {
    const factor = byte ^ out.shift();
    out.push(0);
    gen.slice(1).forEach((c, i) => { out[i] ^= mul(c, factor); });
  }
  return out;
}

function buildCodewords(bytes, version) {
  const { ec, blocks, data } = BLOCKS[version];
  const capacity = blocks * data;
  const bits = [];
  const push = (value, length) => { for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  push(4, 4); push(bytes.length, 8);
  bytes.forEach(b => push(b, 8));
  push(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const words = [];
  for (let i = 0; i < bits.length; i += 8) words.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; words.length < capacity; pad ^= 0xec ^ 0x11) words.push(pad);
  const dataBlocks = [], ecBlocks = [];
  for (let i = 0; i < blocks; i++) {
    const block = words.slice(i * data, (i + 1) * data);
    dataBlocks.push(block); ecBlocks.push(reedSolomon(block, ec));
  }
  const result = [];
  for (let i = 0; i < data; i++) dataBlocks.forEach(b => result.push(b[i]));
  for (let i = 0; i < ec; i++) ecBlocks.forEach(b => result.push(b[i]));
  return result;
}

function makeMatrix(version, codewords, mask) {
  const size = version * 4 + 17;
  const cells = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (r, c, dark) => { cells[r][c] = dark; fixed[r][c] = true; };
  const finder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) for (let dc = -1; dc <= 7; dc++) {
      const r = r0 + dr, c = c0 + dc;
      if (r < 0 || c < 0 || r >= size || c >= size) continue;
      const ring = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
      set(r, c, ring !== 4 && ring !== 2 ? dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 : ring === 2 ? false : false);
    }
    for (let i = 0; i < 7; i++) for (let j = 0; j < 7; j++) {
      const ring = Math.max(Math.abs(i - 3), Math.abs(j - 3));
      set(r0 + i, c0 + j, ring !== 2);
    }
  };
  finder(0, 0); finder(0, size - 7); finder(size - 7, 0);
  for (let i = 8; i < size - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  const pos = ALIGN[version];
  for (const r of pos) for (const c of pos) {
    if (fixed[r][c]) continue;
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
  }
  set(size - 8, 8, true);
  for (let i = 0; i < 9; i++) { fixed[8][i] = true; fixed[i][8] = true; }
  for (let i = 0; i < 8; i++) { fixed[8][size - 1 - i] = true; fixed[size - 1 - i][8] = true; }

  let bit = 0;
  const total = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let n = 0; n < size; n++) for (let k = 0; k < 2; k++) {
      const c = right - k, upward = ((right + 1) & 2) === 0, r = upward ? size - 1 - n : n;
      if (fixed[r][c]) continue;
      let dark = bit < total ? ((codewords[bit >> 3] >>> (7 - (bit & 7))) & 1) === 1 : false;
      bit++;
      const inv = [(r + c) % 2 === 0, r % 2 === 0, c % 3 === 0, (r + c) % 3 === 0, (((r >> 1) + Math.floor(c / 3)) % 2) === 0,
        ((r * c) % 2) + ((r * c) % 3) === 0, (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, ((((r + c) % 2) + ((r * c) % 3)) % 2) === 0][mask];
      cells[r][c] = inv ? !dark : dark;
    }
  }
  // Format information: error correction level M (00) + mask.
  let format = (mask) << 10, rem = format;
  for (let i = 14; i >= 10; i--) if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
  format = ((mask << 10) | rem) ^ 0x5412;
  const f = i => ((format >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i++) cells[i][8] = f(i);
  cells[7][8] = f(6); cells[8][8] = f(7); cells[8][7] = f(8);
  for (let i = 9; i < 15; i++) cells[8][14 - i] = f(i);
  for (let i = 0; i < 8; i++) cells[8][size - 1 - i] = f(i);
  for (let i = 8; i < 15; i++) cells[size - 15 + i][8] = f(i);
  cells[size - 8][8] = true;
  return cells;
}

function penalty(cells) {
  const n = cells.length;
  let score = 0;
  const run = line => {
    let s = 0, count = 1;
    for (let i = 1; i <= line.length; i++) {
      if (i < line.length && line[i] === line[i - 1]) count++;
      else { if (count >= 5) s += count - 2; count = 1; }
    }
    return s;
  };
  for (let i = 0; i < n; i++) { score += run(cells[i]); score += run(cells.map(row => row[i])); }
  for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) {
    const v = cells[r][c];
    if (v === cells[r][c + 1] && v === cells[r + 1][c] && v === cells[r + 1][c + 1]) score += 3;
  }
  const dark = cells.flat().filter(Boolean).length;
  score += Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n)) * 10;
  return score;
}

export function qrMatrix(text) {
  const bytes = Array.from(new TextEncoder().encode(String(text)));
  let version = 1;
  while (version <= 6 && bytes.length + 2 > BLOCKS[version].blocks * BLOCKS[version].data) version++;
  if (version > 6) throw new Error('QR payload is too long');
  const codewords = buildCodewords(bytes, version);
  let best = null, bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const cells = makeMatrix(version, codewords, mask), score = penalty(cells);
    if (score < bestScore) { best = cells; bestScore = score; }
  }
  return best;
}

export function qrSvg(text, { scale = 6, quiet = 4 } = {}) {
  const cells = qrMatrix(text), size = cells.length + quiet * 2;
  let path = '';
  cells.forEach((row, r) => row.forEach((dark, c) => { if (dark) path += `M${c + quiet} ${r + quiet}h1v1h-1z`; }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size * scale}" height="${size * scale}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}
