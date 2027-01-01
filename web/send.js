// The sending half of the page.
const MIN_COLS = 80, MAX_COLS = 480, MAX_FPS = 30;
const canvas = $('canvas'), statusLine = $('send-status');
const ctx = canvas.getContext('2d', { alpha: false });
const BORDER = 3; // white cells around the grid
const STANDARD = [400, 10]; // columns and grids per second. Works well on an iPhone 16 and 17
let [cols, fps] = STANDARD;
let file = null; // { name, encoder } being sent
let ready = null; // the same, for the file chosen on the first screen
let view = null, viewKey = '', seq = 0, paused = false, next = null, wakeLock = null;

// Sizes the grid to the window, using a whole number of device pixels per cell.
function fit() {
  const box = $('main'), dpr = devicePixelRatio;
  const w = Math.floor(box.clientWidth * dpr), h = Math.floor(box.clientHeight * dpr);
  // A sidebar takes columns away rather than making the cells smaller, so the grid
  // can be read from just as far.
  const all = Math.floor($('show').clientWidth * dpr), cell = Math.max(1, Math.floor(all / (cols + 2 * BORDER)));
  const base = Math.min(cols, Math.floor(w / cell) - 2 * BORDER);
  const rows = Math.floor(h / cell) - 2 * BORDER;
  // Fill what is left at the sides with more columns. Stop short of the next
  // setting, and of 16:9, beyond which a camera would have to back away.
  const wide = Math.max(base, Math.min(base + 19,
    Math.floor(w / cell) - 2 * BORDER, Math.floor((rows + 2 * BORDER) * 16 / 9) - 2 * BORDER));
  const key = [wide, rows, cell, dpr].join();
  if (key === viewKey) return;
  const lay = rows >= 50 && base >= 50 && all >= cell * (cols + 2 * BORDER) ? qrftGrid.layout(wide, rows, Boolean(clip)) : null;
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
  return { cells: qrftGrid.encode(lay, packets, clip && dance(lay)), lay, cell, dpr };
}

// --- Sidebar ---
//
// Tells people what they are getting and how. Full screen hides it.
const SITE = 'https://davidpellerin.github.io/qrft/';

function fillSidebar({ name, size: bytes, encoder }) {
  // A long name loses its middle, never its ending, which says what the file is.
  $('show-name').textContent = name.length > 50 ? `${name.slice(0, 32)}…${name.slice(-16)}` : name;
  $('show-size').textContent = size(bytes);
  showHash($('show-hash'), encoder.sha256);
}

// The link has to work on a phone, so this page's own address only counts on the web.
function drawLink() {
  const own = location.origin + location.pathname;
  const link = own.startsWith('https:') && own.length <= qrftGrid.LINK_MAX ? own : SITE;
  const code = qrftGrid.qrLink(link), N = qrftGrid.LINK;
  let path = '';
  code.forEach((black, i) => { if (black) path += `M${i % N} ${Math.floor(i / N)}h1v1h-1z`; });
  $('link-code').setAttribute('viewBox', `0 0 ${N} ${N}`);
  $('link-path').setAttribute('d', path);
  $('link-text').textContent = link.replace(/^https:\/\/|\/$/g, '');
}

// --- Never gonna give you up ---
//
// R draws a few seconds of dancing in the grid's green. The file still gets
// through, in red and blue, at two thirds of the speed.
const CLIP = { w: 240, h: 150, across: 8, frames: 48, fps: 10 };
let clip = null, sheet = null; // the picture of all the frames, while dancing and once loaded
const small = new OffscreenCanvas(1, 1), smallCtx = small.getContext('2d', { willReadFrequently: true });

async function rickroll() {
  const mine = file;
  if (!sheet) {
    const image = new Image();
    image.src = `data:image/jpeg;base64,${RICK}`;
    await image.decode();
    sheet = image;
  }
  if (file !== mine) return; // finished meanwhile
  clip = clip ? null : sheet;
  refit();
}

