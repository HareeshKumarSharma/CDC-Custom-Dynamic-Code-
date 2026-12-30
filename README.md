# CDC: Custom Dynamic Code

CDC (Custom Dynamic Code) is a visual code by Hareesh Kumar Sharma.

CDC is a visual code for text, web links, contact numbers, Wi-Fi, images and GIFs.
Like a QR code, you give it data and it gives you a picture. Unlike a QR code:

- **Stores images and GIFs.** A photo is re-encoded to fit; a small GIF is restored byte for byte.
- **Reserves a logo area.** Ask for `logo_place: true`, then place your logo in the centre.
- **Survives damage.** Up to about a third of the code can be covered (glare, a fold, a scratch) and still read.
- **Reads at any angle.** The scanner finds the outline in the frame and corrects perspective.
- **Stores a timestamp** in every code.
- **Compresses images and GIFs** losslessly, and restores them exactly when they fit.

It is a single frame. One code holds 2,014 bytes of stored data; compression makes repetitive text and GIFs fit more.

## Quick start

Browser:

```html
<script src="src/cdc-codec.js"></script>
<script src="src/CDC.js"></script>
<script src="src/CDCscanner.js"></script>
<script>
  // Generate: returns a <canvas>
  const canvas = await CDC.generate({
    data: "SGVsbG8gQ0RY",          // base64 of the content
    type: "text",
    timestamp: "2026-01-01T10:00:00Z",
    logo_place: true,
    canvas_width: 1000,
    canvas_height: 1000
  });
  document.body.append(canvas);

  // Add a logo in the centre
  await CDC.placeLogo(canvas, "logo.png");

  // Scan: returns the decoded data, or null
  const result = await CDCscanner.scan(photoFileOrImageOrCanvas);
  console.log(result.type, result.text, result.timestamp_iso, result.logo_place);
</script>
```

Node (generate the data and check it without a browser):

```js
const CDC = require("./src/CDC.js");
const CDCscanner = require("./src/CDCscanner.js");

(async () => {
  const bytes = new TextEncoder().encode("Hello CDC");
  const { grid, timestamp, logo } = await CDC.encode({ data: CDC.bytesToBase64(bytes), logo_place: true });
  // grid: 240 x 240 array of 0/1 modules, ready for any drawing library
})();
```

Node cannot draw a canvas, so `CDC.generate()` and `CDCscanner.scan()` need a browser. `scanGray()` works in Node.

## Embed the scanner in your page

`CDCscanner.mount()` adds a complete scanner (camera, outline, guidance and file option) to any element. You only need the script tags:

```html
<div id="scanner"></div>

<script src="https://cdn.jsdelivr.net/gh/HareeshKumarSharma/CDC-Custom-Dynamic-Code@main/src/cdc-codec.js"></script>
<script src="https://cdn.jsdelivr.net/gh/HareeshKumarSharma/CDC-Custom-Dynamic-Code@main/src/CDC.js"></script>
<script src="https://cdn.jsdelivr.net/gh/HareeshKumarSharma/CDC-Custom-Dynamic-Codemain/src/CDCscanner.js"></script>
<script>
  const scanner = CDCscanner.mount(document.getElementById("scanner"), {
    autoStart: false,           // browsers need a click before the camera starts
    allowFile: true,            // also lets the user choose a photo
    once: false,                // true: stop after the first code
    messages: {                 // optional: change the wording
      looking: "Point the camera at a code",
      move_closer: "Move closer"
    },
    onResult: (result) => {
      console.log(result.type, result.text ?? result.data, result.timestamp_iso);
    },
    onHint: (hint) => {},       // "looking", "partly_visible", "move_closer", "hold_steady", "read"
    onError: (error) => {}
  });

  // scanner.start(); scanner.stop(); scanner.scanFile(file); scanner.destroy();
</script>
```

The same result is also sent as a `cdc:result` event on the container element. Replace `YOUR-USER` with your GitHub user name, or use the files directly from your site.

The camera works on https pages and on localhost only.

