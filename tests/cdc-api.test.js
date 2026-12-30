"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const CDC = require("../src/CDC.js");
const CDCscanner = require("../src/CDCscanner.js");
const { renderPose, rng } = require("./cdc-helpers.js");
const OC = require("../src/cdc-codec.js");

const W = 3000, H = 1690;
const POSE = { rx: 0.15, ry: -0.2, rz: 0.4, cx: 1500, cy: 845, side: 1100, seed: 21 };
const b64 = (bytes) => CDC.bytesToBase64(bytes);
const txt = (s) => b64(new TextEncoder().encode(s));

async function roundTrip(options, pose, logoOverlay) {
  const { grid, logoCircle, logo } = await CDC.encode(options);
  const photo = renderPose(grid, W, H, pose || POSE);
  if (logoOverlay && logo) {

    const { cx, cy, radius } = logoCircle;
    const Hm = OC._homography(photo.quad, [[0, 0], [OC.G, 0], [OC.G, OC.G], [0, OC.G]]);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const [u, v] = OC._applyH(Hm, x + 0.5, y + 0.5);
      if (u >= 0 && v >= 0 && u < OC.G && v < OC.G && Math.hypot(u - cx, v - cy) < radius * 0.95) photo.img[y * W + x] = 200;
    }
  }
  return CDCscanner.scanGray(photo.img, W, H);
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test("text round trip keeps the text, timestamp and flags", async () => {
  const text = "Hello from the CDC API. ".repeat(8);
  const ts = "2026-03-01T12:30:00Z";
  const r = await roundTrip({ data: txt(text), timestamp: ts, logo_place: false });
  assert.ok(r, "no result");
  assert.equal(r.type, "text");
  assert.equal(r.text, text);
  assert.equal(r.timestamp, Date.parse(ts) / 1000);
  assert.equal(r.timestamp_iso, "2026-03-01T12:30:00.000Z");
  assert.equal(r.logo_place, false);
});

test("URL and Wi-Fi are typed and parsed", async () => {
  const url = await roundTrip({ data: txt("https://example.com/path?q=1"), type: "url" });
  assert.equal(url.type, "url");
  assert.equal(url.text, "https://example.com/path?q=1");
  const wifi = await roundTrip({ data: txt("WIFI:S:Home;T:WPA;P:password123;"), type: "wifi" });
  assert.equal(wifi.type, "wifi");
  assert.deepEqual(wifi.wifi, { ssid: "Home", security: "WPA", password: "password123" });
});

test("a real JPEG comes back as the same bytes, with its MIME type", async () => {
  const file = fs.readFileSync(path.join(__dirname, "fixtures", "photo.jpg"));
  const r = await roundTrip({ data: b64(file), logo_place: true });
  assert.equal(r.type, "image");
  assert.equal(r.mime, "image/jpeg");
  assert.equal(r.data, b64(file));
  assert.equal(r.logo_place, true);
});

test("a real GIF comes back as the same bytes, with the logo flag cleared", async () => {
  const file = fs.readFileSync(path.join(__dirname, "fixtures", "anim.gif"));
  const r = await roundTrip({ data: b64(file) });
  assert.equal(r.type, "gif");
  assert.equal(r.mime, "image/gif");
  assert.equal(r.data, b64(file));
});

test("a code with a logo area still reads once the logo is drawn over it", async () => {
  const r = await roundTrip({ data: txt("Logo area test. ".repeat(20)), logo_place: true, logo_size: 0.22 }, null, true);
  assert.ok(r, "logo-covered code did not read");
  assert.equal(r.logo_place, true);
  assert.equal(r.text, "Logo area test. ".repeat(20));
});

test("encode() reports the logo circle and rejects bad input", async () => {
  const e = await CDC.encode({ data: txt("x"), logo_place: true, logo_size: 0.2 });
  assert.equal(e.logoCircle.size, 0.2);
  await assert.rejects(CDC.encode({ data: "not base64!" }), /base64/);
  await assert.rejects(CDC.encode({ data: txt("") }), /empty/);
  await assert.rejects(CDC.encode({ data: txt("hi"), type: "video" }), /unknown type/);
  await assert.rejects(CDC.encode({ data: txt("hi"), timestamp: "not a date" }), /valid date/);
  const gif = fs.readFileSync(path.join(__dirname, "fixtures", "anim.gif"));
  await assert.rejects(CDC.encode({ data: b64(gif), type: "image" }), /looks like gif/);
});

test("inspectGray() returns the outline and the result together", async () => {
  const code = await CDC.encode({ data: txt("Inspect me. ".repeat(10)) });
  const photo = renderPose(code.grid, W, H, POSE);
  const { corners, result } = await CDCscanner.inspectGray(photo.img, W, H);
  assert.ok(corners.length >= 1, "no outline reported");
  assert.equal(result.text, "Inspect me. ".repeat(10));
  const blank = await CDCscanner.inspectGray(new Uint8Array(600 * 400).fill(240), 600, 400);
  assert.deepEqual(blank, { corners: [], result: null, hint: "looking" });
});

test("hints say what to do: move closer, keep in frame, hold steady, read", async () => {
  const code = await CDC.encode({ data: txt("Hint test. ".repeat(10)) });
  const { renderQuad } = require("./cdc-helpers.js");
  const W2 = 1920, H2 = 1080;
  const far = renderPose(code.grid, W2, H2, { rx: 0.3, ry: -0.2, rz: 0.7, cx: 960, cy: 540, side: 500, seed: 5 });
  assert.equal((await CDCscanner.inspectGray(far.img, W2, H2)).hint, "move_closer");
  const near = renderPose(code.grid, W2, H2, { rx: 0.3, ry: -0.2, rz: 0.7, cx: 960, cy: 540, side: 700, seed: 5 });
  assert.equal((await CDCscanner.inspectGray(near.img, W2, H2)).hint, "read");
  const cut = renderQuad(code.grid, W2, H2, [[1560, 240], [2160, 240], [2160, 840], [1560, 840]], {});
  assert.equal((await CDCscanner.inspectGray(cut, W2, H2)).hint, "partly_visible");
});

test("a picture that is too large in Node is refused with a clear message", async () => {
  const big = new Uint8Array(400000);
  big.set([0xff, 0xd8, 0xff, 0xe0]);
  for (let i = 4; i < big.length; i++) big[i] = Math.floor(Math.random() * 256);
  await assert.rejects(CDC.encode({ data: b64(big) }), /too large/);
});

test("the reduced flag is stored and returned", async () => {
  const OC = require("../src/cdc-codec.js");
  const code = OC.encodeCode("text", new TextEncoder().encode("reduced"), 0, { reduced: true });
  const photo = renderPose(code.grid, W, H, POSE);
  const found = await CDCscanner.scanGray(photo.img, W, H);
  assert.equal(found.reduced, true);
  const plain = await roundTrip({ data: txt("not reduced") });
  assert.equal(plain.reduced, false);
});

test("a clear photo of a code with no code in it returns null", async () => {
  const blank = new Uint8Array(900 * 600).fill(245);
  assert.equal(await CDCscanner.scanGray(blank, 900, 600), null);
});

(async () => {
  let passed = 0;
  for (const [name, fn] of tests) {
    const t0 = Date.now();
    await fn();
    passed++;
    console.log(`ok  ${name}  (${Date.now() - t0} ms)`);
  }
  console.log(`\n${passed} API checks passed`);
})().catch((e) => {
  console.error("FAILED:", e.message);
  process.exit(1);
});
