// Tests the wire format, the grid and the built pages. Run with `node test.js`.
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const { execFileSync } = require('child_process');
const { buildPages } = require('./build.js');
require('./web/protocol.js');
require('./web/grid.js');
const { PACKET, MARGIN, holeFor, layout, encode, decode, qrCode, rsEncode, rsDecode, qrLink, LINK, LINK_MAX } = qrftGrid;

let seed = 1; // reproducible randomness
function random() {
  seed = seed + 0x6d2b79f5 | 0;
  let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
}
const byte = () => Math.floor(random() * 256);
const bytes = n => new Uint8Array(n).map(byte);

function testReedSolomon() {
  for (let errors = 0; errors <= 24; errors++) {
    const cw = bytes(255);
    rsEncode(cw);
    const want = cw.slice(), at = new Set();
    while (at.size < errors) at.add(Math.floor(random() * 255));
    for (const i of at) cw[i] ^= 1 + Math.floor(random() * 255);
    assert.equal(rsDecode(cw), errors);
    assert.deepEqual(cw, want);
  }
}

// Draws grids at 4 pixels per cell and reads them back, sharp and then blurred.
// Some hold a picture: a dark disc on a bright background. Some have a hole for a
// logo, filled with coloured noise here.
function testGrid() {
  const SCALE = 4;
  for (const [cols, rows, picture, shape] of [[160, 90], [240, 135], [333, 201]].flatMap(s =>
    [false, true].flatMap(p => [0, 1, 4, 0.5].map(shape => [...s, p, shape])))) {
    const lay = layout(cols, rows, picture, shape ? holeFor(cols, rows, shape) : '');
    const { gap } = lay;
    if (gap) {
      const plain = layout(cols, rows, picture).data.length;
      assert(lay.data.length > plain * 0.8 && lay.data.length < plain, `hole of ${gap.w}x${gap.h} in ${cols}x${rows}`);
    }
    const dots = Uint8Array.from({ length: cols * rows }, (_, i) =>
      Math.hypot(i % cols - cols / 2, Math.floor(i / cols) - rows / 2) < rows / 3 ? 0 : 1);
    const packets = Array.from({ length: lay.packets }, () => bytes(PACKET));
    const cells = encode(lay, packets, dots);
    if (gap) for (let y = gap.y + MARGIN; y < gap.y + gap.h - MARGIN; y++) {
      for (let x = gap.x + MARGIN; x < gap.x + gap.w - MARGIN; x++) cells[y * cols + x] = byte() & 7;
    }
    if (picture) assert(lay.data.every(at => (cells[at] >> 1 & 1) === dots[at]), 'picture');
    const width = cols * SCALE, height = rows * SCALE, data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const c = cells[Math.floor(y / SCALE) * cols + Math.floor(x / SCALE)];
        data.set([c & 1 && 255, c & 2 && 255, c & 4 && 255, 255], (y * width + x) * 4);
      }
    }
    const h = [SCALE, 0, 0, 0, SCALE, 0, 0, 0];
    assert.deepEqual(decode({ width, height, data }, { lay, h }), packets);
    // Smear every pixel over 6x6, one and a half cells. The reader has to undo that.
    let blurred = data;
    for (const step of [4, width * 4]) {
      const from = blurred;
      blurred = from.map((_, i) => {
        let sum = 0;
        for (let k = -3; k <= 3; k++) sum += (from[i + k * step] ?? 255) * (Math.abs(k) === 3 ? 0.5 : 1);
        return sum / 6;
      });
    }
    assert.deepEqual(decode({ width, height, data: blurred }, { lay, h }), packets, 'blurred');
  }
}

// Reads the QR codes with the real scanner.
async function testCodes() {
  const dir = `${__dirname}/web/vendor/`;
  vm.runInThisContext(fs.readFileSync(`${dir}zxing-reader.js`, 'utf8') + ';globalThis.ZXingWASM = ZXingWASM');
  const wasm = new Uint8Array(fs.readFileSync(`${dir}zxing_reader.wasm`));
  ZXingWASM.prepareZXingModule({ overrides: { wasmBinary: wasm.buffer } });
  async function scan(black, modules) { // black(x, y) says if a module is black
    const size = (modules + 8) * 4, data = new Uint8ClampedArray(size * size * 4).fill(255);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const mx = (x >> 2) - 4, my = (y >> 2) - 4;
        if (mx >= 0 && my >= 0 && mx < modules && my < modules && black(mx, my)) {
          data.fill(0, (y * size + x) * 4, (y * size + x) * 4 + 3);
        }
      }
    }
    const [found] = await ZXingWASM.readBarcodes({ width: size, height: size, data }, { formats: ['QRCode'] });
    return found?.text;
  }
  for (const text of ['QRFT1 0 80 50', 'QRFT1 3 240 135', 'QRFT1 2 480 1000', 'QRFT1 3 480 1000 P', 'QRFT1 3 480 1000 GZZ']) {
    const code = qrCode(text);
    assert.equal(await scan((x, y) => code[y * 21 + x], 21), text);
  }
  for (const text of ['https://davidpellerin.github.io/qrft/', 'https://a.example/'.padEnd(LINK_MAX, 'x')]) {
    const code = qrLink(text);
    assert.equal(await scan((x, y) => code[y * LINK + x], LINK), text);
  }
}