## Generate: `CDC.generate(options)`

Returns `Promise<HTMLCanvasElement>`.

| Field | Type | Default | Meaning |
|---|---|---|---|
| `data` | string | required | base64 of the content. A `data:` URL prefix is accepted |
| `type` | string | detected | `text`, `url`, `contact`, `wifi`, `image` or `gif`. Images and GIFs are detected from their bytes; other types need this field |
| `timestamp` | ISO string, `Date`, or unix seconds/ms | now | Stored in the code and returned by the scanner |
| `logo_place` | boolean | `false` | Leaves an empty circle in the centre for a logo |
| `logo_size` | number | `0.22` | Size of that circle as a fraction of the code width |
| `canvas_width` | number | `1000` | Canvas width in pixels |
| `canvas_height` | number | `1000` | Canvas height in pixels. The code is drawn square at the smaller of the two |

`CDC.placeLogo(canvas, source, options?)` draws an image into the centre circle of a canvas made with `logo_place: true`. `source` is an image element, a canvas, or a URL.

`CDC.toDataURL(canvas)` returns a PNG `data:` URL.

Other helpers: `CDC.encode(options)` (no drawing, returns the module grid), `CDC.draw(result, w, h)`, `CDC.bytesToBase64(bytes)`, `CDC.base64ToBytes(text)`.

## Scan: `CDCscanner.scan(source)`

`source` can be a base64 string (raw or `data:`), a `Blob`/`File`, an `<img>`, a `<canvas>`, a `<video>` frame, an `ImageBitmap`, or `ImageData`.

Returns a result object, or `null` when no code is found:

```json
{
  "type": "text",
  "data": "SGVsbG8gQ0RY",
  "size": 10,
  "coded": true,
  "text": "Hello CDC",
  "logo_place": true,
  "timestamp": 1767261600,
  "timestamp_iso": "2026-01-01T10:00:00.000Z",
  "canvas_width": 1280,
  "canvas_height": 960,
  "corners": [[x, y], [x, y], [x, y], [x, y]]
}
```

- `data`: base64 of the restored content. For images and GIFs, this is the file itself.
- `mime`: set for `image` and `gif` (`image/jpeg`, `image/png`, `image/webp`, `image/gif`).
- `text`: set for `text`, `url`, `contact` and `wifi`.
- `wifi`: `{ ssid, security, password }` for Wi-Fi codes.
- `coded`: `true` when the content was stored compressed and has been restored.

## Format

One code is a 240 × 240 grid of black and white modules:

- a solid black frame, then a white gap
- four corner markers (top-left hollow, bottom-right notched) that give orientation
- 6,954 bytes of data, one per 2×4 tile, scrambled so the code is about half black everywhere
- Reed–Solomon error correction in 28 interleaved blocks. Each block repairs up to 88 bad bytes

Each code also stores a header: a type, a compression flag, a logo flag, the length, a CRC-32 of the content, and a timestamp.

## Limits

- 2,014 bytes of stored data per code. Text and GIFs compress; JPEGs and WebP barely do.
- Images and GIFs are compressed losslessly and restored exactly when they fit.
- A picture too large to fit is reduced (lossy) to a small picture, about 128–256 px. The scan result has `reduced: true`, so you know it is not the original file. A GIF that is too large keeps only its first frame, also reduced.
- Print at 8 cm or larger. Each module must be at least about 0.4 mm to print cleanly.
- Scanning needs each module to be about 4 px wide in the photo: a 12 cm code from a 4K camera at 20–30 cm is about right.

## Examples and tests

- `cdc-generate.html` — a page that makes codes, with a logo and PNG download
- `cdc-scan.html` — a page that scans codes with the camera or a photo: make a code, add a logo, scan a photo or the camera. Open it with `npm start` at `http://127.0.0.1:3000/cdc-generate.html`, or just open the file in a browser (the camera needs https or localhost).
- `npm test` — codec and API tests on synthetic camera photos, plus real JPEG, WebP and GIF fixtures.

## Licence

MIT. See `LICENSE`.
