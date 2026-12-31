// The receiving half of the page.
const video = $('video');

let decoder = null, startedAt = 0, stream = null, running = false, wakeLock = null, maxRate = 0, painted = 0, fileURL = null;
let attempt = 0; // changes whenever the camera is started or stopped

function status(text, kind = '') {
  $('status').textContent = text;
  $('status').className = kind;
}

function duration(s) {
  return s < 60 ? `${Math.ceil(s)}s` : `${Math.floor(s / 60)}m ${Math.floor(s % 60)}s`;
}

async function startCamera(deviceId) {
  stopCamera();
  const mine = attempt;
  $('start').hidden = true;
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
  keepAwake();
  status('Looking for the grid…');
  document.body.classList.add('scanning');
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

function stopCamera() {
  attempt++;
  running = false;
  video.hidden = true; // or it leaves a black box
  document.body.classList.remove('scanning');
  if (wakeLock) wakeLock.release();
  wakeLock = null;
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = null;
}

// Runs in each worker: finds and decodes the grid in one camera frame.
function workerMain() {
  let canvas = null, ctx = null;
  onmessage = async ({ data }) => {
    if (data.wasm) {
      ZXingWASM.prepareZXingModule({ overrides: { wasmBinary: data.wasm.buffer } });
      return;
    }
    const { bitmap, at } = data, began = performance.now();
    const result = { at, corners: 0, bands: 0, packets: [] };
    try {
      const { width, height } = bitmap;
      if (canvas?.width !== width || canvas.height !== height) {
        canvas = new OffscreenCanvas(width, height);
        ctx = canvas.getContext('2d', { willReadFrequently: true });
      }
      ctx.drawImage(bitmap, 0, 0);
      const image = ctx.getImageData(0, 0, width, height);
      // The grid has a QR code in each corner.
      const gotImage = performance.now();
      const codes = await ZXingWASM.readBarcodes(image, { formats: ['QRCode'], maxNumberOfSymbols: 4 });
      const gotCodes = performance.now();
      result.corners = codes.length;
      const grid = qrftGrid.locate(codes);
      if (grid) {
        result.grid = `${grid.lay.cols}×${grid.lay.rows}`;
        result.bands = grid.lay.packets;
        result.cols = grid.lay.cols;
        result.letter = grid.letter;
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
      if (data.error) return fail(data.error);
      tally(data);
      guide(data);
      tuning(data);
      receive(data.packets.filter(p => p.length)); // not practice packets
    };
    idle.push(worker);
  }
}

function fail(message) {
  stopCamera();
  status(`Decoder failed: ${message}`, 'bad');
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

// --- Trying out settings ---
//
// While the sender is optimizing, scores each setting and shows the best one's
// letter, for the person to press on the sender.
let tuner = null, tuned = 0, best = null, practising = false, accepted = false, shown = '';
const isTuning = () => performance.now() - tuned < 3000;

function tuning({ letter, packets, at }) {
  if (!letter) {
    const quiet = performance.now() - tuned;
    // The answer stays up until it is accepted, or a file arrives without letters.
    const over = best && !accepted ? quiet > 1000 && packets.some(p => p.length) : quiet > 3000;
    if (tuner && over) endTuning();
    return;
  }
  if (!best && !isTuning()) resetTuning();
  tuned = performance.now();
  if (best) return; // one round decides, so the answer never changes while it is being read
  if (!practising && packets.some(p => !p.length)) {
    practising = true;
    status('Testing the connection…');
  }
  tuner ??= new qrftTune.Tuner();
  tuner.add(letter, packets.map(p => p.id), at);
  best = tuner.best();
  if (best && practising) status('Test finished.');
  showTuning();
}

function showTuning() {
  const html = summary();
  if (html !== shown) $('tune').innerHTML = shown = html;
  $('tune').className = best && !accepted ? 'done' : '';
  $('tune').hidden = false;
}

// Progress while testing, then what won, by how much, and what to do about it.
function summary() {
  const again = '<button data-tune="again">Test again</button>';
  if (!best) return `<p class="big">Testing ${tuner.tested} of ${qrftTune.SETTINGS.length} settings</p><p>Hold the phone steady</p>`;
  if (!best.rate) return `<p class="big">Nothing readable</p><p>Move closer and hold steady</p><p class="row">${again}</p>`;
  if (accepted) return `<p class="press">Press <kbd>${best.letter}</kbd> on the computer</p>`;
  const all = tuner.results(), { cols, fps } = qrftTune.STANDARD;
  const speed = s => `${size(s.rate * qrft.BLOCK)}/s`;
  const standard = all.find(s => s.cols === cols && s.fps === fps);
  const others = all.filter(s => s.letter !== best.letter && s !== standard).slice(0, 2);
  const row = (s, name) => `<tr${s.letter === best.letter ? ' class="won"' : ''}><td>${s.letter}${name && ` (${name})`}</td><td>${s.cols} columns</td><td>${s.fps} fps</td><td>${speed(s)}</td></tr>`;
  const times = best.rate / standard.rate;
  const gain = best.letter === standard.letter ? 'the standard setting is already the best'
    : times >= 1.05 && times < Infinity ? `${times.toFixed(1)}× the standard speed` : `the best of the ${qrftTune.SETTINGS.length} settings`;
  return `<p class="big">Setting ${best.letter} is best</p><p>${speed(best)}, ${gain}</p>` +
    `<table>${row(best, '')}${others.map(s => row(s, '')).join('')}${best.letter === standard.letter ? '' : row(standard, 'standard')}</table>` +
    `${all[0].rate > best.rate ? '<p class="why">Speeds within 5% are too close to call</p>' : ''}` +
    `<p class="press">1. Press <kbd>${best.letter}</kbd> on the computer</p>` +
    `<p class="row"><button data-tune="accept" class="main">2. Start receiving</button>${again}</p>`;
}

$('tune').onclick = e => {
  const choice = e.target.dataset.tune;
  if (choice === 'again') resetTuning();
  if (choice !== 'accept') return;
  accepted = true;
  // If the computer is still testing, keep the letter on screen until it stops.
  if (running && isTuning()) showTuning();
  else endTuning();
};

function endTuning() {
  if (practising) status(best?.rate ? 'Ready. Choose a file on the computer.' : 'Looking for the grid…');
  resetTuning();
}

function resetTuning() {
  tuner = best = null;
  practising = accepted = false;
  $('tune').hidden = true;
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
      const at = performance.now(), bitmap = await createImageBitmap(video);
      worker.postMessage({ bitmap, at }, [bitmap]);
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
  $('progress').value = decoder.rank / decoder.k;
  const seconds = (performance.now() - startedAt) / 1000;
  const got = decoder.length * decoder.rank / decoder.k;
  const pace = seconds > 1 ? ` · ${size(got / seconds)}/s · about ${duration(seconds / decoder.rank * (decoder.k - decoder.rank))} left` : '';
  status(`${size(got)} of ${size(decoder.length)}${pace}`);
  if (!decoder.done) return;

  // A small file can finish before the test does. Let the test finish too.
  while (running && isTuning() && !best) {
    status('File received. Finishing the test…');
    await new Promise(r => setTimeout(r, 200));
  }
  if (!best) resetTuning(); // otherwise leave the answer on screen
  stopCamera();
  status('Rebuilding file…');
  await new Promise(r => setTimeout(r, 50)); // let the status paint
  try {
    const file = await decoder.finish();
    fileURL = URL.createObjectURL(new Blob([file.data]));
    $('save').href = fileURL;
    $('save').download = file.name;
    $('save').hidden = false;
    $('hash').textContent = `SHA-256 ${file.sha256}`;
    $('hash').hidden = false;
    status(`Received ${file.name} (${size(file.data.length)}) in ${duration(seconds)}. Checksum verified.`, 'ok');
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
  resetTuning();
  status('Camera stopped.');
  $('start').hidden = false;
}

$('stop').onclick = stop;
$('details-toggle').onclick = () => {
  detailed = !detailed;
  $('details-toggle').setAttribute('aria-expanded', detailed);
  $('quality').hidden = !detailed || !$('quality').textContent;
};
$('start').onclick = () => startCamera();
$('begin').onclick = () => {
  $('intro').hidden = true;
  $('panel').hidden = false;
  startCamera();
};
$('cameras').onchange = e => { if (running) startCamera(e.target.value); };
$('again').onclick = () => {
  if (fileURL) URL.revokeObjectURL(fileURL);
  fileURL = decoder = null;
  resetTuning();
  $('progress').value = 0;
  for (const id of ['again', 'save', 'hash', 'quality']) $(id).hidden = true;
  startCamera($('cameras').value);
};

modes.receive = {
  enter: startWorkers,
  leave() {
    // A file that has arrived stays, to be saved later.
    if (!$('panel').hidden && (running || !decoder?.done)) stop();
  },
};
