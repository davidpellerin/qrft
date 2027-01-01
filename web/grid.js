// Dense colour grid: turns packets into an image and camera images back into
// packets. Used by the sender page, the receiver page and the tests.
//
// A grid is cols x rows square cells:
//   - each corner holds a version 1 QR code reading "QRFT1 <corner> <cols> <rows>",
//     which gives the receiver the grid's size and rough position
//   - markers (a black cell in a white 3x3 square) sit on a regular lattice;
//     they correct lens distortion and give local black and white levels
//   - the 3 cells under each marker are palette samples, cycling through all 8
//     colours, so the receiver learns what each colour looks like on camera
//   - all other cells carry 3 bits each: red, green and blue on or off
//
// A picture grid gives up green, which makes up most of the brightness we see, to
// show a picture. Its cells carry 2 bits each, and its QR codes end in " P".
//
// A grid can also leave a hole in the middle for a logo. No data goes there, so the
// logo costs no error correction. The QR codes then end in " H" (or " G" in a
// picture grid) and the hole's width and height, one base 36 digit each, in
// fiftieths of the grid's.
//
// Packets fill the data cells in reading order, so each one is a horizontal
// band that succeeds or fails alone. A packet is 4 interleaved RS(255,207)
// codewords, each able to fix 24 wrong bytes.
(function (root) {
  'use strict';
  const CORNER = 21, RESERVED = 24, SPACING = 14;
  const MARGIN = 2; // white cells around a logo, so that blur can't mix it with the data
  const CODEWORDS = 4, CW_LEN = 255, PARITY = 48;
  const CODED = CODEWORDS * CW_LEN;
  const PACKET = CODEWORDS * (CW_LEN - PARITY); // bytes before error correction

  // --- Reed-Solomon over GF(256), polynomial 0x11d ---

  const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i++) {
    EXP[i] = EXP[i + 255] = x;
    LOG[x] = i;
    x = x << 1 ^ (x & 0x80 ? 0x11d : 0);
  }
  const mul = (a, b) => a && b ? EXP[LOG[a] + LOG[b]] : 0;
  const inv = a => EXP[255 - LOG[a]];

  // TIMES[i * 256 + a] is a times the i-th root, to keep the syndrome loop tight.
  const TIMES = new Uint8Array(PARITY * 256);
  for (let i = 0; i < PARITY; i++) for (let a = 0; a < 256; a++) TIMES[i * 256 + a] = mul(a, EXP[i]);

  // Generator polynomial, highest power first, leading 1 omitted.
  function generator(parity) {
    let g = [1];
    for (let i = 0; i < parity; i++) {
      const next = [...g, 0];
      g.forEach((c, j) => { next[j + 1] ^= mul(c, EXP[i]); });
      g = next;
    }
    return Uint8Array.from(g.slice(1));
  }
  const GEN = generator(PARITY);

  // PRODUCTS[a * 256 + b] is a times b, to keep encoding fast.
  const PRODUCTS = new Uint8Array(65536);
  for (let a = 0; a < 256; a++) for (let b = 0; b < 256; b++) PRODUCTS[a << 8 | b] = mul(a, b);

  // Fills in the check bytes at the end of a codeword.
  function rsEncode(cw, gen = GEN) {
    const parity = gen.length, length = cw.length - parity, rem = new Uint8Array(cw.length);
    rem.set(cw.subarray(0, length));
    for (let i = 0; i < length; i++) {
      const row = rem[i] << 8;
      if (row) for (let j = 0; j < parity; j++) rem[i + 1 + j] ^= PRODUCTS[row | gen[j]];
    }
    cw.set(rem.subarray(length), length);
  }

  // Corrects a codeword in place. Returns the number of bytes fixed, or -1.
  function rsDecode(cw) {
    const syn = new Uint8Array(PARITY);
    let bad = 0;
    for (let i = 0; i < PARITY; i++) {
      const row = i << 8;
      let s = 0;
      for (let j = 0; j < CW_LEN; j++) s = TIMES[row | s] ^ cw[j];
      syn[i] = s;
      bad |= s;
    }
    if (!bad) return 0;

    // Berlekamp-Massey: error locator, lowest power first.
    let loc = [1], prev = [1], errors = 0, shift = 1, prevDelta = 1;
    for (let n = 0; n < PARITY; n++) {
      let delta = syn[n];
      for (let i = 1; i <= errors; i++) delta ^= mul(loc[i] || 0, syn[n - i]);
      if (!delta) { shift++; continue; }
      const scale = mul(delta, inv(prevDelta));
      const next = loc.slice();
      while (next.length < prev.length + shift) next.push(0);
      prev.forEach((c, i) => { next[i + shift] ^= mul(c, scale); });
      if (2 * errors <= n) {
        prev = loc; prevDelta = delta; errors = n + 1 - errors; shift = 1;
      } else {
        shift++;
      }
      loc = next;
    }
    if (errors > PARITY / 2) return -1;

    const evaluator = new Uint8Array(PARITY);
    for (let i = 0; i < PARITY; i++) {
      for (let j = 0; j <= i && j < loc.length; j++) evaluator[i] ^= mul(loc[j], syn[i - j]);
    }
    const fixes = [];
    for (let power = 0; power < CW_LEN; power++) {
      const x = (255 - power) % 255; // log of the inverse error position
      let value = 0, derivative = 0;
      for (let i = 0; i < loc.length; i++) {
        if (!loc[i]) continue;
        const term = EXP[(LOG[loc[i]] + x * i) % 255];
        value ^= term;
        if (i & 1) derivative ^= term;
      }
      if (value) continue;
      if (!derivative) return -1;
      let top = 0;
      for (let i = 0; i < PARITY; i++) {
        if (evaluator[i]) top ^= EXP[(LOG[evaluator[i]] + x * i) % 255];
      }
      // `derivative` is x·loc'(x), which absorbs Forney's X factor.
      fixes.push([CW_LEN - 1 - power, mul(top, inv(derivative))]);
    }
    if (fixes.length !== errors) return -1;
    for (const [at, value] of fixes) cw[at] ^= value;
    return errors;
  }

  // --- Layout ---

  const DATA = 0, FIXED = 1;
  let cachedLayout = null;

  function lattice(n) {
    const steps = Math.max(1, Math.round((n - 4) / SPACING));
    return Array.from({ length: steps + 1 }, (_, i) => 1 + Math.round(i * (n - 4) / steps));
  }

  // Returns the size of hole that suits a logo of the given shape (width / height),
  // as the two digits that go in the QR codes. It takes about a tenth of the grid.
  function holeFor(cols, rows, shape) {
    const wide = Math.min(Math.sqrt(0.08 * cols * rows * shape), 0.5 * cols, 0.4 * rows * shape);
    const digit = (cells, all) => Math.min(35, Math.ceil((cells + 2 * MARGIN) / all * 50)).toString(36).toUpperCase();
    return digit(wide, cols) + digit(wide / shape, rows);
  }

  // Returns the hole in cells. It stays clear of the corners, whatever the digits say.
  function holeCells(cols, rows, hole) {
    if (!hole) return null;
    const [w, h] = [[cols, hole[0]], [rows, hole[1]]].map(([all, digit]) =>
      Math.max(0, Math.min(all - 2 * RESERVED, Math.round(all * parseInt(digit, 36) / 50))));
    return { x: (cols - w) >> 1, y: (rows - h) >> 1, w, h };
  }

  function layout(cols, rows, picture = false, hole = '') {
    if (cachedLayout?.cols === cols && cachedLayout.rows === rows && cachedLayout.picture === picture &&
      cachedLayout.hole === hole) return cachedLayout;
    const kind = new Uint8Array(cols * rows);
    const inCorner = (x, y) =>
      (x < RESERVED || x >= cols - RESERVED) && (y < RESERVED || y >= rows - RESERVED);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) if (inCorner(x, y)) kind[y * cols + x] = FIXED;
    }
    const gap = holeCells(cols, rows, hole);
    const inGap = (x, y) => gap && x >= gap.x && x < gap.x + gap.w && y >= gap.y && y < gap.y + gap.h;
    if (gap) for (let y = gap.y; y < gap.y + gap.h; y++) kind.fill(FIXED, y * cols + gap.x, y * cols + gap.x + gap.w);
    const xs = lattice(cols), ys = lattice(rows);
    const markers = [], palette = [];
    ys.forEach((y, j) => xs.forEach((x, i) => {
      for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 2], [1, 2]]) {
        if (inCorner(x + dx, y + dy) || inGap(x + dx, y + dy)) return;
      }
      markers.push({ x, y, node: j * xs.length + i });
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 2; dy++) kind[(y + dy) * cols + x + dx] = FIXED;
        palette.push({ x: x + dx, y: y + 2, colour: palette.length % 8 });
      }
    }));
    const data = [];
    kind.forEach((k, i) => { if (k === DATA) data.push(i); });
    const channels = picture ? [0, 2] : [0, 1, 2]; // the colours that carry data
    const packets = Math.floor(Math.floor(data.length * channels.length / 8) / CODED);
    const corners = [[0, 0], [cols - CORNER, 0], [0, rows - CORNER], [cols - CORNER, rows - CORNER]];
    cachedLayout = { cols, rows, picture, hole, gap, channels, xs, ys, markers, palette, corners, data: Uint32Array.from(data), packets };
    return cachedLayout;
  }

  // --- Corner QR codes ---

  const QR_GEN = generator(10), LINK_GEN = generator(15);

  // Draws a version 1-M QR code with mask 0: 21x21 modules, 1 for black. The
  // text can hold up to 20 characters from QR's alphanumeric set.
  function qrCode(text) {
    const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
    let bits = '0010' + text.length.toString(2).padStart(9, '0');
    for (let i = 0; i < text.length; i += 2) {
      const a = chars.indexOf(text[i]);
      bits += i + 1 < text.length
        ? (a * 45 + chars.indexOf(text[i + 1])).toString(2).padStart(11, '0')
        : a.toString(2).padStart(6, '0');
    }
    return drawCode(CORNER, bits, 16, QR_GEN, 0b101010000010010);
  }

  // The same for a version 3-L code: 29x29 modules, for any text up to 53 bytes. It
  // isn't part of the grid. The sender uses it for a link to this page.
  const LINK = 29, LINK_MAX = 53;
  function qrLink(text) {
    const bytes = new TextEncoder().encode(text);
    if (bytes.length > LINK_MAX) throw new Error('the link is too long');
    const bits = '0100' + [bytes.length, ...bytes].map(b => b.toString(2).padStart(8, '0')).join('');
    return drawCode(LINK, bits, 55, LINK_GEN, 0b111011111000100);
  }

  // N is the size in modules, room the number of data bytes, and format says which
  // error correction level and mask the code uses. The mask is always 0.
  function drawCode(N, bits, room, gen, format) {
    bits += '0'.repeat(Math.min(4, room * 8 - bits.length));
    bits += '0'.repeat(-bits.length & 7);
    const cw = new Uint8Array(room + gen.length);
    for (let i = 0; i < room; i++) {
      const used = bits.length / 8;
      cw[i] = i < used ? parseInt(bits.slice(i * 8, i * 8 + 8), 2) : (i - used) % 2 ? 0x11 : 0xec;
    }
    rsEncode(cw, gen);

    const out = new Uint8Array(N * N), fixed = new Uint8Array(N * N);
    const set = (x, y, black) => { out[y * N + x] = black ? 1 : 0; fixed[y * N + x] = 1; };
    for (let i = 0; i < N; i++) { // timing strips
      set(i, 6, i % 2 === 0);
      set(6, i, i % 2 === 0);
    }
    for (const [cx, cy] of [[3, 3], [N - 4, 3], [3, N - 4]]) { // finder squares
      for (let y = Math.max(0, cy - 4); y <= Math.min(N - 1, cy + 4); y++) {
        for (let x = Math.max(0, cx - 4); x <= Math.min(N - 1, cx + 4); x++) {
          const d = Math.max(Math.abs(x - cx), Math.abs(y - cy));
          set(x, y, d !== 2 && d !== 4);
        }
      }
    }
    if (N > CORNER) { // larger codes also have a small square near the fourth corner
      for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(N - 7 + x, N - 7 + y, Math.max(Math.abs(x), Math.abs(y)) !== 1);
    }
    for (let i = 0; i < 15; i++) {
      const bit = format >> i & 1;
      if (i < 6) set(8, i, bit);
      else if (i < 8) set(8, i + 1, bit);
      else set(i === 8 ? 7 : 14 - i, 8, bit);
      if (i < 8) set(N - 1 - i, 8, bit);
      else set(8, N - 15 + i, bit);
    }
    set(8, N - 8, 1);

    let n = 0; // data zigzags up and down in two-module columns from the right
    for (let right = N - 1, up = true; right > 0; right -= 2, up = !up) {
      if (right === 6) right--;
      for (let i = 0; i < N; i++) {
        const y = up ? N - 1 - i : i;
        for (const x of [right, right - 1]) {
          if (fixed[y * N + x]) continue;
          const bit = cw[n >> 3] >> (7 - (n & 7)) & 1;
          n++;
          out[y * N + x] = bit ^ ((x + y) % 2 === 0 ? 1 : 0);
        }
      }
    }
    return out;
  }

  // --- Encoding ---

  // Returns one colour (bit 0 red, bit 1 green, bit 2 blue) per cell. A picture
  // grid also needs the picture: one number per cell, 1 for bright and 0 for dark.
  function encode(lay, packets, picture) {
    const { cols, channels } = lay;
    const extra = lay.hole ? ` ${lay.picture ? 'G' : 'H'}${lay.hole}` : lay.picture ? ' P' : '';
    lay.codes ??= lay.corners.map((_, c) => qrCode(`QRFT1 ${c} ${cols} ${lay.rows}${extra}`));
    const cells = new Uint8Array(cols * lay.rows).fill(7);
    lay.corners.forEach(([cx, cy], c) => {
      for (let i = 0; i < CORNER * CORNER; i++) {
        if (lay.codes[c][i]) cells[(cy + Math.floor(i / CORNER)) * cols + cx + i % CORNER] = 0;
      }
    });
    for (const m of lay.markers) cells[m.y * cols + m.x] = 0;
    for (const p of lay.palette) cells[p.y * cols + p.x] = p.colour;

    const stream = new Uint8Array(lay.packets * CODED + 1);
    const cw = new Uint8Array(CW_LEN);
    packets.forEach((packet, p) => {
      for (let c = 0; c < CODEWORDS; c++) {
        for (let i = 0; i < CW_LEN - PARITY; i++) cw[i] = packet[i * CODEWORDS + c];
        rsEncode(cw);
        for (let i = 0; i < CW_LEN; i++) stream[p * CODED + i * CODEWORDS + c] = cw[i];
      }
    });
    const depth = channels.length, used = Math.ceil(lay.packets * CODED * 8 / depth);
    for (let i = 0; i < used; i++) {
      const bit = i * depth, at = bit >> 3;
      const value = (stream[at] | stream[at + 1] << 8) >> (bit & 7);
      cells[lay.data[i]] = lay.picture ? value & 1 | (value & 2) << 1 : value & 7;
    }
    if (lay.picture) {
      // Cells left over at the end get noise, to look like the rest.
      for (let i = used; i < lay.data.length; i++) cells[lay.data[i]] = Math.imul(i, 0x9e3779b1) >>> 24 & 5;
      for (const at of lay.data) cells[at] = cells[at] & 5 | picture[at] << 1;
    }
    return cells;
  }

  // --- Decoding ---

  // Least-squares homography h taking (u, v) to (x, y), where
  //   w = h6 u + h7 v + 1,  x = (h0 u + h1 v + h2) / w,  y = (h3 u + h4 v + h5) / w
  function homography(points) {
    const a = Array.from({ length: 8 }, () => new Float64Array(9));
    const addRow = row => {
      for (let i = 0; i < 8; i++) for (let j = 0; j < 9; j++) a[i][j] += row[i] * row[j];
    };
    for (const { u, v, x, y } of points) {
      addRow([u, v, 1, 0, 0, 0, -u * x, -v * x, x]);
      addRow([0, 0, 0, u, v, 1, -u * y, -v * y, y]);
    }
    for (let i = 0; i < 8; i++) {
      let p = i;
      for (let r = i + 1; r < 8; r++) if (Math.abs(a[r][i]) > Math.abs(a[p][i])) p = r;
      [a[i], a[p]] = [a[p], a[i]];
      if (Math.abs(a[i][i]) < 1e-12) return null;
      for (let r = 0; r < 8; r++) {
        if (r === i) continue;
        const f = a[r][i] / a[i][i];
        for (let c = i; c < 9; c++) a[r][c] -= f * a[i][c];
      }
    }
    return a.map((row, i) => row[8] / row[i]);
  }

  // Works out the grid's size and position from the corner QR codes zxing
  // found. Needs at least three of them. Returns null if this isn't a grid.
  function locate(barcodes) {
    let cols = 0, rows = 0, picture = false, hole = '';
    const found = new Map();
    for (const b of barcodes) {
      const m = /^QRFT1 ([0-3]) (\d+) (\d+)(?: (?:(P)|([GH])([0-9A-Z]{2})))?$/.exec(b.text);
      if (!m) continue;
      cols = +m[2];
      rows = +m[3];
      picture = Boolean(m[4]) || m[5] === 'G';
      hole = m[6] || '';
      found.set(+m[1], b.position);
    }
    if (found.size < 3 || cols < 60 || rows < 50 || cols > 1000 || rows > 1000) return null;
    const lay = layout(cols, rows, picture, hole);
    const points = [];
    // Normalised coordinates keep the least-squares system well conditioned.
    for (const [c, pos] of found) {
      const [cx, cy] = lay.corners[c];
      for (const [corner, dx, dy] of [['topLeft', 0, 0], ['topRight', CORNER, 0],
        ['bottomRight', CORNER, CORNER], ['bottomLeft', 0, CORNER]]) {
        points.push({ u: (cx + dx) / cols, v: (cy + dy) / rows, x: pos[corner].x / 1000, y: pos[corner].y / 1000 });
      }
    }
    const h = homography(points);
    if (!h) return null;
    const su = 1 / cols, sv = 1 / rows, k = 1000;
    return { lay, h: [h[0] * su * k, h[1] * sv * k, h[2] * k, h[3] * su * k, h[4] * sv * k, h[5] * k, h[6] * su, h[7] * sv] };
  }

  // Returns the grid's corners in image pixels, clockwise from its top left.
  function outline({ lay: { cols, rows }, h }) {
    return [[0, 0], [cols, 0], [cols, rows], [0, rows]].map(([u, v]) => {
      const w = h[6] * u + h[7] * v + 1;
      return [(h[0] * u + h[1] * v + h[2]) / w, (h[3] * u + h[4] * v + h[5]) / w];
    });
  }

  // Reads the packets of a located grid out of an RGBA image. Returns an array
  // with one entry per packet, null where error correction failed.
  // This runs on every camera frame on a phone, hence the flat, allocation-free
  // style of the inner loops.
  function decode(image, { lay, h }) {
    const { width, height, data: px } = image;
    const { cols, rows, xs, ys, channels } = lay, depth = channels.length;
    const [h0, h1, h2, h3, h4, h5, h6, h7] = h;
    const maxX = width - 1.001, maxY = height - 1.001, stride = width * 4;

    // project() sets the pixel position of a grid point and how far the pixel
    // moves per cell in each direction.
    let X = 0, Y = 0, Xu = 0, Yu = 0, Xv = 0, Yv = 0;
    function project(u, v) {
      const w = 1 / (h6 * u + h7 * v + 1);
      X = (h0 * u + h1 * v + h2) * w;
      Y = (h3 * u + h4 * v + h5) * w;
      Xu = (h0 - X * h6) * w; Yu = (h3 - Y * h6) * w;
      Xv = (h1 - X * h7) * w; Yv = (h4 - Y * h7) * w;
    }

    // Bilinear samplers: add() accumulates RGB, luma() returns R + G + B.
    let R = 0, G = 0, B = 0;
    function add(x, y) {
      x -= 0.5; y -= 0.5;
      x = x < 0 ? 0 : x > maxX ? maxX : x;
      y = y < 0 ? 0 : y > maxY ? maxY : y;
      const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
      const i = y0 * stride + x0 * 4, j = i + stride;
      const d = fx * fy, b = fx - d, c = fy - d, a = 1 - fx - c;
      R += px[i] * a + px[i + 4] * b + px[j] * c + px[j + 4] * d;
      G += px[i + 1] * a + px[i + 5] * b + px[j + 1] * c + px[j + 5] * d;
      B += px[i + 2] * a + px[i + 6] * b + px[j + 2] * c + px[j + 6] * d;
    }
    function luma(x, y) {
      R = G = B = 0;
      add(x, y);
      return R + G + B;
    }

    // Per lattice node: offset in cells (du, dv), black RGB, white RGB.
    const F = 8, nodes = new Float32Array(xs.length * ys.length * F);
    const valid = new Uint8Array(xs.length * ys.length);
    // Search within REACH steps of where each marker should be. Its ring is one
    // cell (UNIT steps) out, so one patch of samples covers every candidate.
    const UNIT = 4, REACH = 4, SIDE = 2 * REACH + 1, EDGE = SIDE + 2 * UNIT;
    const patch = new Float32Array(EDGE * EDGE), scores = new Float32Array(SIDE * SIDE);
    const ring = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
    const ringAt = ring.map(([x, y]) => (y * EDGE + x) * UNIT);
    for (const m of lay.markers) {
      project(m.x + 0.5, m.y + 0.5);
      for (let j = 0, n = 0; j < EDGE; j++) {
        const dv = (j - REACH - UNIT) / UNIT;
        for (let i = 0; i < EDGE; i++, n++) {
          const du = (i - REACH - UNIT) / UNIT;
          patch[n] = luma(X + du * Xu + dv * Xv, Y + du * Yu + dv * Yv);
        }
      }
      let best = -Infinity, sum = 0, du = 0, dv = 0;
      for (let j = 0, n = 0; j < SIDE; j++) {
        for (let i = 0; i < SIDE; i++, n++) {
          const at = (j + UNIT) * EDGE + i + UNIT;
          let darkest = Infinity, total = 0;
          for (let q = 0; q < 8; q++) {
            const l = patch[at + ringAt[q]];
            total += l;
            if (l < darkest) darkest = l;
          }
          // Requiring the darkest ring cell to be bright rejects lookalikes.
          scores[n] = (total / 8 + darkest) / 2 - patch[at];
          if (scores[n] > best) best = scores[n];
        }
      }
      if (best < 60) continue;
      for (let j = 0, n = 0; j < SIDE; j++) {
        for (let i = 0; i < SIDE; i++, n++) {
          const w = Math.max(0, scores[n] - best * 0.75);
          sum += w;
          du += w * (i - REACH) / UNIT;
          dv += w * (j - REACH) / UNIT;
        }
      }
      du /= sum;
      dv /= sum;
      const o = m.node * F;
      valid[m.node] = 1;
      nodes[o] = du;
      nodes[o + 1] = dv;
      const cx = X + du * Xu + dv * Xv, cy = Y + du * Yu + dv * Yv;
      luma(cx, cy);
      nodes[o + 2] = R; nodes[o + 3] = G; nodes[o + 4] = B;
      R = G = B = 0;
      for (const [rx, ry] of ring) add(cx + rx * Xu + ry * Xv, cy + rx * Yu + ry * Yv);
      nodes[o + 5] = R / 8; nodes[o + 6] = G / 8; nodes[o + 7] = B / 8;
    }
    if (!fillGaps(nodes, valid, xs.length, ys.length, F)) return new Array(lay.packets).fill(null);

    // Interpolation tables: lattice interval and fraction for each column/row.
    const spans = (at, n) => Array.from({ length: n }, (_, c) => {
      let i = 0;
      while (i < at.length - 2 && c >= at[i + 1]) i++;
      return [i, Math.min(1.2, Math.max(-0.2, (c - at[i]) / (at[i + 1] - at[i])))];
    });
    const colSpan = spans(xs, cols), rowSpan = spans(ys, rows);

    // Samples the picture twice per cell in each direction, as light (blur mixes
    // light, not pixel values), scaled so that local white is 1.
    const LIGHT = CURVES[curve];
    const W = cols * 2, H = rows * 2, plane = new Float32Array(W * H * 3);
    const line = new Float32Array(xs.length * F), across = new Float32Array(cols * 5);
    for (let y = 0; y < H; y++) {
      if (!(y & 1)) { // a new row of cells: how far each is off, and its white level
        const [j, fy] = rowSpan[y >> 1], a = j * line.length, b = a + line.length;
        for (let k = 0; k < line.length; k++) line[k] = nodes[a + k] * (1 - fy) + nodes[b + k] * fy;
        for (let c = 0; c < cols; c++) {
          const [i, f] = colSpan[c], l = i * F, r = l + F, o = c * 5;
          across[o] = line[l] * (1 - f) + line[r] * f;
          across[o + 1] = line[l + 1] * (1 - f) + line[r + 1] * f;
          for (let k = 0; k < 3; k++) {
            const white = line[l + 5 + k] * (1 - f) + line[r + 5 + k] * f;
            across[o + 2 + k] = 1 / LIGHT[white < 40 ? 40 : white > 255 ? 255 : white | 0];
          }
        }
      }
      sampleRow(plane, image, h, LIGHT, across, y, W);
    }

    // Blur and shake smear each cell into its neighbours. To undo that, learn how
    // to work out a cell's colour from the 4x4 samples around it: the weights that
    // give the right answers for cells whose colours we know. At first those are
    // the markers and palette samples.
    const lesson = new Lesson(plane, W, H);
    for (const m of lay.markers) {
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) lesson.add(m.x + dx, m.y + dy, dx || dy ? 7 : 0);
    }
    for (const p of lay.palette) lesson.add(p.x, p.y, p.colour);

    const packets = new Array(lay.packets).fill(null), bits = CODED * 8;
    const coded = new Uint8Array(CODED), cw = new Uint8Array(CW_LEN);
    let missing = lay.packets;
    for (let round = 0; round < 2 && missing; round++) {
      const weights = lesson.solve(), before = missing;
      for (let p = 0; p < lay.packets; p++) {
        if (packets[p]) continue;
        // A packet's first and last cells can be shared with its neighbours.
        const first = Math.floor(p * bits / depth), last = Math.ceil((p + 1) * bits / depth);
        coded.fill(0);
        for (let i = first; i < last; i++) {
          const colour = lesson.colour(weights, lay.data[i] % cols, lay.data[i] / cols | 0);
          for (let c = 0; c < depth; c++) {
            const bit = i * depth + c - p * bits;
            if (colour >> channels[c] & 1 && bit >= 0 && bit < bits) coded[bit >> 3] |= 1 << (bit & 7);
          }
        }
        const packet = new Uint8Array(PACKET);
        let ok = true;
        for (let c = 0; c < CODEWORDS && ok; c++) {
          for (let i = 0; i < CW_LEN; i++) cw[i] = coded[i * CODEWORDS + c];
          ok = rsDecode(cw) >= 0;
          for (let i = 0; i < CW_LEN; i++) coded[i * CODEWORDS + c] = cw[i];
          for (let i = 0; i < CW_LEN - PARITY; i++) packet[i * CODEWORDS + c] = cw[i];
        }
        if (!ok) continue;
        packets[p] = packet;
        missing--;
        // Now this packet's true colours are known too. A sample of them is enough.
        // In a picture grid green stays unknown, but then nothing reads it either.
        if (!round) for (let i = first + 1; i < last - 1; i += 4) {
          let colour = 0;
          for (let c = 0; c < depth; c++) {
            const bit = i * depth + c - p * bits;
            colour |= (coded[bit >> 3] >> (bit & 7) & 1) << channels[c];
          }
          lesson.add(lay.data[i] % cols, lay.data[i] / cols | 0, colour, true);
        }
      }
      if (missing === before) break; // nothing new to learn from
    }
    if (missing === lay.packets) curve = (curve + 1) % CURVES.length;
    return packets;
  }

  // Fills in row y of the samples. This is the innermost loop. It has to be a
  // function of its own, sharing no variables with others: inside decode() it ran
  // about ten times slower in Safari's engine, which every iPhone browser uses.
  function sampleRow(plane, { width, height, data: px }, h, light, across, y, W) {
    const h0 = h[0], h1 = h[1], h2 = h[2], h3 = h[3], h4 = h[4], h5 = h[5], h6 = h[6], h7 = h[7];
    const maxX = width - 1.001, maxY = height - 1.001, stride = width * 4;
    for (let x = 0, n = y * W * 3; x < W; x++, n += 3) {
      const o = (x >> 1) * 5, u = x / 2 + 0.25 + across[o], v = y / 2 + 0.25 + across[o + 1];
      const w = 1 / (h6 * u + h7 * v + 1);
      let X = (h0 * u + h1 * v + h2) * w - 0.5, Y = (h3 * u + h4 * v + h5) * w - 0.5;
      X = X < 0 ? 0 : X > maxX ? maxX : X;
      Y = Y < 0 ? 0 : Y > maxY ? maxY : Y;
      const x0 = X | 0, y0 = Y | 0, fx = X - x0, fy = Y - y0, i = y0 * stride + x0 * 4, j = i + stride;
      const d = fx * fy, b = fx - d, c = fy - d, a = 1 - fx - c;
      plane[n] = (light[px[i]] * a + light[px[i + 4]] * b + light[px[j]] * c + light[px[j + 4]] * d) * across[o + 2];
      plane[n + 1] = (light[px[i + 1]] * a + light[px[i + 5]] * b + light[px[j + 1]] * c + light[px[j + 5]] * d) * across[o + 3];
      plane[n + 2] = (light[px[i + 2]] * a + light[px[i + 6]] * b + light[px[j + 2]] * c + light[px[j + 6]] * d) * across[o + 4];
    }
  }

  // How much light each pixel value stands for. Cameras differ, and also blur the
  // picture themselves after converting it, so there is no single right curve. Keep
  // to one while it works, and move on to the next after a frame gives nothing.
  const CURVES = [1.6, 2.2, 1].map(power => new Float32Array(256).map((_, i) => (i / 255) ** power));
  let curve = 0;

  // Finds, by least squares, the weights that best turn the samples around a cell
  // into its red, green and blue, from examples of cells whose colour is known.
  const INPUTS = 4 * 4 * 3 + 1; // the last input is always 1
  class Lesson {
    constructor(plane, W, H) {
      Object.assign(this, { plane, W, H });
      this.input = new Float64Array(INPUTS).fill(1);
      this.products = new Float64Array(INPUTS * INPUTS); // upper triangle only
      this.targets = new Float64Array(INPUTS * 3);
      this.later = []; // examples put aside until they are needed
    }

    look(x, y) {
      const { plane, W, H, input } = this;
      for (let j = 0, n = 0; j < 4; j++) {
        const row = Math.min(H - 1, Math.max(0, y * 2 - 1 + j)) * W;
        for (let i = 0; i < 4; i++, n += 3) {
          const at = (row + Math.min(W - 1, Math.max(0, x * 2 - 1 + i))) * 3;
          input[n] = plane[at];
          input[n + 1] = plane[at + 1];
          input[n + 2] = plane[at + 2];
        }
      }
    }

    // Most frames need only the first round, so examples for the second can wait.
    add(x, y, colour, wait = false) {
      if (wait) {
        this.later.push(x, y, colour);
        return;
      }
      this.look(x, y);
      const { input, products, targets } = this;
      for (let i = 0; i < INPUTS; i++) {
        const v = input[i], row = i * INPUTS;
        for (let j = i; j < INPUTS; j++) products[row + j] += v * input[j];
        for (let c = 0; c < 3; c++) if (colour >> c & 1) targets[i * 3 + c] += v;
      }
    }

    // Returns INPUTS weights for red, then for green, then for blue.
    solve() {
      const { products, targets, later } = this, n = INPUTS;
      for (let i = 0; i < later.length; i += 3) this.add(later[i], later[i + 1], later[i + 2]);
      this.later = [];
      let trace = 0;
      for (let i = 0; i < n; i++) trace += products[i * n + i];
      const ridge = trace / n * 1e-3; // keeps the weights small, so noise isn't amplified
      const low = new Float64Array(n * n), weights = new Float64Array(n * 3); // Cholesky
      for (let i = 0; i < n; i++) {
        for (let j = 0; j <= i; j++) {
          let s = products[j * n + i] + (i === j ? ridge : 0);
          for (let k = 0; k < j; k++) s -= low[i * n + k] * low[j * n + k];
          low[i * n + j] = i === j ? Math.sqrt(Math.max(s, 1e-12)) : s / low[j * n + j];
        }
      }
      for (let c = 0; c < 3; c++) {
        const w = weights.subarray(c * n, (c + 1) * n);
        for (let i = 0; i < n; i++) {
          let s = targets[i * 3 + c];
          for (let k = 0; k < i; k++) s -= low[i * n + k] * w[k];
          w[i] = s / low[i * n + i];
        }
        for (let i = n - 1; i >= 0; i--) {
          let s = w[i];
          for (let k = i + 1; k < n; k++) s -= low[k * n + i] * w[k];
          w[i] = s / low[i * n + i];
        }
      }
      return weights;
    }

    // Returns a cell's colour: bit 0 red, bit 1 green, bit 2 blue.
    colour(weights, x, y) {
      this.look(x, y);
      const { input } = this;
      let r = 0, g = 0, b = 0;
      for (let i = 0; i < INPUTS; i++) {
        const v = input[i];
        r += v * weights[i];
        g += v * weights[i + INPUTS];
        b += v * weights[i + 2 * INPUTS];
      }
      return (r > 0.5 ? 1 : 0) | (g > 0.5 ? 2 : 0) | (b > 0.5 ? 4 : 0);
    }
  }

  // Gives lattice nodes without a readable marker the mean of their neighbours.
  function fillGaps(nodes, valid, w, h, F) {
    if (!valid.some(Boolean)) return false;
    while (valid.some(v => !v)) {
      const before = valid.slice();
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (before[y * w + x]) continue;
          let n = 0;
          const sum = new Float32Array(F);
          for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h || !before[ny * w + nx]) continue;
            n++;
            for (let k = 0; k < F; k++) sum[k] += nodes[(ny * w + nx) * F + k];
          }
          if (!n) continue;
          for (let k = 0; k < F; k++) nodes[(y * w + x) * F + k] = sum[k] / n;
          valid[y * w + x] = 1;
        }
      }
    }
    return true;
  }

  root.qrftGrid = { PACKET, MARGIN, LINK, LINK_MAX, qrCode, qrLink, holeFor, layout, encode, locate, outline, decode, rsEncode, rsDecode };
})(globalThis);
