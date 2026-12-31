// The sending half of the page.
const MIN_COLS = 80, MAX_COLS = 480, MAX_FPS = 30;
const canvas = $('canvas'), statusLine = $('send-status');
const ctx = canvas.getContext('2d', { alpha: false });
const BORDER = 3; // white cells around the grid
const STANDARD = [400, 10]; // columns and grids per second. Works well on an iPhone 16 and 17
let [cols, fps] = STANDARD;
let file = null; // { name, encoder } being sent
let view = null, viewKey = '', seq = 0, paused = false, next = null, wakeLock = null;

// Sizes the grid to the window, using a whole number of device pixels per cell.
function fit() {
  const box = $('main'), dpr = devicePixelRatio;
  const w = Math.floor(box.clientWidth * dpr), h = Math.floor(box.clientHeight * dpr);
  const cell = Math.max(1, Math.floor(w / (cols + 2 * BORDER)));
  const rows = Math.floor(h / cell) - 2 * BORDER;
  // Fill what is left at the sides with more columns. Stop short of the next
  // setting, and of 16:9, beyond which a camera would have to back away.
  const wide = Math.max(cols, Math.min(cols + 19,
    Math.floor(w / cell) - 2 * BORDER, Math.floor((rows + 2 * BORDER) * 16 / 9) - 2 * BORDER));
  const key = [wide, rows, cell, dpr].join();
  if (key === viewKey) return;
  const lay = rows >= 50 && w >= cell * (cols + 2 * BORDER) ? qrftGrid.layout(wide, rows) : null;
  if (!lay || lay.packets < 1) {
    view = null;
    viewKey = key;
    return;
  }
  view = { lay, cell, dpr };
  viewKey = key;
}

function prepare() {
  fit();
  if (!view) return null;
  const { lay, cell, dpr } = view, { encoder } = file;
  const packets = Array.from({ length: lay.packets }, () => encoder.packet(encoder.packetID(seq++)));
  return { cells: qrftGrid.encode(lay, packets), lay, cell, dpr };
}

function draw({ cells, lay, cell, dpr }) {
  const w = (lay.cols + 2 * BORDER) * cell, h = (lay.rows + 2 * BORDER) * cell;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  canvas.style.width = `${w / dpr}px`;
  canvas.style.height = `${h / dpr}px`;
  const image = ctx.createImageData(w, h);
  const px = new Uint32Array(image.data.buffer).fill(0xffffffff);
  for (let y = 0; y < lay.rows; y++) {
    const start = (y + BORDER) * cell * w;
    for (let x = 0; x < lay.cols; x++) {
      const c = cells[y * lay.cols + x];
      const colour = (0xff000000 | (c & 1 && 0xff) | (c & 2 && 0xff00) | (c & 4 && 0xff0000)) >>> 0;
      const at = start + (x + BORDER) * cell;
      px.fill(colour, at, at + cell);
    }
    for (let r = 1; r < cell; r++) px.copyWithin(start + r * w, start, start + w);
  }
  ctx.putImageData(image, 0, 0);
}

function report() {
  if (!view) {
    statusLine.textContent = 'Window too small for this grid. Enlarge it or press [ for a coarser grid.';
    return;
  }
  const { lay } = view;
  const { length } = file.encoder, rate = lay.packets * (qrftGrid.PACKET - 17) * fps;
  statusLine.textContent = `${file.name} · ${size(length)} · ${paused ? 'PAUSED' : `about ${Math.ceil(length / rate)}s`}`;
  $('details').textContent = `${lay.cols}×${lay.rows} · ${fps} fps · ${size(rate)}/s`;
}

async function run(mine) {
  let due = performance.now();
  while (file === mine) {
    if (!paused || !next) next = prepare();
    // Always wait for at least one screen refresh. Otherwise a grid that takes too
    // long to prepare would leave the browser no time to draw or notice clicks.
    do await new Promise(requestAnimationFrame); while (performance.now() < due - 4);
    if (file !== mine) return;
    due = Math.max(due + 1000 / fps, performance.now());
    if (next) draw(next);
    report();
    if (!next || paused) await new Promise(r => setTimeout(r, 100));
  }
}

function message(text, bad = false) {
  $('message').textContent = text;
  $('message').className = bad ? 'bad' : '';
}