// Returns the current frame as one bright or dark dot per cell.
function dance({ cols, rows }) {
  const { w, h, across, frames, fps: rate } = CLIP;
  const n = Math.floor(performance.now() / 1000 * rate) % frames;
  // Fill the grid. What doesn't fit is cut off at the sides or the bottom.
  const scale = Math.max(cols / w, rows / h), sw = cols / scale, sh = rows / scale;
  if (small.width !== cols || small.height !== rows) {
    small.width = cols;
    small.height = rows;
  }
  smallCtx.drawImage(clip, n % across * w + (w - sw) / 2, Math.floor(n / across) * h, sw, sh, 0, 0, cols, rows);
  const { data } = smallCtx.getImageData(0, 0, cols, rows);
  // Dots average out as light, not as pixel values, hence the power. Each dot's
  // error is passed on to its neighbours (Floyd-Steinberg).
  const light = new Float32Array(cols * rows), dots = new Uint8Array(cols * rows);
  for (let i = 0; i < light.length; i++) light[i] = (data[i * 4] / 255) ** 1.8;
  for (let y = 0, i = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++, i++) {
      dots[i] = light[i] > 0.5 ? 1 : 0;
      const error = (light[i] - dots[i]) / 16, right = x + 1 < cols;
      if (right) light[i + 1] += error * 7;
      if (y + 1 === rows) continue;
      if (x) light[i + cols - 1] += error * 3;
      light[i + cols] += error * 5;
      if (right) light[i + cols + 1] += error;
    }
  }
  return dots;
}

