// Dense colour grid: turns packets into an image and camera images back into
// packets. Used by the sender page, the receiver page and the tests.
//
// A grid is cols x rows square cells:
//   - each corner holds a version 1 QR code reading "QRFT1 <corner> <cols> <rows>",
//     which gives the receiver the grid's size and rough position. While the
//     sender tries out settings (see tune.js), a letter for the setting follows
//   - markers (a black cell in a white 3x3 square) sit on a regular lattice;
//     they correct lens distortion and give local black and white levels
//   - the 3 cells under each marker are palette samples, cycling through all 8
//     colours, so the receiver learns what each colour looks like on camera
//   - all other cells carry 3 bits each: red, green and blue on or off
//
// Packets fill the data cells in reading order, so each one is a horizontal
// band that succeeds or fails alone. A packet is 4 interleaved RS(255,207)
// codewords, each able to fix 24 wrong bytes.
(function (root) {
  'use strict';
  const CORNER = 21, RESERVED = 24, SPACING = 14;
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

  function layout(cols, rows) {
    if (cachedLayout?.cols === cols && cachedLayout.rows === rows) return cachedLayout;
    const kind = new Uint8Array(cols * rows);
    const inCorner = (x, y) =>
      (x < RESERVED || x >= cols - RESERVED) && (y < RESERVED || y >= rows - RESERVED);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) if (inCorner(x, y)) kind[y * cols + x] = FIXED;
    }
    const xs = lattice(cols), ys = lattice(rows);
    const markers = [], palette = [];
    ys.forEach((y, j) => xs.forEach((x, i) => {
      for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 2], [1, 2]]) {
        if (inCorner(x + dx, y + dy)) return;
      }
      markers.push({ x, y, node: j * xs.length + i });
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 2; dy++) kind[(y + dy) * cols + x + dx] = FIXED;
        palette.push({ x: x + dx, y: y + 2, colour: palette.length % 8 });
      }
    }));
    const data = [];
    kind.forEach((k, i) => { if (k === DATA) data.push(i); });
    const packets = Math.floor(Math.floor(data.length * 3 / 8) / CODED);
    const corners = [[0, 0], [cols - CORNER, 0], [0, rows - CORNER], [cols - CORNER, rows - CORNER]];
    cachedLayout = { cols, rows, xs, ys, markers, palette, corners, data: Uint32Array.from(data), packets };
    return cachedLayout;
  }

  // --- Corner QR codes ---

  const QR_GEN = generator(10);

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
    bits += '0'.repeat(Math.min(4, 128 - bits.length));
    bits += '0'.repeat(-bits.length & 7);
    const cw = new Uint8Array(26); // 16 data bytes, 10 check bytes
    for (let i = 0; i < 16; i++) {
      const used = bits.length / 8;
      cw[i] = i < used ? parseInt(bits.slice(i * 8, i * 8 + 8), 2) : (i - used) % 2 ? 0x11 : 0xec;
    }
    rsEncode(cw, QR_GEN);

    const N = CORNER, out = new Uint8Array(N * N), fixed = new Uint8Array(N * N);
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
    const format = 0b101010000010010; // level M, mask 0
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

  // Returns one colour (bit 0 red, bit 1 green, bit 2 blue) per cell.
  function encode(lay, packets, letter = '') {
    const { cols } = lay;
    if (lay.letter !== letter) {
      lay.letter = letter;
      lay.codes = lay.corners.map((_, c) => qrCode(`QRFT1 ${c} ${cols} ${lay.rows}${letter && ` ${letter}`}`));
    }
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
    const used = Math.ceil(lay.packets * CODED * 8 / 3);
    for (let i = 0; i < used; i++) {
      const bit = i * 3, at = bit >> 3;
      cells[lay.data[i]] = (stream[at] | stream[at + 1] << 8) >> (bit & 7) & 7;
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
    let cols = 0, rows = 0;
    const found = new Map(), letters = new Set();
    for (const b of barcodes) {
      const m = /^QRFT1 ([0-3]) (\d+) (\d+)(?: ([A-Z]))?$/.exec(b.text);
      if (!m) continue;
      cols = +m[2];
      rows = +m[3];
      found.set(+m[1], b.position);
      letters.add(m[4]);
    }
    if (found.size < 3 || cols < 60 || rows < 50 || cols > 1000 || rows > 1000) return null;
    const lay = layout(cols, rows);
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
    // A frame caught between two grids can show both their letters. Trust neither.
    const letter = letters.size === 1 ? [...letters][0] : undefined;
    return { lay, letter, h: [h[0] * su * k, h[1] * sv * k, h[2] * k, h[3] * su * k, h[4] * sv * k, h[5] * k, h[6] * su, h[7] * sv] };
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
    const { cols, xs, ys } = lay;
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
    const colSpan = spans(xs, cols), rowSpan = spans(ys, lay.rows);
    const colNode = Int32Array.from(colSpan, s => s[0] * F), colFrac = Float32Array.from(colSpan, s => s[1]);

    // Reads a cell's colour into `cell`, scaled so local black is 0 and local
    // white is 1. Cells are read row by row, so the lattice values for the
    // current row are kept in `line`. This is the innermost loop, so it keeps
    // everything in local variables, which is several times faster.
    const line = new Float32Array(xs.length * F), cell = new Float32Array(3);
    let lineRow = -1;
    function read(cx, cy) {
      if (cy !== lineRow) {
        lineRow = cy;
        const [j, fy] = rowSpan[cy], a = j * line.length, b = a + line.length;
        for (let k = 0; k < line.length; k++) line[k] = nodes[a + k] * (1 - fy) + nodes[b + k] * fy;
      }
      const a = colNode[cx], b = a + F, f = colFrac[cx], e = 1 - f;
      const u = cx + 0.5 + line[a] * e + line[b] * f, v = cy + 0.5 + line[a + 1] * e + line[b + 1] * f;
      const w = 1 / (h6 * u + h7 * v + 1);
      const X = (h0 * u + h1 * v + h2) * w, Y = (h3 * u + h4 * v + h5) * w;
      const xu = (h0 - X * h6) * w * 0.2, yu = (h3 - Y * h6) * w * 0.2;
      const xv = (h1 - X * h7) * w * 0.2, yv = (h4 - Y * h7) * w * 0.2;
      // The centre of the cell and four points around it, each bilinear.
      let r = 0, g = 0, bl = 0;
      for (let s = 0; s < 5; s++) {
        let x = X - 0.5, y = Y - 0.5;
        if (s === 1) { x -= xu; y -= yu; } else if (s === 2) { x += xu; y += yu; }
        else if (s === 3) { x -= xv; y -= yv; } else if (s === 4) { x += xv; y += yv; }
        x = x < 0 ? 0 : x > maxX ? maxX : x;
        y = y < 0 ? 0 : y > maxY ? maxY : y;
        const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
        const i = y0 * stride + x0 * 4, j = i + stride;
        const p11 = fx * fy, p10 = fx - p11, p01 = fy - p11, p00 = 1 - fx - p01;
        r += px[i] * p00 + px[i + 4] * p10 + px[j] * p01 + px[j + 4] * p11;
        g += px[i + 1] * p00 + px[i + 5] * p10 + px[j + 1] * p01 + px[j + 5] * p11;
        bl += px[i + 2] * p00 + px[i + 6] * p10 + px[j + 2] * p01 + px[j + 6] * p11;
      }
      const r0 = line[a + 2] * e + line[b + 2] * f, r1 = line[a + 5] * e + line[b + 5] * f;
      const g0 = line[a + 3] * e + line[b + 3] * f, g1 = line[a + 6] * e + line[b + 6] * f;
      const b0 = line[a + 4] * e + line[b + 4] * f, b1 = line[a + 7] * e + line[b + 7] * f;
      cell[0] = (r / 5 - r0) / (r1 - r0 > 8 ? r1 - r0 : 8);
      cell[1] = (g / 5 - g0) / (g1 - g0 > 8 ? g1 - g0 : 8);
      cell[2] = (bl / 5 - b0) / (b1 - b0 > 8 ? b1 - b0 : 8);
    }

    const colours = new Float32Array(24), counts = new Uint32Array(8);
    for (const p of lay.palette) {
      read(p.x, p.y);
      counts[p.colour]++;
      for (let k = 0; k < 3; k++) colours[p.colour * 3 + k] += cell[k];
    }
    for (let c = 0; c < 24; c++) colours[c] /= counts[c / 3 | 0];

    // Looks up the nearest palette colour in a cube of 64 levels a side, covering
    // -0.5 to 1.5. Filling the cube costs far less than comparing every cell.
    const nearest = new Uint8Array(262144), level = i => (i + 0.5) / 32 - 0.5;
    for (let i = 0; i < 262144; i++) {
      const r = level(i >> 12), g = level(i >> 6 & 63), b = level(i & 63);
      let bestDist = Infinity;
      for (let c = 0; c < 24; c += 3) {
        const dr = r - colours[c], dg = g - colours[c + 1], db = b - colours[c + 2];
        const dist = dr * dr + dg * dg + db * db;
        if (dist < bestDist) { bestDist = dist; nearest[i] = c / 3; }
      }
    }
    const index = v => { const i = (v + 0.5) * 32 | 0; return i < 0 ? 0 : i > 63 ? 63 : i; };

    const stream = new Uint8Array(lay.packets * CODED + 1);
    const used = Math.ceil(lay.packets * CODED * 8 / 3);
    for (let i = 0; i < used; i++) {
      const at = lay.data[i];
      read(at % cols, at / cols | 0);
      const best = nearest[index(cell[0]) << 12 | index(cell[1]) << 6 | index(cell[2])];
      const bit = i * 3, value = best << (bit & 7);
      stream[bit >> 3] |= value;
      stream[(bit >> 3) + 1] |= value >> 8;
    }

    const cw = new Uint8Array(CW_LEN);
    return Array.from({ length: lay.packets }, (_, p) => {
      const packet = new Uint8Array(PACKET);
      for (let c = 0; c < CODEWORDS; c++) {
        for (let i = 0; i < CW_LEN; i++) cw[i] = stream[p * CODED + i * CODEWORDS + c];
        if (rsDecode(cw) < 0) return null;
        for (let i = 0; i < CW_LEN - PARITY; i++) packet[i * CODEWORDS + c] = cw[i];
      }
      return packet;
    });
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

  root.qrftGrid = { PACKET, qrCode, layout, encode, locate, outline, decode, rsEncode, rsDecode };
})(globalThis);