let opening = 0;
async function open(chosen) {
  const { name } = chosen, mine = ++opening;
  fullScreen(true); // before anything slow, while the browser still allows it
  message(`Preparing ${name}…`);
  try {
    if (chosen.size > qrft.MAX_FILE) throw new Error('files can be at most 256 MB');
    const encoder = await qrft.Encoder.create(name, new Uint8Array(await chosen.arrayBuffer()));
    if (mine !== opening) return; // another file was chosen meanwhile
    begin({ name, encoder });
  } catch (err) {
    if (mine !== opening) return;
    fullScreen(false);
    message(`Could not open ${name}: ${err.message}`, true);
  }
}

function begin(sending) {
  file = sending;
  message('');
  seq = 0;
  paused = false;
  next = null;
  viewKey = '';
  showHelp(false);
  $('send-hash').textContent = `SHA-256 ${file.encoder.sha256}`;
  $('picker').hidden = true;
  document.body.classList.add('sending'); // hides the toolbar, to leave more room for the grid
  $('sender').hidden = false;
  keepAwake();
  run(file).catch(err => { close(); fullScreen(false); message(`Stopped: ${err.message}`, true); });
}

function close() {
  file = next = null;
  $('sender').hidden = true;
  $('picker').hidden = false;
  document.body.classList.remove('sending');
  if (wakeLock) wakeLock.release();
  wakeLock = null;
}

// Full screen fits more rows in each grid. Browsers only allow it straight after
// a click or key press, and choosing a file can use that up. If it's refused,
// the button stays in view, and clicking the grid does the same.
function fullScreen(on) {
  if (!document.fullscreenEnabled || on === Boolean(document.fullscreenElement)) return;
  (on ? document.documentElement.requestFullscreen() : document.exitFullscreen()).catch(() => {});
}
document.addEventListener('fullscreenchange', () => {
  const on = Boolean(document.fullscreenElement);
  $('full').hidden = on;
  $('sender').classList.toggle('full', on);
  next = null; // fit the grid again, even while paused
});

// Stops the screen from sleeping. Not essential, so failures are fine.
async function keepAwake() {
  try {
    wakeLock = await navigator.wakeLock.request('screen');
  } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (file && document.visibilityState === 'visible') keepAwake();
});

// Opens below the grid, never over it, so the phone can keep reading.
function showHelp(on) {
  $('help').hidden = !on;
  $('more').setAttribute('aria-expanded', on);
}

function press(key) {
  if (!file) return false;
  if (key === '?') showHelp($('help').hidden);
  else if (key === 'Escape' && !$('help').hidden) showHelp(false);
  else if (key === ' ') paused = !paused;
  else if (key === '+' || key === '=') fps = Math.min(fps + 1, MAX_FPS);
  else if (key === '-' || key === '_') fps = Math.max(fps - 1, 1);
  else if (key === ']') cols = Math.min(cols + 20, MAX_COLS);
  else if (key === '[') cols = Math.max(cols - 20, MIN_COLS);
  else if (key === 'r') [cols, fps] = STANDARD;
  else if (key === 'f') fullScreen(!document.fullscreenElement);
  else return false;
  if (key === '[' || key === ']' || key === 'r') next = null;
  report();
  return true;
}

addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey || $('receiver').open) return;
  if (press(e.key)) e.preventDefault();
});
for (const button of document.querySelectorAll('[data-key]')) {
  button.onclick = () => {
    press(button.dataset.key);
    button.blur(); // so the space bar pauses instead of pressing it again
  };
}
$('full').hidden = !document.fullscreenEnabled; // iPhones don't have it
$('main').onclick = () => fullScreen(true);
$('done').onclick = () => {
  close();
  fullScreen(false);
};
$('link').onclick = () => $('receiver').showModal();
$('choose').onclick = () => $('file').click();
$('file').onchange = e => {
  const [chosen] = e.target.files;
  e.target.value = ''; // so choosing the same file again still counts
  if (chosen) open(chosen);
};
addEventListener('dragover', e => {
  e.preventDefault();
  $('picker').classList.add('over');
});
addEventListener('dragleave', () => $('picker').classList.remove('over'));
addEventListener('drop', e => {
  e.preventDefault();
  $('picker').classList.remove('over');
  const { files } = e.dataTransfer;
  if (!files.length || document.body.classList.contains('scanning')) return;
  switchTo('send');
  if (files.length > 1) {
    if (!file) message('One file at a time. Zip them together first.', true);
  } else {
    close();
    open(files[0]);
  }
});

modes.send = {
  leave() {
    opening++; // a file still being prepared must not start sending
    message('');
    close();
    fullScreen(false);
  },
};
