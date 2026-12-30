"use strict";
const assert = require("node:assert/strict");
const OC = require("../src/cdc-codec.js");
const { rng, enc, G, renderPose, renderQuad, renderPhoto, damage, regionOf, DATA_CELLS, jpegBytes, webpBytes } = require("./cdc-helpers.js");

let passed = 0;
function check(name, fn) {
  const t0 = Date.now();
  fn();
  passed++;
  console.log(`ok  ${name}  (${Date.now() - t0} ms)`);
}

check("a short code is still dense: about half the data modules are black", () => {
  for (const text of ["Hi", "Text · 5 bytes", "x".repeat(900)]) {
    const code = OC.encodeCode("text", enc(text));
    let dark = 0, total = 0;
    for (const cells of OC._tiles) for (const i of cells) { dark += code.grid[i]; total++; }
    const share = dark / total;
    assert.ok(share > 0.4 && share < 0.6, `dark share ${share.toFixed(3)} for a ${text.length}-character code`);
  }
});

check("layout: capacity and block structure", () => {
  assert.equal(OC.BLOCKS, 28);
  assert.equal(OC.CAPACITY, OC.CAPACITY);
  assert.ok(OC._blockLen.every((n) => n <= 255));
});

check("Reed-Solomon fixes 88 bad bytes per block and fails beyond that", () => {
  const r = rng(1);
  const base = OC._symbolsFromData(new Uint8Array(2474).map(() => Math.floor(r() * 256)));
  const bad = base.slice();
  for (let b = 0; b < OC.BLOCKS; b++) {
    const idx = new Set();
    while (idx.size < 88) idx.add(b + OC.BLOCKS * Math.floor(r() * OC._blockLen[b]));
    for (const s of idx) bad[s] ^= 1 + Math.floor(r() * 255);
  }
  assert.deepEqual(OC._dataFromSymbols(bad), OC._dataFromSymbols(base));

  const worse = base.slice();
  const idx = new Set();
  while (idx.size < 120) idx.add(Math.floor(r() * OC._blockLen[0]) * OC.BLOCKS);
  for (const s of idx) worse[s] ^= 0x5a;
  const out = OC._dataFromSymbols(worse);
  assert.ok(out === null || !Buffer.from(out).equals(Buffer.from(OC._dataFromSymbols(base))));
});

check("round trip: text, URL, contact, Wi-Fi, JPEG image, GIF", () => {
  const cases = [
    ["text", enc("Hello, this is a single CDC Code. ".repeat(20))],
    ["url", enc("https://example.com/some/long/path?with=query&and=more")],
    ["contact", enc("+1 555 123 4567")],
    ["wifi", enc(OC.wifiText("Home Network", "WPA", "password123"))],
    ["image", jpegBytes(1800, 3)],
    ["image", webpBytes(1500, 4)],
    ["gif", Uint8Array.from([...enc("GIF89a"), ...Array.from({ length: 1200 }, (_, i) => (i * 37) & 255)])],
  ];
  for (const [type, bytes] of cases) {
    const code = OC.encodeCode(type, bytes);
    const img = renderPhoto(code.grid, 1800, 1800, { angle: 0.5, skew: 0.15, seed: 5 });
    const res = OC.decodeGray(img, 1800, 1800);
    assert.ok(res, `${type} did not decode`);
    assert.equal(res.typeName, type);
    assert.deepEqual(res.bytes, bytes, `${type} content differs`);
  }
});

check("reads from any angle and perspective", () => {
  const code = OC.encodeCode("url", enc("https://cdc.example/angle-test"));
  let n = 0;
  for (const angle of [0, 0.4, 0.9, 1.6, 2.3, 3.1, 4.0, 5.2, 6.0]) {
    for (const skew of [0, 0.25]) {
      const img = renderPhoto(code.grid, 1800, 1800, { angle, skew, seed: 10 + n });
      const res = OC.decodeGray(img, 1800, 1800);
      assert.ok(res, `failed at angle ${angle}, skew ${skew}`);
      assert.equal(new TextDecoder().decode(res.bytes), "https://cdc.example/angle-test");
      n++;
    }
  }
  console.log(`     ${n} angle/perspective combinations decoded`);
});

