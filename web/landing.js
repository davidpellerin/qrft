// The picture on the landing page: a phone held up to a laptop that is sending a file.
// The grids are real ones, but hold noise, so a camera pointed at them gets nothing.
const landing = (() => {
  const FRAMES = 6, EVERY = 250; // grids, and ms for each. Slow, to be easy on the eyes
  const SCAN = 16, HOLD = 26; // how many grids the phone scans for, then says it is done for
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
    const pictures = Array.from({ length: FRAMES }, () => picture(128, 110));
    screens = ['scene-grid', 'scene-view'].map(id => pictures.map(href => {
      const image = document.createElementNS('http://www.w3.org/2000/svg', 'image');
      for (const [name, value] of Object.entries({ href, width: 128, height: 110 })) image.setAttribute(name, value);
      $(id).append(image);
      return image;
    }));
    const code = qrftGrid.qrLink('https://davidpellerin.github.io/qrft/#receive'), N = qrftGrid.LINK;
    let path = '';
    code.forEach((black, i) => { if (black) path += `M${i % N} ${Math.floor(i / N)}h1v1h-1z`; });
    $('scene-code').setAttribute('d', path);
  }

  function paint() {
    const at = tick % (SCAN + HOLD), done = still.matches || at >= SCAN;
    for (const images of screens) images.forEach((image, i) => { image.style.visibility = i === tick % FRAMES ? '' : 'hidden'; });
    $('scene').classList.toggle('done', done);
    $('scene-bar').setAttribute('width', 190 * Math.min(1, at / (SCAN - 1)));
  }

  function stop() {
    clearInterval(timer);
    timer = 0;
  }

  function play() {
    stop();
    if (!screens) build();
    paint();
    if (!still.matches) timer = setInterval(() => {
      if (document.hidden) return;
      tick++;
      paint();
    }, EVERY);
  }
  still.addEventListener('change', () => { if (timer || mode === 'about') play(); });

  return { play, stop };
})();

modes.about = {
  enter() {
    document.body.classList.add('landing');
    landing.play();
  },
  leave() {
    document.body.classList.remove('landing');
    landing.stop();
  },
};
