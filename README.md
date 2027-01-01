# qrft

Sends a file from a screen to a camera, using nothing but a web page. The
sender turns a file into an animated QR-like code. The receiver watches it through
a camera and rebuilds the file. The file never touches a network.

**Open it on both devices:** https://davidpellerin.github.io/qrft/

It opens on **Home**, which shows how it works and has tips and the version. Choose
**Send** or **Receive** at the top, or add `#send` or `#receive` to the address to go
straight there. The QR code shown while sending opens Receive.

Building needs [Node](https://nodejs.org) and nothing else. With
[just](https://just.systems) installed, `just` lists all the commands:

    just send      # build, then open the page, ready to send
    just serve     # serve the page on localhost
    just test      # run the tests
    just publish   # publish main again, without a new merge

Without it: `node build.js` and `node test.js`. The built page,
`dist/index.html`, is one self-contained HTML file that also works offline.

Browsers only allow camera access on HTTPS or localhost, so use the public
site on phones.

Merging into `main` tests, builds and publishes the site, using the GitHub Actions
workflow in `.github/workflows/pages.yml`. The site holds only the built page and
`send.html`, which forwards old links to it.

## Getting the most speed

Open the sender, and choose your file or drop it on the page. It starts sending right
away, with a grid of 400 columns, shown 10 times a second, which works well on an iPhone
16 and 17. Hold the phone sideways and fill its view with the grid. Press `F` for full
screen, which fits more data in each grid.

The sender can't tell when the phone has the whole file, so press **Stop** when it
does. You can then send another file at the same speed.

Full screen shows only the grid, to fit as much data as possible. Move the mouse to see
the controls, and press `Esc` to leave. The keys work there too: `Space` pauses. The
sliders button, or `?`, changes the grid and speed. To adjust the setting yourself, press **Details** on
the receiver to see how many bands it reads. If it reads few, press `[` for a coarser
grid or `-` to slow down. If it reads them all, try `]` and `+`. Press `0` to go back
to the standard settings. None of these lose the progress made so far.

In a wide window, a sidebar next to the grid shows the file's name, size and SHA-256,
and a QR code that opens the page on a phone, for sending to a room full of people.
Sending is about 20% slower with it. Full screen hides it, and so does pressing `S`.

Files can be up to 256 MB. The receiver checks the SHA-256 itself, and both sides
show it.

## Code

- `web/protocol.js`: the file format, packets and repair packets
- `web/grid.js`: drawing and reading the colour grid, and error correction
- `web/index.html`: the page, its styles, the Home text, and the switch between them
- `web/send.js`, `web/receive.js`: the two halves of the page
- `web/sky.js`: the paper plane on the page for choosing a file
- `web/runway.js`: the runway on the page for receiving, and its progress lights
- `web/scene.js`: what those two share
- `web/landing.js`: the moving picture on the landing page
- `web/rick.jpg`: nothing to see here
- `web/vendor/`: the QR code scanner, zxing-wasm

## License

[MIT](LICENSE). The bundled QR code scanner has its own licenses: zxing-wasm is
MIT, and the zxing-cpp code inside it is Apache 2.0.
