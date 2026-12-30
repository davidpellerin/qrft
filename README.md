# qrft

Sends a file from a screen to a camera, using nothing but two web pages. The
sender turns a file into an animated colour grid. The receiver watches it through
a camera and rebuilds the file. The file never touches a network.

- **Receiver:** https://davidpellerin.github.io/qrft/
- **Sender:** https://davidpellerin.github.io/qrft/send.html

Building needs [Node](https://nodejs.org) and nothing else. With
[just](https://just.systems) installed, `just` lists all the commands:

    just send      # build, then open the sender page
    just serve     # serve both pages on localhost
    just test      # run the tests
    just publish   # update the public site

Without it: `node build.js` and `node test.js`. Each built page is one
self-contained HTML file that also works offline.

Browsers only allow camera access on HTTPS or localhost, so use the public
site on phones.

The site is served from the `gh-pages` branch, which holds only the built pages.

## Getting the most speed

Hold a phone sideways and fill the view with the grid. If the receiver reads few
bands, press `[` in the sender for a coarser grid or `-` to slow down. If it reads
them all, try `]` and `+`. Changing either keeps the progress made so far.

Files can be up to 256 MB. The receiver checks the SHA-256 itself, and both pages
show it.

## Code

- `web/protocol.js`: the file format, packets and repair packets
- `web/grid.js`: drawing and reading the colour grid, and error correction
- `web/send.html`, `web/index.html`: the sender and receiver pages
- `web/vendor/`: the QR code scanner, zxing-wasm

## License

[MIT](LICENSE). The bundled QR code scanner has its own licenses: zxing-wasm is
MIT, and the zxing-cpp code inside it is Apache 2.0.