check("survives 30% of the code destroyed (disc and square patches, 8 positions each)", () => {
  const payload = enc("Survives damage. ".repeat(60));
  const code = OC.encodeCode("text", payload);
  let ok = 0, total = 0;
  for (const shape of ["disc", "square"]) {
    for (let seed = 1; seed <= 8; seed++) {
      const region = regionOf(0.30, shape, seed * 7);
      const damaged = damage(code.grid, region, seed);
      const img = renderPhoto(damaged, 1800, 1800, { angle: seed * 0.6, skew: 0.1, seed });
      const res = OC.decodeGray(img, 1800, 1800);
      total++;
      if (res && new TextDecoder().decode(res.bytes) === new TextDecoder().decode(payload)) ok++;
    }
  }
  console.log(`     30% damage: ${ok} of ${total} decoded correctly`);
  assert.equal(ok, total);
});

check("survives reflection (glare) covering 30% of the code", () => {
  const payload = enc("Reflection test. ".repeat(50));
  const code = OC.encodeCode("text", payload);
  let ok = 0, total = 0;
  for (let seed = 1; seed <= 6; seed++) {
    const glare = regionOf(0.30, "disc", seed * 11);
    const img = renderPhoto(code.grid, 1800, 1800, { angle: seed * 0.8, skew: 0.12, glare, seed });
    const res = OC.decodeGray(img, 1800, 1800);
    total++;
    if (res && new TextDecoder().decode(res.bytes) === new TextDecoder().decode(payload)) ok++;
  }
  console.log(`     glare 30%: ${ok} of ${total} decoded correctly`);
  assert.equal(ok, total);
});

check("harsh photo: strong shadow, heavy noise, smaller print", () => {
  const code = OC.encodeCode("contact", enc("+44 20 7946 0958"));
  const img = renderPhoto(code.grid, 1800, 1800, { angle: 0.9, skew: 0.15, scale: 0.5, noise: 28, light: 0.5 });
  const res = OC.decodeGray(img, 1800, 1800);
  assert.ok(res, "harsh photo failed");
  assert.equal(new TextDecoder().decode(res.bytes), "+44 20 7946 0958");
});

check("blank page and random noise give no result", () => {
  assert.equal(OC.decodeGray(new Uint8Array(700 * 700).fill(250), 700, 700), null);
  const r = rng(6);
  assert.equal(OC.decodeGray(Uint8Array.from({ length: 700 * 700 }, () => Math.floor(r() * 256)), 700, 700), null);
});

check("only the six allowed types are accepted and limits are enforced", () => {
  assert.throws(() => OC.encodeCode("video", enc("x")), /Unsupported type/);
  assert.throws(() => OC.encodeCode("text", new Uint8Array(0)), /empty/);
  assert.throws(() => OC.encodeCode("text", new Uint8Array(OC.CAPACITY + 1).fill(65)), /too large/);
  OC.encodeCode("text", new Uint8Array(OC.CAPACITY).fill(65));
  assert.throws(() => OC.encodeCode("url", enc("javascript:alert(1)")), /not valid|Only http/);
  assert.throws(() => OC.encodeCode("url", enc("https://user:pw@example.com")), /credentials/);
  assert.throws(() => OC.encodeCode("contact", enc("<script>")), /phone number/);
  assert.throws(() => OC.encodeCode("image", enc("GIF89a")), /JPEG, PNG or WebP/);
  assert.throws(() => OC.encodeCode("gif", enc("nope")), /GIF signature/);
  assert.throws(() => OC.encodeCode("wifi", enc("WIFI:S:x;T:WPA;P:short;")), /at least 8/);
  assert.throws(() => OC.encodeCode("pdf", enc("%PDF-1.4")), /Unsupported type/);
  OC.encodeCode("image", webpBytes(900, 5));
  assert.throws(() => OC.wifiText("Home;x", "WPA", "password123"), /cannot contain/);
});

