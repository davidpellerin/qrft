// The receiving half of the page.
const video = $('video');

let decoder = null, startedAt = 0, stream = null, running = false, wakeLock = null, maxRate = 0, painted = 0, fileURL = null;
let saved = false; // whether the received file has been saved, as far as the page can tell
let landed = false; // whether a file has arrived
let attempt = 0; // changes whenever the camera is started or stopped

function status(text, kind = '') {
  $('status').textContent = text;
  $('status').className = kind;
}

// The runway shows whenever the camera doesn't. Another page may have been chosen meanwhile.
function showRunway() {
  if (mode === 'receive' && !running) runway.fly(landed);
}

function showProgress() {
  const part = decoder ? decoder.rank / decoder.k : 0;
  $('progress').value = part;
  runway.progress(part);
}

function duration(s) {
  return s < 60 ? `${Math.ceil(s)}s` : `${Math.floor(s / 60)}m ${Math.floor(s % 60)}s`;
}

async function startCamera(deviceId) {
  stopCamera();
  const mine = attempt;
  $('start').hidden = true;
  status('Starting the camera…');
  if (!navigator.mediaDevices) {
    status('The browser blocks the camera here. Open this page over HTTPS or on localhost.', 'bad');
    return;
  }
  const want = { width: { ideal: 1920 }, height: { ideal: 1080 } };
  if (deviceId) want.deviceId = { exact: deviceId };
  else want.facingMode = 'environment';
  try {
    let opened;
    // More frames mean more clean looks at each grid. iOS ignores a mere
    // preference for 60 fps, so insist first and settle for less if refused.
    try {
      opened = await navigator.mediaDevices.getUserMedia({ video: { ...want, frameRate: { min: 50, ideal: 60 } } });
    } catch (err) {
      if (err.name !== 'OverconstrainedError') throw err;
      opened = await navigator.mediaDevices.getUserMedia({ video: { ...want, frameRate: { ideal: 60 } } });
    }
    if (mine !== attempt) { // stopped while the browser was asking for permission
      opened.getTracks().forEach(t => t.stop());
      return;
    }
    stream = opened;
    video.hidden = false;
    video.srcObject = stream;
    await video.play();
  } catch (err) {
    if (mine !== attempt) return;
    stopCamera();
    status(`Camera unavailable: ${err.message}`, 'bad');
    $('start').hidden = false;
    return;
  }
  if (mine !== attempt) return;
  const track = stream.getVideoTracks()[0];
  const current = track.getSettings().deviceId;
  maxRate = Math.round(track.getCapabilities?.().frameRate?.max || 0);
  const cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
  if (mine !== attempt) return;
  // iPhones default to a virtual camera that switches lenses. Use the main lens.
  // Camera names are only visible once the first camera has been allowed.
  const mainLens = cams.find(d => /^back camera$/i.test(d.label.trim()));
  if (!deviceId && mainLens && mainLens.deviceId !== current) return startCamera(mainLens.deviceId);
  $('cameras').replaceChildren(...cams.map((d, i) =>
    new Option(d.label || `Camera ${i + 1}`, d.deviceId, false, d.deviceId === current)));
  $('cameras').hidden = cams.length < 2 || Boolean(mainLens);
  running = true;
  errors = 0;
  keepAwake();
  status('Looking for the grid…');
  runway.stop();
  document.body.classList.add('scanning');
  showProgress();
  resetGuide();
  resetStats();
  scan(stream);
}

// Stops a phone from dimming mid-transfer. Not essential, so failures are fine.
async function keepAwake() {
  try {
    wakeLock = await navigator.wakeLock.request('screen');
  } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (running && document.visibilityState === 'visible') keepAwake();
});

function stopCamera() {
  attempt++;
  running = false;
  video.hidden = true; // or it leaves a black box
  document.body.classList.remove('scanning');
  if (wakeLock) wakeLock.release();
  wakeLock = null;
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = null;
  showRunway();
}

