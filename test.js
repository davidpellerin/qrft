// Tests the wire format, the grid and the built pages. Run with `node test.js`.
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const { RECEIVER_URL, buildPages } = require('./build.js');
require('./web/protocol.js');
require('./web/grid.js');
const { PACKET, layout, encode, decode, qrCode, rsEncode, rsDecode } = qrftGrid;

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

// Draws grids at 4 pixels per cell and reads them back.
function testGrid() {
  const SCALE = 4;
  for (const [cols, rows] of [[160, 90], [240, 135], [333, 201]]) {
    const lay = layout(cols, rows);
    const packets = Array.from({ length: lay.packets }, () => bytes(PACKET));
    const cells = encode(lay, packets);
    const width = cols * SCALE, height = rows * SCALE, data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const c = cells[Math.floor(y / SCALE) * cols + Math.floor(x / SCALE)];
        data.set([c & 1 && 255, c & 2 && 255, c & 4 && 255, 255], (y * width + x) * 4);
      }
    }
    assert.deepEqual(decode({ width, height, data }, { lay, h: [SCALE, 0, 0, 0, SCALE, 0, 0, 0] }), packets);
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
  for (const text of ['QRFT1 0 80 50', 'QRFT1 3 240 135', 'QRFT1 2 480 1000']) {
    const code = qrCode(text);
    assert.equal(await scan((x, y) => code[y * 21 + x], 21), text);
  }
  // The sender page's link to the receiver is a drawing, so check what it says.
  const svg = fs.readFileSync(`${__dirname}/web/receiver-qr.svg`, 'utf8');
  const cells = new Set([...svg.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map(m => `${m[1] - 4},${m[2] - 4}`));
  const modules = /viewBox="0 0 (\d+)/.exec(svg)[1] - 8;
  assert.equal(await scan((x, y) => cells.has(`${x},${y}`), modules), RECEIVER_URL);
}

// The pages are assembled from templates, so check the result still parses.
function testPages() {
  for (const [name, page] of Object.entries(buildPages())) {
    assert(!page.includes('{{'), `${name} has an unfilled placeholder`);
    const scripts = [...page.matchAll(/<script[^>]*>([^]*?)<\/script>/g)];
    assert(scripts.length >= 3, `${name} is missing scripts`);
    for (const [, code] of scripts) new vm.Script(code, { filename: name });
  }
}

// Sends files under lossy conditions. start is the first packet seen, as a
// fraction of a round. corrupt is the share of packets damaged in a way error
// correction missed. The file must arrive within the given number of rounds.
async function testTransfer({ label, data, start = 0, loss = 0, corrupt = 0, rounds = 1 }) {
  const name = 'dir ünï.zip';
  const encoder = await qrft.Encoder.create(name, data);
  const round = encoder.k + Math.floor(encoder.k / 8) + 8 * encoder.groups;
  const first = Math.floor(round * start);
  let decoder = null, used = 0;
  for (let i = 0; i < round * rounds && !decoder?.done; i++) {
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
  await testCodes();
  testPages();
  for (const test of [
    { label: 'empty', data: new Uint8Array(0) },
    { label: 'tiny', data: bytes(2), loss: 0.5, rounds: 3 },
    { label: 'compressible', data: new Uint8Array(600_000).map((_, i) => i % 7), loss: 0.1, rounds: 2 },
    { label: 'no loss', data: bytes(1_000_000) },
    { label: '5% loss', data: bytes(8_000_000), loss: 0.05 },
    { label: 'heavy loss', data: bytes(3_000_000), loss: 0.6, rounds: 5 },
    { label: 'joined late', data: bytes(3_000_000), start: 0.7, loss: 0.05, rounds: 2 },
    { label: 'corruption', data: bytes(1_000_000), loss: 0.02, corrupt: 0.05, rounds: 2 },
  ]) await testTransfer(test);
  console.log('All tests passed.');
})().catch(err => { console.error(err); process.exit(1); });
