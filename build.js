// Builds the two pages into dist/, each a single HTML file with no external
// dependencies:
//   dist/index.html  the receiver
//   dist/send.html   the sender
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');

// Where the receiver is published. The sender page links to it. If it changes,
// web/receiver-qr.svg has to be redrawn (the tests check that they match).
const RECEIVER_URL = 'https://qrft-95a86702b36a.s3.us-east-1.amazonaws.com/index.html';

const read = (name, encoding = 'utf8') => fs.readFileSync(path.join(__dirname, 'web', name), encoding);

function fill(template, values) {
  return read(template).replace(/\/\*\{\{(\w+)\}\}\*\/|\{\{(\w+)\}\}/g, (whole, a, b) => values[a || b] ?? whole);
}

function buildPages() {
  const shared = { PROTOCOL: read('protocol.js'), GRID: read('grid.js'), TUNE: read('tune.js') };
  const receiver = fill('index.html', {
    ...shared,
    ZXING: read('vendor/zxing-reader.js'),
    WASM: read('vendor/zxing_reader.wasm', 'base64'),
    LICENSE: read('vendor/LICENSE-zxing-wasm'),
  });
  // A short code that changes whenever the page does.
  const version = createHash('sha256').update(receiver).digest('hex').slice(0, 6);
  return {
    'index.html': receiver.replace('{{VERSION}}', version),
    'send.html': fill('send.html', { ...shared, RECEIVER_URL, RECEIVER_QR: read('receiver-qr.svg').trim() }),
  };
}

module.exports = { RECEIVER_URL, buildPages };

if (require.main === module) {
  const dist = path.join(__dirname, 'dist');
  fs.mkdirSync(dist, { recursive: true });
  for (const [name, page] of Object.entries(buildPages())) {
    fs.writeFileSync(path.join(dist, name), page);
    console.log(`Built dist/${name}`);
  }
}
