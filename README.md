# qrft

Sends a file from a screen to a camera, using nothing but a web page. The
sender turns a file into an animated QR-like code. The receiver watches it through
a camera and rebuilds the file. The file never touches a network.

**Open it on both devices:** https://qrft-95a86702b36a.s3.us-east-1.amazonaws.com/index.html

Choose **Send** or **Receive** at the top. Computers start on Send and phones on
Receive. Add `#send` or `#receive` to the address to pick one yourself. **About** has
instructions, tips and the version.

Building needs [Node](https://nodejs.org) and nothing else. With
[just](https://just.systems) installed, `just` lists all the commands:

    just send      # build, then open the page, ready to send
    just serve     # serve the page on localhost
    just test      # run the tests
    just publish   # update the public site
    just publish-s3   # or publish to your own S3 bucket (just teardown-s3 removes it)

Without it: `node build.js` and `node test.js`. The built page,
`dist/index.html`, is one self-contained HTML file that also works offline.

Browsers only allow camera access on HTTPS or localhost, so use the public
site on phones.

The site is served from the `gh-pages` branch, which holds only the built page and
`send.html`, which forwards old links to it.

## Getting the most speed

Open the sender and choose your file. It starts with a grid of 400 columns, shown 10
times a second, which works well on an iPhone 16 and 17. Hold the phone sideways and
fill its view with the grid. Click the grid or press `F` for full screen, which fits
more data in each grid. The sender tries to do this by itself, but some browsers don't
allow it after choosing a file.

The sender can't tell when the phone has the whole file, so press **Done** when it
does. You can then send another file at the same speed.

Full screen shows only the grid, to fit as much data as possible. The keys still work:
`Space` pauses, and `Esc` brings back the controls. Outside full screen, press `?` for
the other controls and details. To adjust the setting yourself, press **Details** on
the receiver to see how many bands it reads. If it reads few, press `[` for a coarser
grid or `-` to slow down. If it reads them all, try `]` and `+`. Press `R` to go back
to the standard settings. None of these lose the progress made so far.

Files can be up to 256 MB. The receiver checks the SHA-256 itself, and both sides
show it.

## Code

- `web/protocol.js`: the file format, packets and repair packets
- `web/grid.js`: drawing and reading the colour grid, and error correction
- `web/index.html`: the page, its styles, the About text, and the switch between them
- `web/send.js`, `web/receive.js`: the two halves of the page
- `web/vendor/`: the QR code scanner, zxing-wasm

## License

[MIT](LICENSE). The bundled QR code scanner has its own licenses: zxing-wasm is
MIT, and the zxing-cpp code inside it is Apache 2.0.
