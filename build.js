// Builds the site into dist/:
//   dist/index.html  the whole app, a single HTML file with no external dependencies
//   dist/preview.png the picture shown with shared links. The page itself doesn't load it
//   dist/send.html   forwards old links to the sender, which used to be its own page
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');

const read = (name, encoding = 'utf8') => fs.readFileSync(path.join(__dirname, 'web', name), encoding);

function fill(template, values) {
  return read(template).replace(/\/\*\{\{(\w+)\}\}\*\/|\{\{(\w+)\}\}/g, (whole, a, b) => values[a || b] ?? whole);
}

function buildPages() {
  const page = fill('index.html', {
    PROTOCOL: read('protocol.js'),
    GRID: read('grid.js'),
    LANDING: read('landing.js'),
    SEND: read('send.js'),
    RECEIVE: read('receive.js'),
    ZXING: read('vendor/zxing-reader.js'),
    WASM: read('vendor/zxing_reader.wasm', 'base64'),
    RICK: read('rick.jpg', 'base64'),
    LICENSE: read('vendor/LICENSE-zxing-wasm'),
  });
  // A short code that changes whenever the page does.
  const version = createHash('sha256').update(page).digest('hex').slice(0, 6);
  return { 'index.html': page.replaceAll('{{VERSION}}', version), 'send.html': read('send.html') };
}

module.exports = { buildPages };

if (require.main === module) {
  const dist = path.join(__dirname, 'dist');
  fs.mkdirSync(dist, { recursive: true });
  for (const [name, page] of Object.entries(buildPages())) {
    fs.writeFileSync(path.join(dist, name), page);
    console.log(`Built dist/${name}`);
  }
  fs.copyFileSync(path.join(__dirname, 'web', 'preview.png'), path.join(dist, 'preview.png'));
  console.log('Built dist/preview.png');
}
