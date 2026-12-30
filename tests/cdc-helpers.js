"use strict";

const OC = require("../src/cdc-codec.js");
const G = OC.G;
const enc = (s) => new TextEncoder().encode(s);

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const DATA_CELLS = OC._tiles.flat();

function damage(grid, region, seed) {
  const rand = rng(seed);
  const out = grid.slice();
  for (let i = 0; i < out.length; i++) if (region[i]) out[i] = rand() < 0.5 ? 1 : 0;
  return out;
}

function regionOf(fraction, shape, seed) {
  const rand = rng(seed);
  const cx = G * (0.2 + 0.6 * rand()), cy = G * (0.2 + 0.6 * rand());
  const cells = DATA_CELLS.map((i) => ({ i, r: Math.floor(i / G), c: i % G }));
  const dist = (p) => shape === "disc"
    ? Math.hypot(p.c - cx, p.r - cy)
    : Math.max(Math.abs(p.c - cx), Math.abs(p.r - cy)) * 1.0;
  const sorted = cells.slice().sort((a, b) => dist(a) - dist(b));
  const take = Math.round(cells.length * fraction);
  const region = new Uint8Array(G * G);
  for (let k = 0; k < take; k++) region[sorted[k].i] = 1;
  return region;
}

function renderPhoto(grid, W, H, o = {}) {
  const { angle = 0, skew = 0, scale = 0.65, noise = 10, light = 0.25, dark = 35, white = 240, seed = 99, glare = null } = o;
  const rand = rng(seed);
  const S = scale * Math.min(W, H);
  const cx = W / 2, cy = H / 2;
  const quad = [[-S / 2, -S / 2], [S / 2, -S / 2], [S / 2, S / 2], [-S / 2, S / 2]].map(([x, y]) => {
    const xr = x * Math.cos(angle) - y * Math.sin(angle);
    const yr = x * Math.sin(angle) + y * Math.cos(angle);
    return [cx + xr * (1 + skew * yr / S), cy + yr];
  });
  for (const [x, y] of quad) {
    if (x < 2 || y < 2 || x > W - 3 || y > H - 3) throw new Error("test setup: code is cropped by the image");
  }
  const Hinv = OC._homography(quad, [[0, 0], [G, 0], [G, G], [0, G]]);
  const img = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const [u, v] = OC._applyH(Hinv, x + 0.5, y + 0.5);
      let val = 250;
      if (u >= 0 && v >= 0 && u < G && v < G) {
        const idx = Math.floor(v) * G + Math.floor(u);
        if (glare && glare[idx]) val = 255;
        else val = grid[idx] ? dark : white;
      }
      img[y * W + x] = val * (1 - light + light * x / W);
    }
  }
  const out = new Float32Array(img);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += img[(y + dy) * W + x + dx];
      out[y * W + x] = s / 9;
    }
  }
  const res = new Uint8Array(W * H);
  for (let i = 0; i < res.length; i++) res[i] = Math.max(0, Math.min(255, out[i] + (rand() * 2 - 1) * noise));
  return res;
}

function renderPose(grid, W, H, pose) {
  const { rx, ry, rz, cx, cy, side, glare = null, noise = 10, light = 0.25, seed = 1 } = pose;
  const cr = Math.cos(rx), sr = Math.sin(rx), cy_ = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz);
  const rot = (x, y, z) => {

    let y1 = y * cr - z * sr, z1 = y * sr + z * cr;
    let x2 = x * cy_ + z1 * sy, z2 = -x * sy + z1 * cy_;
    let x3 = x2 * cz - y1 * sz, y3 = x2 * sz + y1 * cz;
    return [x3, y3, z2];
  };
  const dist = side * 2.2;
  const corners = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([x, y]) => {
    const [X, Y, Z] = rot(x * side, y * side, 0);
    const z = Z + dist;
    return [cx + dist * X / z, cy + dist * Y / z];
  });
  for (const [x, y] of corners) {
    if (x < 3 || y < 3 || x > W - 4 || y > H - 4) throw new Error("test setup: code is cropped");
  }
  return { img: renderQuad(grid, W, H, corners, { glare, noise, light, seed }), quad: corners };
}

function renderQuad(grid, W, H, quad, o = {}) {
  const { noise = 10, light = 0.25, dark = 35, white = 240, seed = 99, glare = null } = o;
  const rand = rng(seed);
  const Hinv = OC._homography(quad, [[0, 0], [G, 0], [G, G], [0, G]]);
  const img = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const [u, v] = OC._applyH(Hinv, x + 0.5, y + 0.5);
      let val = 250;
      if (u >= 0 && v >= 0 && u < G && v < G) {
        const idx = Math.floor(v) * G + Math.floor(u);
        val = glare && glare[idx] ? 255 : (grid[idx] ? dark : white);
      }
      img[y * W + x] = val * (1 - light + light * x / W);
    }
  }
  const out = new Float32Array(img);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += img[(y + dy) * W + x + dx];
      out[y * W + x] = s / 9;
    }
  }
  const res = new Uint8Array(W * H);
  for (let i = 0; i < res.length; i++) res[i] = Math.max(0, Math.min(255, out[i] + (rand() * 2 - 1) * noise));
  return res;
}

const webpBytes = (n, seed) => {
  const r = rng(seed), b = new Uint8Array(n);
  b.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
  for (let i = 12; i < n; i++) b[i] = Math.floor(r() * 256);
  return b;
};
const jpegBytes = (n, seed) => {
  const r = rng(seed), b = new Uint8Array(n);
  b.set([0xff, 0xd8, 0xff, 0xe0]);
  for (let i = 4; i < n; i++) b[i] = Math.floor(r() * 256);
  return b;
};

module.exports = { rng, enc, G, renderPose, renderQuad, renderPhoto, damage, regionOf, DATA_CELLS, jpegBytes, webpBytes };