// Makes the next grid from scratch, after a change to how it looks.
function refit() {
  next = null;
  viewKey = '';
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

// Fills up each time as many packets have been shown as it takes to hold the file.
// It says nothing about what the phone has: the sender can't know.
function showPlay() {
  const { k } = file.encoder;
  const part = view && k > view.lay.packets ? seq % k / k : 1; // a tiny file fits in every grid
  $('played').style.transform = `scaleX(${part})`;
}

function report() {
  showPlay();
  if (!view) {
    statusLine.textContent = 'Window too small for this grid. Enlarge it or press [ for a coarser grid.';
    return;
  }
  const { lay } = view;
  const { length } = file.encoder, rate = lay.packets * (qrftGrid.PACKET - 17) * fps;
  // The sidebar already says what is being sent, and full screen has no room to.
  const named = $('side').offsetWidth || document.fullscreenElement ? [] : [file.name, size(length)];
  statusLine.textContent = [...named, paused ? 'Paused' : 'Sending', `${size(rate)}/s`].join(' · ');
}

// Shows on the buttons what they would do now.
function showState() {
  const label = (id, text, key) => {
    $(id).title = `${text} (${key})`;
    $(id).setAttribute('aria-label', text);
  };
  const on = Boolean(document.fullscreenElement);
  $('sender').classList.toggle('full', on);
  $('sender').classList.toggle('paused', paused);
  label('pause', paused ? 'Play' : 'Pause', 'Space');
  label('full', on ? 'Leave full screen' : 'Full screen', 'F');
  $('sidebar').setAttribute('aria-pressed', !$('side').hidden);
  $('show-cols').textContent = cols;
  $('show-fps').textContent = `${fps} fps`;
}

async function run(mine) {
  let due = performance.now();
  while (file === mine) {
    if (mode !== 'send') { // nobody can see the grid, so wait rather than send
      await new Promise(r => setTimeout(r, 100));
      continue;
    }
    if (!paused || !next) next = prepare();
    // Always wait for at least one screen refresh. Otherwise a grid that takes too
    // long to prepare would leave the browser no time to draw or notice clicks.
    do await new Promise(requestAnimationFrame); while (performance.now() < due - 4);
    if (file !== mine) return;
    if (mode !== 'send') continue;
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

// Shows the chosen file, if there is one, and whether it can be sent.
function setReady(chosen) {
  ready = chosen;
  $('start-sending').disabled = !ready;
  $('unchosen').hidden = Boolean(ready);
  $('chosen').hidden = !ready;
  if (ready) $('chosen').textContent = `${size(ready.size)} · choose another`;
  $('choose-title').textContent = ready ? ready.name : 'Choose a file to send';
}

let opening = 0;
async function open(chosen) {
  const { name } = chosen, mine = ++opening;
  setReady(null);
  message(`Preparing ${name}…`);
  try {
    if (chosen.size > qrft.MAX_FILE) throw new Error('files can be at most 256 MB');
    const encoder = await qrft.Encoder.create(name, new Uint8Array(await chosen.arrayBuffer()));
    if (mine !== opening) return; // another file was chosen meanwhile
    message('');
    setReady({ name, encoder, size: chosen.size });
    $('start-sending').focus();
  } catch (err) {
    if (mine !== opening) return;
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
  clip = null;
  showSettings(false);
  showState();
  fillSidebar(file);
  showHash($('send-hash'), file.encoder.sha256);
  $('picker').hidden = true;
  $('sender').hidden = false;
  if (mode === 'send') show(); // another tab may have been chosen meanwhile
  run(file).catch(err => { close(); fullScreen(false); message(`Stopped: ${err.message}`, true); });
}

function close() {
  file = next = null;
  $('sender').hidden = true;
  $('picker').hidden = false;
  hide();
}

// Gives the window over to the grid, and back.
function show() {
  document.body.classList.add('sending');
  keepAwake();
}
function hide() {
  document.body.classList.remove('sending');
  if (wakeLock) wakeLock.release();
  wakeLock = null;
}

// Full screen shows nothing but the grid, and fits more rows in it. It's up to the
// user: the button, F, or a click on the grid.
function fullScreen(on) {
  if (!document.fullscreenEnabled || on === Boolean(document.fullscreenElement)) return;
  (on ? document.documentElement.requestFullscreen() : document.exitFullscreen()).catch(() => {});
}
document.addEventListener('fullscreenchange', () => {
  showState();
  wake();
  next = null; // fit the grid again, even while paused
});

// Stops the screen from sleeping. Not essential, so failures are fine.
async function keepAwake() {
  try {
    wakeLock = await navigator.wakeLock.request('screen');
  } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (file && mode === 'send' && document.visibilityState === 'visible') keepAwake();
});

// In full screen, the controls show for a moment after the mouse moves, or a tap.
let resting = 0;
function wake() {
  $('sender').classList.add('awake');
  clearTimeout(resting);
  resting = setTimeout(() => {
    if (matchMedia('(hover: hover)').matches && $('sender').querySelector('footer:hover')) wake();
    else $('sender').classList.remove('awake');
  }, 2500);
}
$('sender').onpointermove = $('sender').onpointerdown = wake;

function showSettings(on) {
  $('settings').hidden = !on;
  $('more').setAttribute('aria-expanded', on);
}

function press(key) {
  if (!file || mode !== 'send') return false;
  if (key === '?') showSettings($('settings').hidden);
  else if (key === 'Escape' && !$('settings').hidden) showSettings(false);
  else if (key === ' ') paused = !paused;
  else if (key === '+' || key === '=') fps = Math.min(fps + 1, MAX_FPS);
  else if (key === '-' || key === '_') fps = Math.max(fps - 1, 1);
  else if (key === ']') cols = Math.min(cols + 20, MAX_COLS);
  else if (key === '[') cols = Math.max(cols - 20, MIN_COLS);
  else if (key === '0') {
    [cols, fps] = STANDARD;
    clip = null;
  } else if (key === 'r') rickroll().catch(() => {});
  else if (key === 's' && !document.fullscreenElement) {
    $('side').hidden = !$('side').hidden;
    refit();
  } else if (key === 'f') fullScreen(!document.fullscreenElement);
  else return false;
  if (key === '[' || key === ']' || key === '0') refit();
  showState();
  report();
  return true;
}

addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (press(e.key)) e.preventDefault();
});
for (const button of document.querySelectorAll('[data-key]')) {
  button.onclick = () => {
    press(button.dataset.key);
    button.blur(); // so the space bar pauses instead of pressing it again
  };
}
$('full').hidden = !document.fullscreenEnabled; // iPhones don't have it
document.body.classList.toggle('no-full', !document.fullscreenEnabled);
$('done').onclick = () => {
  close();
  fullScreen(false);
};
$('start-sending').onclick = () => begin({ ...ready }); // a copy, so that an earlier run of it ends
$('choose').onclick = () => $('file').click();
$('file').onchange = e => {
  const [chosen] = e.target.files;
  e.target.value = ''; // so choosing the same file again still counts
  if (chosen) open(chosen);
};
drawLink();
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
    fullScreen(false);
    open(files[0]);
  }
});

// The file stays while another tab is open, and carries on from the same place.
modes.send = {
  enter() {
    if (file) show();
  },
  leave() {
    hide();
    fullScreen(false);
  },
};