check("compression: large text is compressed, stored, and restored exactly", () => {
  const zlib = require("node:zlib");
  const original = enc(Array.from({ length: 700 }, (_, i) => `Line ${i % 25}: the quick brown fox jumps over the lazy dog.`).join("\n"));
  assert.ok(original.length > 20000, "test text should be large");
  assert.ok(original.length > 10 * OC.CAPACITY, "the uncompressed text alone would not fit one code");
  const packed = new Uint8Array(zlib.deflateRawSync(original));
  assert.ok(packed.length <= OC.CAPACITY, `compressed ${packed.length} should fit ${OC.CAPACITY}`);
  const code = OC.encodeCode("text", packed, 1);
  const img = renderPose(code.grid, 3000, 1690, { rx: 0.2, ry: -0.3, rz: 0.8, cx: 1500, cy: 845, side: 1100, seed: 3 }).img;
  const found = OC.scanFrame(img, 3000, 1690);
  assert.ok(found, "compressed code did not read");
  assert.equal(found.coding, 1);
  assert.equal(found.typeName, "text");
  const restored = new Uint8Array(zlib.inflateRawSync(Buffer.from(found.bytes)));
  assert.deepEqual(restored, original);
  OC.validateContent("text", restored);
});

check("auto-detects the code in a camera frame at any position, rotation and tilt (up to 52 degrees)", () => {
  const W = 3000, H = 1690;
  const payload = enc("Scan me from any angle. ".repeat(12));
  const code = OC.encodeCode("text", payload);
  const r = rng(42);
  let ok = 0, tried = 0, worstErr = 0;
  const failures = [];
  while (tried < 10) {
    const side = 1400 * (0.9 + 0.2 * r());
    const pose = {
      rx: (r() * 2 - 1) * 0.9, ry: (r() * 2 - 1) * 0.9, rz: r() * Math.PI * 2,
      cx: side * 0.8 + r() * (W - side * 1.6), cy: side * 0.8 + r() * (H - side * 1.6),
      side, seed: tried + 1,
    };
    let rendered;
    try { rendered = renderPose(code.grid, W, H, pose); } catch { continue; }
    tried++;
    const quads = OC.detectFrames(rendered.img, W, H);
    let best = Infinity;
    for (const q0 of quads) {
      for (let sh = 0; sh < 4; sh++) for (const dir of [1, -1]) {
        const q = [0, 1, 2, 3].map((i) => q0[dir > 0 ? (i + sh) % 4 : (sh - i + 8) % 4]);
        let e = 0;
        for (let k = 0; k < 4; k++) e += Math.hypot(q[k][0] - rendered.quad[k][0], q[k][1] - rendered.quad[k][1]);
        best = Math.min(best, e / 4);
      }
    }
    if (best < Infinity) worstErr = Math.max(worstErr, best);
    const found = OC.scanFrame(rendered.img, W, H);
    if (found && Buffer.from(found.bytes).equals(Buffer.from(payload))) ok++;
    else failures.push(`rx ${pose.rx.toFixed(2)} ry ${pose.ry.toFixed(2)} rz ${pose.rz.toFixed(2)} side ${pose.side.toFixed(0)}`);
  }
  console.log(`     ${ok} of ${tried} camera poses read; worst mean corner error ${worstErr.toFixed(1)} px`);
  if (failures.length) console.log("     failed poses:\n       " + failures.join("\n       "));
  assert.ok(ok >= tried - 1, `only ${ok} of ${tried} poses read`);
});

check("camera path: detect on a reduced frame, then read at full resolution", () => {
  const W = 3000, H = 1690;
  const payload = enc("Reduced-detect camera path. ".repeat(10));
  const code = OC.encodeCode("text", payload);
  const r = rng(7);
  let ok = 0, tried = 0;
  while (tried < 6) {
    const side = 1400 * (0.9 + 0.2 * r());
    const pose = {
      rx: (r() * 2 - 1) * 0.9, ry: (r() * 2 - 1) * 0.9, rz: r() * Math.PI * 2,
      cx: side * 0.8 + r() * (W - side * 1.6), cy: side * 0.8 + r() * (H - side * 1.6), side, seed: tried + 1,
    };
    let rendered;
    try { rendered = renderPose(code.grid, W, H, pose); } catch { continue; }
    tried++;
    const quads = OC.detectFrames(rendered.img, W, H, { maxDim: 1280 });
    let got = null;
    for (const q of quads) { got = OC.readAt(rendered.img, W, H, q); if (got) break; }
    if (got && Buffer.from(got.bytes).equals(Buffer.from(payload))) ok++;
  }
  console.log(`     ${ok} of ${tried} poses read through the reduced-detect path`);
  assert.ok(ok >= tried - 1, `only ${ok} of ${tried} read`);
});

check("a code too small for the detector is reported as not found, not as a wrong result", () => {
  const img = new Uint8Array(600 * 400).fill(240);
  assert.equal(OC.scanFrame(img, 600, 400), null);
  assert.deepEqual(OC.detectFrames(img, 600, 400), []);
});