// Runs in each worker: finds and decodes the grid in one camera frame.
function workerMain() {
  let canvas = null, ctx = null, others = 0;
  onmessage = async ({ data }) => {
    if (data.wasm) {
      ZXingWASM.prepareZXingModule({ overrides: { wasmBinary: data.wasm.buffer } });
      return;
    }
    const { bitmap } = data, began = performance.now();
    const result = { corners: 0, bands: 0, packets: [] };
    try {
      const { width, height } = bitmap;
      if (canvas?.width !== width || canvas.height !== height) {
        canvas = new OffscreenCanvas(width, height);
        ctx = canvas.getContext('2d', { willReadFrequently: true });
      }
      ctx.drawImage(bitmap, 0, 0);
      const image = ctx.getImageData(0, 0, width, height);
      // The grid has a QR code in each corner. If the last picture held another one, such
      // as the sidebar's, look for one more. Always doing so would waste time.
      const gotImage = performance.now();
      const found = await ZXingWASM.readBarcodes(image, { formats: ['QRCode'], maxNumberOfSymbols: 4 + others });
      const codes = found.filter(code => code.text.startsWith('QRFT1 '));
      others = found.length > codes.length ? 1 : 0;
      const gotCodes = performance.now();
      result.corners = codes.length;
      const grid = qrftGrid.locate(codes);
      if (grid) {
        result.grid = `${grid.lay.cols}×${grid.lay.rows}`;
        result.bands = grid.lay.packets;
        result.outline = qrftGrid.outline(grid);
        result.packets = qrftGrid.decode(image, grid).map(raw => raw && qrft.parsePacket(raw)).filter(Boolean);
      }
      result.stages = [gotImage - began, gotCodes - gotImage, performance.now() - gotCodes];
    } catch (err) {
      result.error = err.message;
    }
    bitmap.close();
    result.ms = performance.now() - began;
    postMessage(result);
  };
}

const idle = [];
const MAX_ERRORS = 30; // in a row. A single bad frame does no harm
let errors = 0;
const workers = Math.min(6, Math.max(3, navigator.hardwareConcurrency || 4));
let ready = false;
// Only needed for receiving, so they wait until that is chosen.
function startWorkers() {
  if (ready) return;
  ready = true;
  const wasm = Uint8Array.from(atob(WASM), c => c.charCodeAt(0));
  const source = ['zxing', 'protocol', 'grid'].map(id => $(`lib-${id}`).textContent);
  source.push(`(${workerMain})();`);
  const url = URL.createObjectURL(new Blob([source.join('\n')], { type: 'text/javascript' }));
  for (let i = 0; i < workers; i++) {
    const worker = new Worker(url);
    worker.postMessage({ wasm });
    worker.onerror = e => fail(e.message);
    worker.onmessage = ({ data }) => {
      idle.push(worker);
      if (!running) return;
      if (data.error) {
        if (++errors >= MAX_ERRORS) fail(data.error);
        return;
      }
      errors = 0;
      tally(data);
      guide(data);
      receive(data.packets);
    };
    idle.push(worker);
  }
}

// Keeps the progress made so far, like stop().
function fail(message) {
  stopCamera();
  status(`Decoder failed: ${message}`, 'bad');
  $('start').hidden = false;
}

// Counts over the last second, to show where frames get lost.
let stats, detailed = false;
function resetStats() {
  stats = { since: performance.now(), camera: 0, decoded: 0, located: 0, read: 0, bands: 0, ms: 0, stages: [0, 0, 0], corners: 0, grid: '' };
}
function tally(r) {
  stats.decoded++;
  stats.ms += r.ms;
  r.stages.forEach((ms, i) => { stats.stages[i] += ms; });
  stats.corners = r.corners;
  if (!r.grid) return;
  stats.located++;
  stats.grid = r.grid;
  stats.bands += r.bands;
  stats.read += r.packets.length;
}
function showStats() {
  const s = stats, seconds = (performance.now() - s.since) / 1000;
  if (seconds < 1) return;
  const stage = i => (s.stages[i] / s.decoded).toFixed(0);
  const parts = [
    `camera ${video.videoWidth}×${video.videoHeight} at ${(s.camera / seconds).toFixed(0)} fps${maxRate ? ` (max ${maxRate})` : ''}`,
    `decoded ${(s.decoded / seconds).toFixed(0)} fps (${workers} at once, ${s.decoded ? (s.ms / s.decoded).toFixed(0) : '–'} ms each` +
      `${s.decoded ? `: image ${stage(0)}, corners ${stage(1)}, grid ${stage(2)}` : ''})`,
    s.located ? `grid ${s.grid} found in ${Math.round(100 * s.located / s.decoded)}%` : `grid not found (${s.corners} of 4 corners)`,
  ];
  if (s.bands) parts.push(`bands read ${Math.round(100 * s.read / s.bands)}%`);
  $('quality').textContent = parts.join(' · ');
  $('quality').hidden = !detailed;
  resetStats();
}

