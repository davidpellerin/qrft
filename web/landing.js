// The picture on the landing page: a Mac opens this page in a browser and sends a file, then
// an iPhone opens it too and, held up to the Mac, receives the file.
// The grids are real ones, but hold noise, so a camera pointed at them gets nothing.
const landing = (() => {
  const FRAMES = 6, COLS = 114, ROWS = 72;
  const EVERY = 125; // ms for each tick. A grid stays for two, to be easy on the eyes
  const SITE = 'qrft.me', TYPE = 25; // typed one letter per tick, from this one on
  const THUMB = 93; // the same on the phone
  const SCAN = [141, 169]; // while the phone reads the grid
  const AWAY = 208, CLOSE = AWAY + 6; // when the phone leaves, and then the browser closes
  const END = CLOSE + 6, STILL = 190; // the last tick, and the one to show to people who want no motion
  // From which tick until which each class is on the picture. The styles do the rest.
  const CUES = {
    // The Mac
    hover: [[9, 17]], launch: [[12, 20]], open: [[19, CLOSE]],
    typed: [[TYPE, CLOSE]], visit: [[34, CLOSE]], loaded: [[38, CLOSE]],
    aim: [[44, 49]], choose: [[49, 65]], chosen: [[56, 68]], confirm: [[63, 65]], grid: [[65, CLOSE]],
    click: [[11, 12], [47, 48], [56, 57], [63, 64]], quiet: [[22, 39], [70, AWAY + 2]],
    // The iPhone
    phone: [[69, AWAY]], app: [[82, END - 1]], keys: [[88, 103]], write: [[THUMB, END - 1]],
    pop: [[THUMB, THUMB + SITE.length]], went: [[103, END - 1]], site: [[107, END - 1]], ask: [[116, 124]],
    camera: [[125, END - 1]], level: [[131, END - 1]], done: [[SCAN[1], END - 1]],
    touch: [[80, 82], [86, 88], [101, 103], [113, 115], [122, 124]],
    'tap-app': [[81, 82]], go: [[101, 103]], 'tap-receive': [[113, 115]], 'tap-allow': [[122, 124]],
  };
  // Where the mouse goes, and when it sets off.
  const MOUSE = [[0, 470, 330], [4, 264, 470], [39, 122, 318], [51, 345, 236], [58, 556, 318], [66, 600, 300], [AWAY + 2, 470, 330]];
  const TOUCH = [[0, 79, 408], [84, 95, 411], [100, 180, 413], [110, 62, 194], [119, 139, 229]]; // and the finger
  const KEYS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'], KEY = 19.5;
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let screens = null, timer = 0, tick = 0;

  function picture(cols, rows) {
    const { PACKET, layout, encode } = qrftGrid, lay = layout(cols, rows);
    const packets = Array.from({ length: lay.packets }, () => crypto.getRandomValues(new Uint8Array(PACKET)));
    const cells = encode(lay, packets), canvas = document.createElement('canvas');
    canvas.width = cols;
    canvas.height = rows;
    const ctx = canvas.getContext('2d'), image = ctx.createImageData(cols, rows);
    cells.forEach((c, i) => image.data.set([c & 1 && 255, c & 2 && 255, c & 4 && 255, 255], i * 4));
    ctx.putImageData(image, 0, 0);
    return canvas.toDataURL();
  }

  // Every grid is in the page from the start, and only one shows, so none flickers while it loads.
  function build() {
    const pictures = Array.from({ length: FRAMES }, () => picture(COLS, ROWS));
    screens = ['scene-grid', 'scene-view', 'scene-far'].map(id => pictures.map(href => {
      const image = document.createElementNS('http://www.w3.org/2000/svg', 'image');
      for (const [name, value] of Object.entries({ href, width: COLS, height: ROWS })) image.setAttribute(name, value);
      $(id).append(image);
      return image;
    }));
    for (const image of document.querySelectorAll('.site-grid')) image.setAttribute('href', pictures[0]);
    drawKeys();
    const code = qrftGrid.qrLink('https://qrft.me/'), N = qrftGrid.LINK;
    let path = '';
    code.forEach((black, i) => { if (black) path += `M${i % N} ${Math.floor(i / N)}h1v1h-1z`; });
    for (const id of ['scene-code', 'site-path']) $(id).setAttribute('d', path);
    $('site-code').setAttribute('viewBox', `-4 -4 ${N + 8} ${N + 8}`); // with the white margin scanners need
  }

  // Where the middle of a key is on the phone's keyboard.
  function keyAt(letter) {
    if (letter === '.') return [143, 413];
    const row = KEYS.findIndex(keys => keys.includes(letter));
    return [102.5 + (KEYS[row].indexOf(letter) - (KEYS[row].length - 1) / 2) * KEY, 290 + row * 41];
  }

  function drawKeys() {
    const key = ([x, y], width, text, fill = '#fff', id = '') =>
      `<rect ${id} x="${x - width / 2}" y="${y - 16}" width="${width}" height="32" rx="5" fill="${fill}"/>`
      + `<text x="${x}" y="${y + 4}" fill="${id ? '#fff' : '#111'}">${text}</text>`;
    $('keys').innerHTML = [...KEYS.join('')].map(letter => key(keyAt(letter), KEY - 3.5, letter)).join('')
      + key([17, 372], 24, '⇧') + key([188, 372], 24, '⌫') + key([25, 413], 40, '123')
      + key([89, 413], 82, '') + key(keyAt('.'), 20, '.') + key([180, 413], 40, 'go', '#2f7df6', 'id="key-go"');
  }

  function paint() {
    const at = still.matches ? STILL : tick, grid = Math.floor(at / 2) % FRAMES;
    for (const images of screens) images.forEach((image, i) => { image.style.visibility = i === grid ? '' : 'hidden'; });
    for (const [name, times] of Object.entries(CUES)) {
      $('scene').classList.toggle(name, times.some(([from, to]) => at >= from && at < to));
    }
    const [, x, y] = MOUSE.findLast(([from]) => at >= from);
    $('cursor').style.transform = `translate(${x}px, ${y}px)`;
    $('app-name').textContent = $('scene').classList.contains('open') ? 'Safari' : 'Finder';
    const [, left, top] = TOUCH.findLast(([from]) => at >= from);
    $('touch').setAttribute('transform', `translate(${left} ${top})`);
    const typed = SITE.slice(0, Math.max(0, at - THUMB + 1));
    $('phone-text').textContent = typed;
    if (typed) {
      $('key-letter').textContent = typed.at(-1);
      $('key-pop').setAttribute('transform', `translate(${keyAt(typed.at(-1))})`);
    }
    $('typed-text').textContent = SITE.slice(0, Math.max(0, at - TYPE + 1));
    const read = (at - SCAN[0]) / (SCAN[1] - SCAN[0] - 1);
    $('scene-bar').setAttribute('width', 230 * Math.min(1, Math.max(0, read)));
  }

  function stop() {
    clearInterval(timer);
    timer = 0;
  }

  function play() {
    stop();
    if (!screens) build();
    tick = 0;
    paint();
    if (!still.matches) timer = setInterval(() => {
      if (document.hidden) return;
      tick = (tick + 1) % END;
      paint();
    }, EVERY);
  }
  still.addEventListener('change', () => { if (!$('home').hidden) play(); });

  return { play, stop };
})();