// The pages are assembled from templates, so check the result still parses.
function testPages() {
  for (const [name, page] of Object.entries(buildPages())) {
    assert(!page.includes('{{'), `${name} has an unfilled placeholder`);
    const ids = [...page.matchAll(/<[^<>]*\sid="([^"]+)"/g)].map(m => m[1]);
    assert.equal(new Set(ids).size, ids.length, `${name} uses an id twice`);
    const scripts = [...page.matchAll(/<script[^>]*>([^]*?)<\/script>/g)];
    assert(name === 'send.html' || scripts.length >= 6, `${name} is missing scripts`);
    for (const [, code] of scripts) new vm.Script(code, { filename: name });
  }
}

// Reads the same grid many times and returns the usual time in ms. It also runs in
// another engine, so it can use nothing from outside but its argument.
function timeReading(now) {
  const { PACKET, layout, encode, decode } = globalThis.qrftGrid, cols = 414, rows = 256, scale = 4;
  const lay = layout(cols, rows), packets = Array.from({ length: lay.packets }, (_, p) =>
    new Uint8Array(PACKET).map((_, i) => Math.imul(p * PACKET + i + 1, 0x9e3779b1) >>> 24));
  const cells = encode(lay, packets), width = cols * scale, height = rows * scale;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const c = cells[Math.floor(i / width / scale) * cols + Math.floor(i % width / scale)];
    for (let k = 0; k < 3; k++) data[i * 4 + k] = c >> k & 1 ? 255 : 0;
  }
  const times = Array.from({ length: 30 }, () => {
    const began = now();
    decode({ width, height, data }, { lay, h: [scale, 0, 0, 0, scale, 0, 0, 0] });
    return now() - began;
  });
  return times.slice(-11).sort((a, b) => a - b)[5]; // the first ones are slow while the engine warms up
}

// Every iPhone browser runs on Safari's engine, which can be far slower than
// Node's at the same code. Macs come with it, so compare the two there.
function testSpeed() {
  const jsc = '/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc';
  if (!fs.existsSync(jsc)) return console.log("speed in Safari's engine: skipped, this needs a Mac");
  const script = `print((${timeReading})(() => preciseTime() * 1000))`;
  const safari = Number(execFileSync(jsc, [`${__dirname}/web/grid.js`, '-e', script], { encoding: 'utf8', timeout: 30000 }));
  const node = timeReading(() => performance.now());
  console.log(`reading a grid: ${safari.toFixed(0)} ms in Safari's engine, ${node.toFixed(0)} ms in Node`);
  assert(safari < node * 2, "reading a grid is slow in Safari's engine, so it will be on iPhones");
}

// Every block must be sent once before any repair, and no packet sent twice.
function testOrder() {
  for (const k of [1, 2, 2048, 2049, 4097, 15784, 20001]) {
    const encoder = new qrft.Encoder(new Uint8Array(k * qrft.BLOCK), '');
    const ids = Array.from({ length: 3 * k }, (_, seq) => encoder.packetID(seq));
    assert.equal(new Set(ids).size, ids.length);
    assert(ids.every((id, seq) => id < k === seq < k), `${k} blocks`);
  }
}

// Sends files under lossy conditions. start is the first packet seen, as a
// fraction of the file. corrupt is the share of packets damaged in a way error
// correction missed. If bands is set, each frame holds that many packets and the
// last one is never readable. The file must arrive within limit times the packets
// it would take without loss, plus a few per group.
async function testTransfer({ label, data, start = 0, loss = 0, corrupt = 0, bands = 0, limit = 1 }) {
  const name = 'dir ünï.zip';
  const encoder = await qrft.Encoder.create(name, data);
  const first = Math.floor(encoder.k * start), most = (encoder.k + 16 * encoder.groups) * limit;
  let decoder = null, used = 0;
  for (let i = 0; i < most && !decoder?.done; i++) {
    if (bands && (first + i) % bands === bands - 1) continue;
    if (random() < loss) continue;
    const raw = encoder.packet(encoder.packetID(first + i));
    if (random() < corrupt) raw[Math.floor(random() * raw.length)] ^= 0x55;
    const packet = qrft.parsePacket(raw);
    if (!packet) continue;
    decoder ??= new qrft.Decoder(packet);
    decoder.add(packet);
    used++;
  }
  assert(decoder?.done, `${label}: incomplete, ${decoder?.rank} of ${encoder.k}`);
  const file = await decoder.finish();
  assert.equal(file.name, name);
  assert.equal(file.sha256, encoder.sha256);
  assert(Buffer.from(file.data).equals(Buffer.from(data)), label);
  console.log(`${label}: ${encoder.k} blocks, used ${used} packets`);
}

(async () => {
  assert.equal(qrft.PACKET, PACKET);
  testReedSolomon();
  testGrid();
  testSpeed();
  testOrder();
  await testCodes();
  testPages();
  for (const test of [
    { label: 'empty', data: new Uint8Array(0) },
    { label: 'tiny', data: bytes(2), loss: 0.5, limit: 3 },
    { label: 'compressible', data: new Uint8Array(600_000).map((_, i) => i % 7), loss: 0.1, limit: 1.2 },
    { label: 'no loss', data: bytes(1_000_000) },
    { label: '5% loss', data: bytes(8_000_000), loss: 0.05, limit: 1.1 },
    { label: 'heavy loss', data: bytes(3_000_000), loss: 0.6, limit: 2.7 },
    { label: 'unreadable band', data: bytes(12_800_000), bands: 8, limit: 1.2 },
    { label: 'joined late', data: bytes(3_000_000), start: 0.7, loss: 0.05, limit: 1.1 },
    { label: 'corruption', data: bytes(1_000_000), loss: 0.02, corrupt: 0.05, limit: 1.15 },
  ]) await testTransfer(test);
  console.log('All tests passed.');
})().catch(err => { console.error(err); process.exit(1); });