// --- Aiming guide ---
//
// Drawn only from what the decoder already found, a few times a second and with
// no animation, so it takes nothing from decoding.
const GUIDE_MS = 100, HINT_MS = 500;
let aim;
function resetGuide() {
  aim = { size: '', drawn: 0, hinted: performance.now(), lost: 0, frames: 0, corners: 0, found: 0, bands: 0, read: 0, last: null };
  $('hint').textContent = '';
  turn('');
}

// Lays the page out for how the phone is held. With portrait lock on, the page
// stays upright when the phone is turned, but the grid then appears on its side.
const landscape = matchMedia('(orientation: landscape)');
let turned = '';
function turn(way) {
  turned = landscape.matches ? '' : way;
  if (turned) document.body.dataset.turn = turned;
  else delete document.body.dataset.turn;
  document.body.classList.toggle('sideways', landscape.matches || turned !== '');
}
landscape.addEventListener('change', () => turn(''));

// Which way the grid's top edge points in the picture. In between, nothing changes.
function gridTurn([a, b]) {
  const x = b[0] - a[0], y = b[1] - a[1];
  if (Math.abs(y) > 2 * Math.abs(x)) return y > 0 ? 'right' : 'left';
  return Math.abs(x) > 2 * Math.abs(y) ? '' : turned;
}

function guide(r) {
  const now = performance.now(), w = video.videoWidth, h = video.videoHeight;
  aim.frames++;
  aim.corners = Math.max(aim.corners, r.corners);
  if (r.outline) {
    aim.found++;
    aim.bands += r.bands;
    aim.read += r.packets.length;
    aim.last = r;
    aim.lost = 0;
  } else {
    aim.lost++;
  }
  if (now - aim.hinted >= HINT_MS) {
    if (aim.found) turn(gridTurn(aim.last.outline));
    $('hint').textContent = hint(w, h);
    $('overlay').setAttribute('class', !aim.found ? '' : aim.read / aim.bands >= 0.4 ? 'good' : 'weak');
    Object.assign(aim, { hinted: now, frames: 0, corners: 0, found: 0, bands: 0, read: 0 });
  }
  if (now - aim.drawn < GUIDE_MS) return;
  aim.drawn = now;
  if (aim.size !== `${w} ${h}`) { // first frame, or the phone was turned
    aim.size = `${w} ${h}`;
    $('overlay').setAttribute('viewBox', `0 0 ${w} ${h}`);
    aim.last = r.outline ? r : null;
    if (!aim.last) aim.found = 0; // the hint needs a position
  }
  // Keep the last position through a few unreadable frames, to avoid flicker.
  if (r.outline) drawGuide(r.outline, w, h);
  else if (!aim.last || aim.lost > 10) drawGuide(target(w, h), w, h);
}

// Where to aim before the grid is found: a laptop-shaped box.
function target(w, h) {
  const bw = Math.min(w * 0.92, h * 0.92 * 1.6), bh = bw / 1.6;
  const x = (w - bw) / 2, y = (h - bh) / 2;
  return [[x, y], [x + bw, y], [x + bw, y + bh], [x, y + bh]];
}

function drawGuide(points, w, h) {
  const at = (a, b, t) => `${(a[0] + (b[0] - a[0]) * t).toFixed(1)} ${(a[1] + (b[1] - a[1]) * t).toFixed(1)}`;
  $('shade').setAttribute('d', `M0 0H${w}V${h}H0ZM${points.map(p => at(p, p, 0)).join('L')}Z`);
  $('brackets').setAttribute('d', points.map((p, i) =>
    `M${at(p, points[(i + 3) % 4], 0.12)}L${at(p, p, 0)}L${at(p, points[(i + 1) % 4], 0.12)}`).join(''));
}

