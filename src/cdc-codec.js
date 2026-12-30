(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CDCcodec = api;
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  const G = 240;
  const PARITY = 176;
  const HEADER_BYTES = 12;
  const LOGO_FLAG = 0x40;
  const REDUCED_FLAG = 0x80;
  const MAGIC = 0x4f;
  const TYPE_ID = { text: 1, url: 2, contact: 3, wifi: 4, image: 5, gif: 6 };

  const CODINGS = [0, 1];
  const TYPE_NAME = ["", "text", "url", "contact", "wifi", "image", "gif"];
  const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const WIFI_RE = /^WIFI:S:([^;"\\\x00-\x1f]{1,32});T:(WPA|WEP|nopass);P:([^;"\\\x00-\x1f]{0,63});$/;

  const CRC_TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    CRC_TABLE[n] = c >>> 0;
  }
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function () {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  })();
  function gfMul(a, b) { return a && b ? GF_EXP[GF_LOG[a] + GF_LOG[b]] : 0; }
  function gfDiv(a, b) { return a ? GF_EXP[(GF_LOG[a] - GF_LOG[b] + 255) % 255] : 0; }
  function gfPolyEval(poly, x) {
    let y = 0;
    for (let i = 0; i < poly.length; i++) y = gfMul(y, x) ^ poly[i];
    return y;
  }
  const RS_GEN = (function () {
    let g = [1];
    for (let i = 0; i < PARITY; i++) {
      const next = new Array(g.length + 1).fill(0);
      for (let j = 0; j < g.length; j++) {
        next[j] ^= g[j];
        next[j + 1] ^= gfMul(g[j], GF_EXP[i]);
      }
      g = next;
    }
    return g;
  })();

  function rsEncode(msg) {
    const n = msg.length + PARITY;
    const out = new Uint8Array(n);
    out.set(msg);
    for (let i = 0; i < msg.length; i++) {
      const coef = out[i];
      if (coef) for (let j = 1; j < RS_GEN.length; j++) out[i + j] ^= gfMul(RS_GEN[j], coef);
    }
    out.set(msg);
    return out;
  }

  function rsDecode(cw) {
    const n = cw.length;
    const synd = new Uint8Array(PARITY);
    let clean = true;
    for (let j = 0; j < PARITY; j++) {
      synd[j] = gfPolyEval(cw, GF_EXP[j]);
      if (synd[j]) clean = false;
    }
    if (clean) return cw.slice();

    let C = [1], B = [1], L = 0, m = 1, b = 1;
    for (let i = 0; i < PARITY; i++) {
      let d = synd[i];
      for (let k = 1; k <= L; k++) d ^= gfMul(C[k] || 0, synd[i - k]);
      if (d === 0) { m++; continue; }
      const coef = gfDiv(d, b);
      const next = new Array(Math.max(C.length, B.length + m)).fill(0);
      for (let k = 0; k < C.length; k++) next[k] = C[k];
      for (let k = 0; k < B.length; k++) next[k + m] ^= gfMul(coef, B[k]);
      if (2 * L <= i) {
        B = C;
        L = i + 1 - L;
        b = d;
        m = 1;
      } else {
        m++;
      }
      C = next;
    }
    if (2 * L > PARITY) return null;
    const locator = C.slice(0, L + 1);

    const pos = [];
    for (let i = 0; i < n; i++) {
      const p = n - 1 - i;
      const xinv = GF_EXP[(255 - p) % 255];
      let val = 0, xp = 1;
      for (let k = 0; k < locator.length; k++) {
        val ^= gfMul(locator[k], xp);
        xp = gfMul(xp, xinv);
      }
      if (val === 0) pos.push(i);
    }
    if (pos.length !== L) return null;

    const omega = new Uint8Array(PARITY);
    for (let i = 0; i < PARITY; i++) {
      for (let k = 0; k < locator.length && i + k < PARITY; k++) omega[i + k] ^= gfMul(synd[i], locator[k]);
    }
    const out = cw.slice();
    for (const i of pos) {
      const p = n - 1 - i;
      const x = GF_EXP[p];
      const xinv = GF_EXP[(255 - p) % 255];
      let om = 0, xp = 1;
      for (let k = 0; k < PARITY; k++) {
        om ^= gfMul(omega[k], xp);
        xp = gfMul(xp, xinv);
      }
      let dl = 0;
      xp = 1;
      const xinv2 = gfMul(xinv, xinv);
      for (let k = 1; k < locator.length; k += 2) {
        dl ^= gfMul(locator[k], xp);
        xp = gfMul(xp, xinv2);
      }
      if (dl === 0) return null;
      out[i] ^= gfDiv(gfMul(x, om), dl);
    }
    for (let j = 0; j < PARITY; j++) if (gfPolyEval(out, GF_EXP[j])) return null;
    return out;
  }

  function inMarkerRegion(r, c) {
    return (r >= 2 && r <= 5 || r >= G - 6 && r <= G - 3) && (c >= 2 && c <= 5 || c >= G - 6 && c <= G - 3);
  }

  const TILES = [];
  for (let r0 = 2; r0 + 3 <= G - 3; r0 += 4) {
    for (let c0 = 2; c0 + 1 <= G - 3; c0 += 2) {
      const cells = [];
      let clear = true;
      for (let dr = 0; dr < 4; dr++) {
        for (let dc = 0; dc < 2; dc++) {
          const r = r0 + dr, c = c0 + dc;
          if (inMarkerRegion(r, c)) clear = false;
          cells.push(r * G + c);
        }
      }
      if (clear) TILES.push(cells);
    }
  }
  const T = TILES.length;
  const BLOCKS = Math.ceil(T / 255);
  const BLOCK_LEN = Array.from({ length: BLOCKS }, (_, b) => Math.ceil((T - b) / BLOCKS));
  const BLOCK_DATA = BLOCK_LEN.map((n) => n - PARITY);
  if (BLOCK_DATA.some((k) => k < 1)) throw new Error("CDC Code layout has too little room for its error correction.");
  const BLOCK_OFFSET = [];
  let acc = 0;
  for (const k of BLOCK_DATA) { BLOCK_OFFSET.push(acc); acc += k; }
  const DATA_BYTES = acc;
  const CAPACITY = DATA_BYTES - HEADER_BYTES;

  const MAX_BYTES = { text: 3000000, url: 2048, contact: 64, wifi: 160, image: 3000000, gif: 3000000 };

  const MASK = (function () {
    const m = new Uint8Array(T);
    let x = 0x2545f491;
    for (let i = 0; i < T; i++) {
      x ^= x << 13; x >>>= 0;
      x ^= x >>> 17;
      x ^= x << 5; x >>>= 0;
      m[i] = x & 0xff;
    }
    return m;
  })();

  const MARKERS = [[2, 2, "hollow"], [2, G - 6, "solid"], [G - 6, G - 6, "notch"], [G - 6, 2, "solid"]];
  function markerExpectDark(kind, r, c) {
    if (kind === "hollow") return !(r >= 1 && r <= 2 && c >= 1 && c <= 2);
    if (kind === "notch") return !(r === 1 && c === 2);
    return true;
  }

  function paintFixed(grid) {
    for (let i = 0; i < G; i++) {
      grid[i] = 1;
      grid[(G - 1) * G + i] = 1;
      grid[i * G] = 1;
      grid[i * G + G - 1] = 1;
    }
    for (const [r0, c0, kind] of MARKERS) {
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 4; c++) grid[(r0 + r) * G + c0 + c] = markerExpectDark(kind, r, c) ? 1 : 0;
      }
    }
  }

  function symbolsFromData(data) {
    const sym = new Uint8Array(T);
    for (let b = 0; b < BLOCKS; b++) {
      const msg = data.subarray(BLOCK_OFFSET[b], BLOCK_OFFSET[b] + BLOCK_DATA[b]);
      const cw = rsEncode(msg);
      for (let pos = 0; pos < cw.length; pos++) sym[b + pos * BLOCKS] = cw[pos];
    }
    for (let s2 = 0; s2 < T; s2++) sym[s2] ^= MASK[s2];
    return sym;
  }
  function dataFromSymbols(maskedSym) {
    const sym = new Uint8Array(T);
    for (let s2 = 0; s2 < T; s2++) sym[s2] = maskedSym[s2] ^ MASK[s2];
    const data = new Uint8Array(DATA_BYTES);
    for (let b = 0; b < BLOCKS; b++) {
      const cw = new Uint8Array(BLOCK_LEN[b]);
      for (let pos = 0; pos < cw.length; pos++) cw[pos] = sym[b + pos * BLOCKS];
      const fixed = rsDecode(cw);
      if (!fixed) return null;
      data.set(fixed.subarray(0, BLOCK_DATA[b]), BLOCK_OFFSET[b]);
    }
    return data;
  }
  function symbolsToGrid(sym) {
    const grid = new Uint8Array(G * G);
    paintFixed(grid);
    for (let s = 0; s < T; s++) {
      const cells = TILES[s];
      for (let i = 0; i < 8; i++) grid[cells[i]] = (sym[s] >> (7 - i)) & 1;
    }
    return grid;
  }

  function strictUtf8(bytes) {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }
  function indexOfAscii(bytes, token) {
    const t = Array.from(token, (ch) => ch.charCodeAt(0));
    outer: for (let i = 0; i + t.length <= bytes.length; i++) {
      for (let j = 0; j < t.length; j++) if (bytes[i + j] !== t[j]) continue outer;
      return i;
    }
    return -1;
  }
  function validateContent(typeName, bytes) {
    const max = MAX_BYTES[typeName];
    if (max === undefined) throw new Error("Unsupported type. Allowed: text, url, contact, wifi, image, gif.");
    if (!bytes || bytes.length === 0) throw new Error("The content is empty.");
    if (bytes.length > max) throw new Error(`${typeName} is too large: ${bytes.length.toLocaleString()} bytes, limit ${max.toLocaleString()}.`);
    switch (typeName) {
      case "text":
        strictUtf8(bytes);
        return;
      case "image": {
        const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
        const png = PNG_SIG.every((v, i) => bytes[i] === v);
        const webp = bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
          String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP";
        if (!jpeg && !png && !webp) throw new Error("Image must be JPEG, PNG or WebP.");
        return;
      }
      case "gif": {
        const sig = String.fromCharCode(...bytes.subarray(0, 6));
        if (sig !== "GIF87a" && sig !== "GIF89a") throw new Error("GIF signature missing.");
        return;
      }
      case "url": {
        const text = strictUtf8(bytes);
        if (/\s/.test(text)) throw new Error("URL must not contain spaces.");
        let u;
        try { u = new URL(text); } catch { throw new Error("URL is not valid."); }
        if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password) {
          throw new Error("Only http and https addresses without credentials are allowed.");
        }
        return;
      }
      case "contact": {
        const phone = strictUtf8(bytes);
        const digits = (phone.match(/[0-9]/g) || []).length;
        if (!/^\+?[0-9 ()\-.]{5,24}$/.test(phone) || digits < 5 || digits > 15) {
          throw new Error("Contact must be a phone number.");
        }
        return;
      }
      case "wifi": {
        const m = WIFI_RE.exec(strictUtf8(bytes));
        if (!m) throw new Error("Wi-Fi data is not in the expected format.");
        const security = m[2], password = m[3];
        if (security === "WPA" && password.length < 8) throw new Error("A WPA password must be at least 8 characters.");
        if (security === "WEP" && ![5, 10, 13, 26].includes(password.length)) throw new Error("A WEP password must be 5, 10, 13 or 26 characters.");
        if (security === "nopass" && password.length) throw new Error("An open network cannot have a password.");
        return;
      }
    }
  }
  function wifiText(ssid, security, password) {
    if (!ssid || ssid.length > 32 || /[;"\\\x00-\x1f]/.test(ssid)) {
      throw new Error("Network name must be 1 to 32 characters and cannot contain ; \" or \\.");
    }
    if (!["WPA", "WEP", "nopass"].includes(security)) throw new Error("Unsupported Wi-Fi security type.");
    const pw = security === "nopass" ? "" : password;
    if (pw.length > 63 || /[;"\\\x00-\x1f]/.test(pw)) {
      throw new Error("The password must be at most 63 characters and cannot contain ; \" or \\.");
    }
    return `WIFI:S:${ssid};T:${security};P:${pw};`;
  }
  function parseWifi(text) {
    const m = WIFI_RE.exec(text);
    return m ? { ssid: m[1], security: m[2], password: m[3] } : null;
  }

  function frameData(typeName, bytes, coding, opts) {
    const data = new Uint8Array(DATA_BYTES);
    const view = new DataView(data.buffer);
    data[0] = MAGIC;
    data[1] = TYPE_ID[typeName] | (coding << 4) | (opts.logo ? LOGO_FLAG : 0) | (opts.reduced ? REDUCED_FLAG : 0);
    view.setUint16(2, bytes.length);
    view.setUint32(4, crc32(bytes));
    view.setUint32(8, opts.timestamp >>> 0);
    data.set(bytes, HEADER_BYTES);
    return data;
  }
  function parseData(data) {
    if (!data || data[0] !== MAGIC) return null;
    const typeName = TYPE_NAME[data[1] & 0x0f];
    const coding = (data[1] >> 4) & 0x03;
    const logo = (data[1] & LOGO_FLAG) !== 0;
    const reduced = (data[1] & REDUCED_FLAG) !== 0;
    if (!typeName || !CODINGS.includes(coding)) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const len = view.getUint16(2);
    if (len < 1 || len > CAPACITY) return null;
    const bytes = data.slice(HEADER_BYTES, HEADER_BYTES + len);
    if (crc32(bytes) !== view.getUint32(4)) return null;
    const timestamp = view.getUint32(8);

    if (coding === 0) {
      try {
        validateContent(typeName, bytes);
      } catch {
        return null;
      }
    }
    return { typeName, bytes, coding, logo, reduced, timestamp };
  }

  function logoCircle(logoSize) {
    const size = logoSize || 0.22;
    return { cx: G / 2, cy: G / 2, radius: size * G / 2, size };
  }

  function encodeCode(typeName, bytes, coding, opts) {
    const c = coding || 0;
    const o = opts || {};
    if (!CODINGS.includes(c)) throw new Error("Unsupported data coding.");
    if (c === 0) validateContent(typeName, bytes);
    if (!bytes || bytes.length === 0) throw new Error("The content is empty.");
    if (bytes.length > CAPACITY) {
      throw new Error(`The data is too large for one code: ${bytes.length.toLocaleString()} bytes, and one code holds ${CAPACITY.toLocaleString()}.`);
    }
    const timestamp = o.timestamp === undefined ? Math.floor(Date.now() / 1000) : o.timestamp;
    const frame = { logo: !!o.logo, timestamp, reduced: !!o.reduced };
    const grid = symbolsToGrid(symbolsFromData(frameData(typeName, bytes, c, frame)));
    if (frame.logo) {

      const { cx, cy, radius } = logoCircle(o.logoSize);
      for (const cells of TILES) {
        for (const pos of cells) {
          const r = Math.floor(pos / G), col = pos - r * G;
          if (Math.hypot(col + 0.5 - cx, r + 0.5 - cy) < radius) grid[pos] = 0;
        }
      }
    }
    return { typeName, grid, size: bytes.length, capacity: CAPACITY, coding: c, logo: frame.logo, reduced: frame.reduced, timestamp };
  }

  function validatePayload(typeName, bytes) {
    return validateContent(typeName, bytes);
  }

  function downscale(src, w, h, maxDim) {
    const s = Math.min(1, maxDim / Math.max(w, h));
    if (s === 1) return { data: src, w, h };
    const dw = Math.max(1, Math.round(w * s)), dh = Math.max(1, Math.round(h * s));
    const out = new Uint8Array(dw * dh);
    const fx = w / dw, fy = h / dh;
    for (let y = 0; y < dh; y++) {
      const y0 = Math.floor(y * fy), y1 = Math.min(h, Math.max(y0 + 1, Math.floor((y + 1) * fy)));
      for (let x = 0; x < dw; x++) {
        const x0 = Math.floor(x * fx), x1 = Math.min(w, Math.max(x0 + 1, Math.floor((x + 1) * fx)));
        let sum = 0, n = 0;
        for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { sum += src[yy * w + xx]; n++; }
        out[y * dw + x] = sum / n;
      }
    }
    return { data: out, w: dw, h: dh };
  }

  function binarize(g, w, h) {
    const win = Math.max(6, Math.round(Math.min(w, h) / 14));
    const integ = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 0; x < w; x++) {
        row += g[y * w + x];
        integ[(y + 1) * (w + 1) + x + 1] = integ[y * (w + 1) + x + 1] + row;
      }
    }
    const bin = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - win), y1 = Math.min(h, y + win + 1);
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - win), x1 = Math.min(w, x + win + 1);
        const sum = integ[y1 * (w + 1) + x1] - integ[y0 * (w + 1) + x1] - integ[y1 * (w + 1) + x0] + integ[y0 * (w + 1) + x0];
        const mean = sum / ((x1 - x0) * (y1 - y0));
        const t = Math.min(mean * 0.85, 150);
        bin[y * w + x] = g[y * w + x] < t ? 1 : 0;
      }
    }
    return bin;
  }
  function labelComponents(bin, w, h) {
    const lab = new Uint8Array(w * h);
    const queue = new Int32Array(w * h);
    const comps = [];
    let qEnd = 0;
    for (let i = 0; i < w * h; i++) {
      if (!bin[i] || lab[i]) continue;
      const start = qEnd;
      queue[qEnd++] = i;
      lab[i] = 1;
      let minX = w, maxX = -1, minY = h, maxY = -1;
      for (let qi = start; qi < qEnd; qi++) {
        const p = queue[qi];
        const y = Math.floor(p / w), x = p - y * w;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (x > 0 && bin[p - 1] && !lab[p - 1]) { lab[p - 1] = 1; queue[qEnd++] = p - 1; }
        if (x < w - 1 && bin[p + 1] && !lab[p + 1]) { lab[p + 1] = 1; queue[qEnd++] = p + 1; }
        if (y > 0 && bin[p - w] && !lab[p - w]) { lab[p - w] = 1; queue[qEnd++] = p - w; }
        if (y < h - 1 && bin[p + w] && !lab[p + w]) { lab[p + w] = 1; queue[qEnd++] = p + w; }
      }
      comps.push({ start, end: qEnd, minX, maxX, minY, maxY });
    }
    return { queue, comps };
  }

  function frameCandidates(comps) {
    const out = [];
    for (const c of comps) {
      const bw = c.maxX - c.minX + 1, bh = c.maxY - c.minY + 1, count = c.end - c.start;
      if (bw < 30 || bh < 30) continue;
      const ratio = bw / bh;
      if (ratio < 0.4 || ratio > 2.5) continue;
      if (count < bw + bh || count > 0.35 * bw * bh) continue;
      out.push({ ...c, area: bw * bh });
    }
    return out.sort((a, b) => b.area - a.area).slice(0, 6);
  }

  function ringCorners(queue, start, end, w, bias) {
    const pts = [];
    for (let i = start; i < end; i++) {
      const p = queue[i], y = Math.floor(p / w);
      pts.push([p - y * w, y]);
    }
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [], upper = [];
    for (const p of pts) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
      lower.push(p);
    }
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
      upper.push(p);
    }
    let hull = lower.slice(0, -1).concat(upper.slice(0, -1));
    if (hull.length < 4) return null;
    const area = (a, b, c) => Math.abs(cross(a, b, c)) / 2;

    while (hull.length > 40) {
      let worst = Infinity, at = 0;
      for (let i = 0; i < hull.length; i++) {
        const a = hull[(i - 1 + hull.length) % hull.length], b = hull[i], c = hull[(i + 1) % hull.length];
        const t = area(a, b, c);
        if (t < worst) { worst = t; at = i; }
      }
      hull.splice(at, 1);
    }
    const m = hull.length;
    const quadArea = (i, j, k, l) => {
      const q = [hull[i], hull[j], hull[k], hull[l]];
      let sum = 0;
      for (let t = 0; t < 4; t++) {
        const a = q[t], b = q[(t + 1) % 4];
        sum += a[0] * b[1] - b[0] * a[1];
      }
      return Math.abs(sum) / 2;
    };
    let bestA = -1, best4 = null;
    for (let i = 0; i < m; i++) for (let j = i + 1; j < m; j++) for (let k = j + 1; k < m; k++) for (let l = k + 1; l < m; l++) {
      const A = quadArea(i, j, k, l);
      if (A > bestA) { bestA = A; best4 = [hull[i], hull[j], hull[k], hull[l]]; }
    }
    if (!best4) return null;
    return refineQuad(pts, best4, bias || 0);
  }

  function refineQuad(pts, quad, bias) {
    const lines = [];
    for (let i = 0; i < 4; i++) {
      const A = quad[i], B = quad[(i + 1) % 4];
      const len = Math.hypot(B[0] - A[0], B[1] - A[1]);
      if (len < 8) return quad;

      let line = { px: (A[0] + B[0]) / 2, py: (A[1] + B[1]) / 2, dx: (B[0] - A[0]) / len, dy: (B[1] - A[1]) / len };
      for (let iter = 0; iter < 4; iter++) {
        const near = [];
        for (const p of pts) {
          const qx = p[0] - line.px, qy = p[1] - line.py;
          const t = qx * line.dx + qy * line.dy;
          const dist = Math.abs(-qx * line.dy + qy * line.dx);
          if (dist < 1.2 && t > -0.5 * len && t < 1.5 * len) near.push(p);
        }
        if (near.length < 6) return quad;
        let mx = 0, my = 0;
        for (const p of near) { mx += p[0]; my += p[1]; }
        mx /= near.length; my /= near.length;
        let sxx = 0, sxy = 0, syy = 0;
        for (const p of near) {
          const x = p[0] - mx, y = p[1] - my;
          sxx += x * x; sxy += x * y; syy += y * y;
        }
        const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
        line = { px: mx, py: my, dx: Math.cos(angle), dy: Math.sin(angle) };
      }

      const cxq = (quad[0][0] + quad[1][0] + quad[2][0] + quad[3][0]) / 4;
      const cyq = (quad[0][1] + quad[1][1] + quad[2][1] + quad[3][1]) / 4;
      let nx = -line.dy, ny = line.dx;
      if (nx * (cxq - line.px) + ny * (cyq - line.py) > 0) { nx = -nx; ny = -ny; }
      line = { ...line, px: line.px + nx * bias, py: line.py + ny * bias };
      lines.push(line);
    }
    const out = [];
    for (let i = 0; i < 4; i++) {
      const L1 = lines[(i + 3) % 4], L2 = lines[i];
      const den = L1.dx * L2.dy - L1.dy * L2.dx;
      if (Math.abs(den) < 1e-6) return quad;
      const t = ((L2.px - L1.px) * L2.dy - (L2.py - L1.py) * L2.dx) / den;
      out.push([L1.px + t * L1.dx, L1.py + t * L1.dy]);
    }

    const diag = Math.hypot(quad[0][0] - quad[2][0], quad[0][1] - quad[2][1]);
    for (let i = 0; i < 4; i++) {
      if (Math.hypot(out[i][0] - quad[i][0], out[i][1] - quad[i][1]) > 0.05 * diag + 6) return quad;
    }
    return out;
  }
  const MODULE_CORNERS = [[0, 0], [G, 0], [G, G], [0, G]];
  const SUB = [-0.15, 0, 0.15];

  function sampleCentre(g, w, h, H, r, c) {
    const [x, y] = applyH(H, c + 0.5, r + 0.5);
    return bilinear(g, w, h, x, y);
  }

  function bilinear(g, w, h, x, y) {
    if (x < 0 || y < 0 || x > w - 1 || y > h - 1) return 255;
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const x1 = Math.min(x0 + 1, w - 1), y1 = Math.min(y0 + 1, h - 1);
    const fx = x - x0, fy = y - y0;
    const top = g[y0 * w + x0] * (1 - fx) + g[y0 * w + x1] * fx;
    const bot = g[y1 * w + x0] * (1 - fx) + g[y1 * w + x1] * fx;
    return top * (1 - fy) + bot * fy;
  }
  function sampleModule(g, w, h, H, r, c) {
    let sum = 0;
    for (const dy of SUB) {
      for (const dx of SUB) {
        const [x, y] = applyH(H, c + 0.5 + dx, r + 0.5 + dy);
        sum += bilinear(g, w, h, x, y);
      }
    }
    return sum / 9;
  }
  function solveLinear(A, b) {
    const n = b.length;
    const M = A.map((row, i) => [...row, b[i]]);
    for (let col = 0; col < n; col++) {
      let piv = col;
      for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
      if (Math.abs(M[piv][col]) < 1e-12) return null;
      [M[col], M[piv]] = [M[piv], M[col]];
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const f = M[r][col] / M[col][col];
        if (f === 0) continue;
        for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
      }
    }
    return M.map((row, i) => row[n] / row[i]);
  }

  function homography(src, dst) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = src[i], [u, v] = dst[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    const h = solveLinear(A, b);
    return h ? [...h, 1] : null;
  }
  function applyH(H, x, y) {
    const d = H[6] * x + H[7] * y + 1;
    return [(H[0] * x + H[1] * y + H[2]) / d, (H[3] * x + H[4] * y + H[5]) / d];
  }

  function cornerLevels(g, w, h, H) {
    const v = (r, c) => sampleCentre(g, w, h, H, r, c);
    const avg = (cells) => cells.reduce((sum, [r, c]) => sum + v(r, c), 0) / cells.length;
    const block = (r0, c0) => {
      const cells = [];
      for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) cells.push([r0 + r, c0 + c]);
      return cells;
    };
    const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
    const tl = {
      black: avg(block(2, 2).filter(([r, c]) => !(r >= 3 && r <= 4 && c >= 3 && c <= 4))),
      white: avg([[3, 3], [3, 4], [4, 3], [4, 4]]),
    };
    const solid = (r0, c0, gapCells) => ({ black: avg(block(r0, c0)), white: avg(gapCells) });
    const tr = solid(2, G - 6, range(G - 6, G - 3).map((c) => [1, c]));
    const br = {
      black: avg(block(G - 6, G - 6).filter(([r, c]) => !(r === G - 5 && c === G - 4))),
      white: avg(range(G - 6, G - 3).map((r) => [r, G - 2])),
    };
    const bl = solid(G - 6, 2, range(2, 5).map((c) => [G - 2, c]));

    return [
      { r: 4, c: 4, ...tl },
      { r: 4, c: G - 4, ...tr },
      { r: G - 4, c: G - 4, ...br },
      { r: G - 4, c: 4, ...bl },
    ];
  }

  function levelAt(levels, r, c) {
    const tr = Math.min(1, Math.max(0, (r - 4) / (G - 8)));
    const tc = Math.min(1, Math.max(0, (c - 4) / (G - 8)));
    const [a, b, d, e] = levels;
    const mix = (k) =>
      (1 - tr) * (1 - tc) * a[k] + (1 - tr) * tc * b[k] + tr * tc * d[k] + tr * (1 - tc) * e[k];
    const black = mix("black"), white = mix("white");
    return { black, white, cut: black + 0.6 * (white - black) };
  }

  function markerScore(g, w, h, H) {
    const levels = cornerLevels(g, w, h, H);
    if (levels.some((L) => L.white - L.black < 40)) return null;
    let mismatches = 0;
    for (const [r0, c0, kind] of MARKERS) {
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 4; c++) {
          const L = levelAt(levels, r0 + r, c0 + c);
          const dark = sampleCentre(g, w, h, H, r0 + r, c0 + c) < L.cut;
          if (dark !== markerExpectDark(kind, r, c)) mismatches++;
        }
      }
    }
    return { mismatches, levels };
  }
  function readSymbols(g, w, h, H, levels) {
    const sym = new Uint8Array(T);
    for (let s = 0; s < T; s++) {
      let byte = 0;
      const cells = TILES[s];
      for (let i = 0; i < 8; i++) {
        const pos = cells[i];
        const r = Math.floor(pos / G), c = pos - r * G;
        const L = levelAt(levels, r, c);
        if (sampleModule(g, w, h, H, r, c) < L.cut) byte |= 0x80 >> i;
      }
      sym[s] = byte;
    }
    return sym;
  }

  function invertH(H) {
    const [a, b, c, d, e, f, g, h] = H;
    const A = e - f * h, B = -(d - f * g), C = d * h - e * g;
    const D = -(b - c * h), E = a - c * g, F = -(a * h - b * g);
    const det = a * A + b * B + c * C;
    if (Math.abs(det) < 1e-12) return null;
    const inv = [A, D, (b * f - c * e), B, E, -(a * f - c * d), C, F, (a * e - b * d)].map((v) => v / det);
    return inv.map((v) => v / inv[8]);
  }

  function refineOnce(H, g, w, h, levels) {
    const Hinv = invertH(H);
    if (!Hinv) return null;
    const a = applyH(H, 4, 4), b = applyH(H, 5, 4);
    const px = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const anchors = [], found = [];
    const isDark = (x, y) => {
      const [u, v] = applyH(Hinv, x + 0.5, y + 0.5);
      const L = levelAt(levels, Math.floor(v), Math.floor(u));
      return g[y * w + x] < L.cut;
    };
    for (const [r0, c0] of [[2, 2], [2, G - 6], [G - 6, G - 6], [G - 6, 2]]) {
      const [cx, cy] = applyH(H, c0 + 2, r0 + 2);

      let seedX = -1, seedY = -1, seedVal = Infinity;
      for (const du of [-1.5, -1, -0.5, 0, 0.5, 1, 1.5]) {
        for (const dv of [-1.5, -1, -0.5, 0, 0.5, 1, 1.5]) {
          const [x, y] = applyH(H, c0 + 2 + du, r0 + 2 + dv);
          const X = Math.round(x), Y = Math.round(y);
          if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
          const val = g[Y * w + X];
          if (val < seedVal) { seedVal = val; seedX = X; seedY = Y; }
        }
      }
      if (seedX < 0 || !isDark(seedX, seedY)) return null;

      const inside = (x, y) => {
        const [u, v] = applyH(Hinv, x + 0.5, y + 0.5);
        return u >= c0 + 0.1 && u <= c0 + 3.9 && v >= r0 + 0.1 && v <= r0 + 3.9;
      };
      const corners4 = [[c0, r0], [c0 + 4, r0], [c0 + 4, r0 + 4], [c0, r0 + 4]].map(([u, v]) => applyH(H, u, v));
      const x0 = Math.max(0, Math.floor(Math.min(...corners4.map((p) => p[0])))), x1 = Math.min(w - 1, Math.ceil(Math.max(...corners4.map((p) => p[0]))));
      const y0 = Math.max(0, Math.floor(Math.min(...corners4.map((p) => p[1])))), y1 = Math.min(h - 1, Math.ceil(Math.max(...corners4.map((p) => p[1]))));
      const seen = new Set([seedY * w + seedX]);
      const stack = [[seedX, seedY]];
      let sx = 0, sy = 0, n = 0;
      while (stack.length) {
        const [x, y] = stack.pop();
        sx += x + 0.5;
        sy += y + 0.5;
        n++;
        for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
          if (nx < x0 || nx > x1 || ny < y0 || ny > y1) continue;
          const key = ny * w + nx;
          if (seen.has(key) || !inside(nx, ny) || !isDark(nx, ny)) continue;
          seen.add(key);
          stack.push([nx, ny]);
        }
      }

      if (n < 8 * px * px || n > 20 * px * px) return null;
      anchors.push([c0 + 2, r0 + 2]);
      found.push([sx / n, sy / n]);
    }
    return homography(anchors, found);
  }
  function refineWithMarkers(H, g, w, h) {
    let cur = H;
    for (let iter = 0; iter < 3; iter++) {
      const levels = cornerLevels(g, w, h, cur);
      const next = refineOnce(cur, g, w, h, levels);
      if (!next) return iter === 0 ? null : cur;
      cur = next;
    }
    return cur;
  }
  function readWithCorners(g, w, h, corners) {

    const orders = [];
    for (let s = 0; s < 4; s++) {
      orders.push([0, 1, 2, 3].map((i) => corners[(i + s) % 4]));
      orders.push([0, 1, 2, 3].map((i) => corners[(s - i + 8) % 4]));
    }
    const scored = [];
    for (const order of orders) {
      const H = homography(MODULE_CORNERS, order);
      if (!H) continue;
      const score = markerScore(g, w, h, H);
      if (score && score.mismatches <= 16) scored.push({ H, score });
    }
    scored.sort((a, b) => a.score.mismatches - b.score.mismatches);
    for (const cand of scored.slice(0, 6)) {

      const refined = refineWithMarkers(cand.H, g, w, h);
      const mappings = refined ? [refined, cand.H] : [cand.H];
      for (const H of mappings) {
        const levels = cornerLevels(g, w, h, H);
        const data = dataFromSymbols(readSymbols(g, w, h, H, levels));
        const found = data ? parseData(data) : null;
        if (found) return found;
      }
    }
    return null;
  }

  function detectFrames(source, width, height, opts) {
    const maxDim = (opts && opts.maxDim) || Infinity;
    const img = downscale(source, width, height, maxDim);
    const bin = binarize(img.data, img.w, img.h);
    const { queue, comps } = labelComponents(bin, img.w, img.h);
    const sx = width / img.w, sy = height / img.h;
    const quads = [];
    for (const c of frameCandidates(comps)) {
      const corners = ringCorners(queue, c.start, c.end, img.w, 1.5 * img.w / width);
      if (!corners) continue;
      const quad = corners.map(([x, y]) => [x * sx, y * sy]);

      const area = Math.abs(quad.reduce((a, p, i) => { const q = quad[(i + 1) % 4]; return a + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
      if (area > 0.9 * width * height) continue;
      quads.push(quad);
    }
    return quads;
  }

  function readAt(source, width, height, quad) {
    const found = readWithCorners(source, width, height, quad);
    return found ? { ...found, quad } : null;
  }

  function scanFrame(source, width, height, opts) {
    for (const quad of detectFrames(source, width, height, opts)) {
      const found = readAt(source, width, height, quad);
      if (found) return found;
    }
    return null;
  }
  function decodeGray(source, width, height, opts) {
    return scanFrame(source, width, height, opts);
  }

  return {
    G, PARITY, BLOCKS, T, CAPACITY, MAX_BYTES, TYPE_ID, TYPE_NAME, CODINGS, validateContent, logoCircle,
    encodeCode, decodeGray, detectFrames, readAt, scanFrame, validatePayload, wifiText, parseWifi, crc32,

    _symbolsFromData: symbolsFromData, _dataFromSymbols: dataFromSymbols,
    _symbolsToGrid: symbolsToGrid, _homography: homography, _applyH: applyH, _invertH: invertH,
    _tiles: TILES, _blockLen: BLOCK_LEN, _mask: MASK,
  };
});