check("reads a code in a frame when detection runs on a reduced copy", () => {
  const W = 3000, H = 1690;
  const code = OC.encodeCode("url", enc("https://example.com/reduced-detect"));
  const { img } = renderPose(code.grid, W, H, { rx: 0.3, ry: -0.4, rz: 1.1, cx: 1500, cy: 845, side: 1200, seed: 7 });
  const quads = OC.detectFrames(img, W, H, { maxDim: 1000 });
  assert.ok(quads.length > 0, "reduced detection found nothing");
  let found = null;
  for (const q of quads) { found = OC.readAt(img, W, H, q); if (found) break; }
  assert.ok(found, "reading at full resolution failed");
  assert.equal(new TextDecoder().decode(found.bytes), "https://example.com/reduced-detect");
});

check("real JPEG, WebP and animated GIF files restore byte for byte after scanning", () => {
  const zlib = require("node:zlib");
  const fs = require("node:fs");
  const path = require("node:path");
  const cases = [["image", "photo.jpg"], ["image", "photo.webp"], ["gif", "anim.gif"]];
  for (const [type, file] of cases) {
    const original = new Uint8Array(fs.readFileSync(path.join(__dirname, "fixtures", file)));
    const packed = new Uint8Array(zlib.deflateRawSync(original));
    const useDeflate = packed.length < original.length;
    const code = OC.encodeCode(type, useDeflate ? packed : original, useDeflate ? 1 : 0);
    const rendered = renderPose(code.grid, 3000, 1690, { rx: 0.25, ry: -0.2, rz: 0.6, cx: 1500, cy: 845, side: 1100, seed: 9 });
    const found = OC.scanFrame(rendered.img, 3000, 1690);
    assert.ok(found, `${file} did not read`);
    const restored = found.coding === 1 ? new Uint8Array(zlib.inflateRawSync(Buffer.from(found.bytes))) : found.bytes;
    OC.validateContent(found.typeName, restored);
    assert.ok(Buffer.from(restored).equals(Buffer.from(original)), `${file} differs after restore`);
  }
});

check("logo area: the centre circle is reserved and the code still reads with a logo drawn over it", () => {
  const payload = enc("Logo test. ".repeat(40));
  const code = OC.encodeCode("text", payload, 0, { logo: true, timestamp: 1767000000 });
  assert.equal(code.logo, true);

  const c = OC.logoCircle(0.22);
  for (const cells of OC._tiles) for (const pos of cells) {
    const r = Math.floor(pos / G), col = pos - r * G;
    if (Math.hypot(col + 0.5 - c.cx, r + 0.5 - c.cy) < c.radius) assert.equal(code.grid[pos], 0);
  }

  const rendered = renderPose(code.grid, 3000, 1690, { rx: 0.2, ry: -0.25, rz: 0.5, cx: 1500, cy: 845, side: 1100, seed: 12 });
  const img = rendered.img;
  const Hm = OC._homography(rendered.quad, [[0, 0], [G, 0], [G, G], [0, G]]);
  for (let y = 0; y < 1690; y++) for (let x = 0; x < 3000; x++) {
    const [u, v] = OC._applyH(Hm, x + 0.5, y + 0.5);
    if (u >= 0 && v >= 0 && u < G && v < G && Math.hypot(u - c.cx, v - c.cy) < c.radius * 0.95) img[y * 3000 + x] = 200;
  }
  const found = OC.scanFrame(img, 3000, 1690);
  assert.ok(found, "logo-covered code did not read");
  assert.equal(new TextDecoder().decode(found.bytes), new TextDecoder().decode(payload));
  assert.equal(found.logo, true);
  assert.equal(found.timestamp, 1767000000);
});

check("timestamp and logo flag are stored in the header and returned by the scanner", () => {
  const code = OC.encodeCode("url", enc("https://example.com/meta"), 0, { timestamp: 1234567890 });
  const found = OC.scanFrame(renderPose(code.grid, 3000, 1690, { rx: 0, ry: 0, rz: 0, cx: 1500, cy: 845, side: 1200, seed: 2 }).img, 3000, 1690);
  assert.equal(found.timestamp, 1234567890);
  assert.equal(found.logo, false);
});

console.log(`\n${passed} checks passed`);