function hint(w, h) {
  if (!aim.found) return aim.corners ? 'Fit all four corners in view' : 'Point at the sending screen';
  const [a, b, , d] = aim.last.outline;
  const gridW = Math.hypot(b[0] - a[0], b[1] - a[1]), gridH = Math.hypot(d[0] - a[0], d[1] - a[1]);
  const upright = Math.abs(b[0] - a[0]) > Math.abs(b[1] - a[1]);
  if (upright && gridW > gridH * 1.2 && h > w) return 'Turn your phone sideways';
  const [across, down] = upright ? [gridW / w, gridH / h] : [gridW / h, gridH / w];
  if (Math.max(across, down) < 0.75) return 'Move closer';
  if (aim.read / aim.bands < 0.4) return 'Hold steady';
  return '';
}

const nextFrame = () => new Promise(r =>
  video.requestVideoFrameCallback ? video.requestVideoFrameCallback(r) : requestAnimationFrame(r));

// Hands each new camera frame to a free worker, or skips it if all are busy.
async function scan(mine) {
  while (running && stream === mine) {
    await nextFrame();
    if (!running || stream !== mine) return;
    stats.camera++;
    showStats();
    const worker = idle.pop();
    if (!worker) continue;
    try {
      const bitmap = await createImageBitmap(video);
      worker.postMessage({ bitmap }, [bitmap]);
    } catch {
      idle.push(worker); // no frame available yet
    }
  }
}

async function receive(packets) {
  if (!packets.length) return;
  if (!decoder || decoder.key !== packets[0].key) {
    decoder = new qrft.Decoder(packets[0]);
    startedAt = performance.now();
  }
  let fresh = false;
  for (const packet of packets) {
    if (packet.key === decoder.key && decoder.add(packet)) fresh = true;
  }
  if (!fresh) return;

  const now = performance.now();
  if (!decoder.done && now - painted < 100) return;
  painted = now;
  showProgress();
  const seconds = (performance.now() - startedAt) / 1000;
  const got = decoder.length * decoder.rank / decoder.k;
  const pace = seconds > 1 ? ` · ${size(got / seconds)}/s · about ${duration(seconds / decoder.rank * (decoder.k - decoder.rank))} left` : '';
  status(`${size(got)} of ${size(decoder.length)}${pace}`);
  if (!decoder.done) return;

  stopCamera();
  status('Rebuilding file…');
  await new Promise(r => setTimeout(r, 50)); // let the status paint
  try {
    const file = await decoder.finish();
    fileURL = URL.createObjectURL(new Blob([file.data]));
    saved = false;
    $('save').href = fileURL;
    $('save').download = file.name;
    $('save').hidden = false;
    showHash($('hash-text'), file.sha256);
    $('hash').hidden = false;
    $('headline').textContent = 'File received';
    $('file-name').textContent = file.name;
    $('file-name').hidden = false;
    status(`${size(file.data.length)} in ${duration(seconds)}, checksum verified`);
    landed = true;
    showRunway();
    // Phones interrupt with a download prompt, so leave saving to the button there.
    if (!matchMedia('(pointer: coarse)').matches) $('save').click();
  } catch (err) {
    status(`Could not rebuild the file: ${err.message}`, 'bad');
  }
  $('start').hidden = true;
  $('again').hidden = false;
}

// Keeps the progress made so far, in case the same file is received again.
function stop() {
  stopCamera();
  status(decoder ? `Camera stopped at ${Math.floor(100 * decoder.rank / decoder.k)}%. Your progress is kept.` : 'Camera stopped.');
  $('start').hidden = false;
}

$('stop').onclick = stop;
$('details-toggle').onclick = () => {
  detailed = !detailed;
  $('details-toggle').setAttribute('aria-expanded', detailed);
  $('quality').hidden = !detailed || !$('quality').textContent;
};
$('start').onclick = () => startCamera();
$('cameras').onchange = e => { if (running) startCamera(e.target.value); };
$('save').onclick = () => { saved = true; };
$('again').onclick = () => {
  if (fileURL && !saved && !confirm("You haven't saved this file yet. Discard it?")) return;
  if (fileURL) URL.revokeObjectURL(fileURL);
  fileURL = decoder = null;
  landed = false;
  $('headline').textContent = 'Receive a file';
  for (const id of ['again', 'save', 'hash', 'quality', 'file-name']) $(id).hidden = true;
  startCamera($('cameras').value);
};

modes.receive = {
  enter() {
    startWorkers();
    showRunway();
  },
  leave() {
    // Only if the camera is on, or starting. A file that has arrived stays, to be saved later.
    if (running || ($('start').hidden && !decoder?.done)) stop();
    runway.stop();
  },
};
