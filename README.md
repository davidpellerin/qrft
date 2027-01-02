# qrft

Sends a file from a screen to a camera, using nothing but a web page. The
sender turns a file into an animated QR-like code. The receiver watches it through
a camera and rebuilds the file. The file never touches a network.

**Open it on both devices:** https://qrft.me/

It is a single page. **Send a file** lets you choose a file and starts sending it, and
**Receive a file** starts the camera. Below them are questions and answers, and the version.

Building needs [Node](https://nodejs.org) and nothing else. With
[just](https://just.systems) installed, `just` lists all the commands:

    just open      # build, then open the page
    just serve     # serve the page on localhost
    just test      # run the tests
    just publish   # publish main again, without a new merge

Without it: `node build.js` and `node test.js`. The built page,
`dist/index.html`, is one self-contained HTML file that also works offline.

Browsers only allow camera access on HTTPS or localhost, so use the public
site on phones.

Merging into `main` tests, builds and publishes the site, using the GitHub Actions
workflow in `.github/workflows/pages.yml`. The site holds only the built page,
the picture for shared links, and `send.html`, which forwards old links to the page.

## Getting the most speed

Press **Send a file** and choose your file, or drop it on the page. It starts sending right
away, with a grid of 400 columns, shown 10 times a second, which works well on an iPhone
16 and 17. Hold the phone sideways and fill its view with the grid. Press `F` for full
screen, which fits more data in each grid.

The sender can't tell when the phone has the whole file, so keep it open until the phone
says **File received**, then press **Stop**. You can then send another file at the same speed.

Full screen shows only the grid, to fit as much data as possible. Move the mouse to see
the controls, and press `Esc` to leave. The keys work there too: `Space` pauses. The
sliders button, or `?`, changes the grid and speed. To adjust the setting yourself, press **Details** on
the receiver to see how many bands it reads. If it reads few, press `[` for a coarser
grid or `-` to slow down. If it reads them all, try `]` and `+`. Press `0` to go back
to the standard settings. None of these lose the progress made so far.

In a wide window, a sidebar next to the grid shows the file's name, size and SHA-256,
and a QR code that opens the page on a phone, for sending to a room full of people.
Sending is about 20% slower with it. Full screen hides it, and so does pressing `S`.

qrft is best for files under 15 MB, as you have to hold the phone still the whole time. Files
can be up to 256 MB. At the standard settings, a typical computer screen sends 166 to 277 KB/s,
so 15 MB takes 1 to 2 minutes and 256 MB takes 16 to 26 minutes, or longer if the phone
misses packets. The sender shows an estimate of the whole time for your file. It can't
count down, as it doesn't know what the phone has. The phone shows the time left.

The receiver checks the SHA-256 itself, and both sides
show it.

## Code

- `web/protocol.js`: the file format, packets and repair packets
- `web/grid.js`: drawing and reading the colour grid, and error correction
- `web/index.html`: the page, its styles and text, and the switch to sending and receiving
- `web/send.js`, `web/receive.js`: the two halves of the page
- `web/landing.js`: the moving picture at the top of the page
- `web/preview.png`: the picture shown with shared links
- `web/rick.jpg`: nothing to see here
- `web/vendor/`: the QR code scanner, zxing-wasm

## License

[MIT](LICENSE). The bundled QR code scanner has its own licenses: zxing-wasm is
MIT, and the zxing-cpp code inside it is Apache 2.0.
