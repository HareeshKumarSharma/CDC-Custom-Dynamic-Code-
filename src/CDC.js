(function (root, factory) {
  const core = typeof module === "object" && module.exports ? require("./cdc-codec.js") : root.CDCcodec;
  const api = factory(core);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CDC = api;
})(typeof self !== "undefined" ? self : globalThis, function (core) {
  "use strict";

  const VERSION = "1.0.0";
  const QUIET = 4;
  const KNOWN_TYPES = ["text", "url", "contact", "wifi", "image", "gif"];

  function base64ToBytes(input) {
    if (input instanceof Uint8Array) return input;
    if (typeof input !== "string") throw new TypeError("data must be a base64 string or Uint8Array");
    const clean = input.replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 === 1) throw new Error("data is not valid base64");
    if (typeof atob === "function") {
      const bin = atob(clean);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    return new Uint8Array(Buffer.from(clean, "base64"));
  }
  function bytesToBase64(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return typeof btoa === "function" ? btoa(bin) : Buffer.from(bytes).toString("base64");
  }
  function toUnixSeconds(ts) {
    if (ts === undefined || ts === null) return Math.floor(Date.now() / 1000);
    if (ts instanceof Date) return Math.floor(ts.getTime() / 1000);
    if (typeof ts === "number") return Math.floor(ts > 1e11 ? ts / 1000 : ts);
    if (typeof ts === "string") {
      const ms = Date.parse(ts);
      if (Number.isNaN(ms)) throw new Error("timestamp is not a valid date");
      return Math.floor(ms / 1000);
    }
    throw new TypeError("timestamp must be an ISO string, a Date, or a unix time");
  }

  function detectType(bytes, hint) {
    const ascii = (a, b) => String.fromCharCode(...bytes.subarray(a, b));
    if (bytes.length >= 6 && (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a")) return "gif";
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image";
    if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image";
    if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image";
    return hint || "text";
  }

  const hasStreams = typeof CompressionStream === "function" && typeof DecompressionStream === "function";
  async function streamThrough(bytes, transform, limit) {
    const out = new Blob([bytes]).stream().pipeThrough(transform);
    const reader = out.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (limit && total > limit) {
        await reader.cancel();
        throw new Error("The data expands beyond its size limit.");
      }
      chunks.push(value);
    }
    const result = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) { result.set(c, o); o += c.length; }
    return result;
  }
  function deflate(bytes) {
    return streamThrough(bytes, new CompressionStream("deflate-raw"));
  }
  function inflate(bytes, limit) {
    return streamThrough(bytes, new DecompressionStream("deflate-raw"), limit);
  }

  async function reducePicture(bytes, type, limit) {
    if (typeof document === "undefined" || typeof createImageBitmap !== "function") {
      throw new Error(`this ${type} is too large for one code. Reduce it first, or use a browser`);
    }
    const bitmap = await createImageBitmap(new Blob([bytes]));
    const webp = document.createElement("canvas").toDataURL("image/webp").startsWith("data:image/webp");
    const mime = webp ? "image/webp" : "image/jpeg";
    const sizes = [1024, 800, 640, 512, 400, 320, 256, 200, 160, 128, 96];
    const qualities = [0.92, 0.85, 0.75, 0.65, 0.5, 0.4, 0.3, 0.2];
    const canvas = document.createElement("canvas");
    for (const edge of sizes) {
      const k = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * k));
      canvas.height = Math.max(1, Math.round(bitmap.height * k));
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const q of qualities) {
        const blob = await new Promise((r) => canvas.toBlob(r, mime, q));
        if (blob && blob.size <= limit) {
          if (bitmap.close) bitmap.close();
          return { bytes: new Uint8Array(await blob.arrayBuffer()), type: "image", width: canvas.width, height: canvas.height };
        }
      }
    }
    if (bitmap.close) bitmap.close();
    throw new Error(`this ${type} is too detailed to fit in ${limit.toLocaleString()} bytes, even when reduced`);
  }

  async function encode(options) {
    if (!options || typeof options !== "object") throw new TypeError("options object required");
    const bytes = base64ToBytes(options.data);
    if (!bytes.length) throw new Error("data is empty");
    if (options.type && !KNOWN_TYPES.includes(options.type)) throw new Error(`unknown type "${options.type}"`);

    const sniffed = detectType(bytes, null);
    let type;
    if (sniffed !== "text") {
      if (options.type && options.type !== sniffed) throw new Error(`data looks like ${sniffed}, not ${options.type}`);
      type = sniffed;
    } else {
      type = options.type || "text";
    }
    core.validateContent(type, bytes);

    const pack = async (data) => {
      if (hasStreams) {
        const packed = await deflate(data);
        if (packed.length < data.length) return { stored: packed, coding: 1 };
      }
      return { stored: data, coding: 0 };
    };
    let content = bytes, outType = type, reduced = false;
    let { stored, coding } = await pack(content);
    if (stored.length > core.CAPACITY && (type === "image" || type === "gif")) {

      const out = await reducePicture(content, type, core.CAPACITY);
      content = out.bytes;
      outType = out.type;
      reduced = true;
      ({ stored, coding } = await pack(content));
    }
    const timestamp = toUnixSeconds(options.timestamp);
    const code = core.encodeCode(outType, stored, coding, {
      timestamp,
      logo: !!options.logo_place,
      logoSize: options.logo_size,
      reduced,
    });
    return {
      grid: code.grid,
      type: outType,
      coding,
      size: content.length,
      original_size: bytes.length,
      reduced,
      capacity: code.capacity,
      timestamp,
      logo: code.logo,
      logoCircle: core.logoCircle(options.logo_size),
    };
  }

  function draw(result, width, height) {
    if (typeof document === "undefined") throw new Error("CDC.draw needs a browser document");
    const W = Math.round(width), H = Math.round(height);
    const side = Math.min(W, H);
    const modules = core.G + QUIET * 2;
    const m = Math.floor(side / modules);
    if (m < 2) throw new Error(`canvas is too small: use at least ${modules * 2} pixels`);
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, W, H);
    const ox = Math.round((W - core.G * m) / 2), oy = Math.round((H - core.G * m) / 2);
    ctx.fillStyle = "#000000";
    for (let r = 0; r < core.G; r++) {
      for (let c = 0; c < core.G; c++) {
        if (result.grid[r * core.G + c]) ctx.fillRect(ox + c * m, oy + r * m, m, m);
      }
    }

    const lc = result.logoCircle;
    canvas.cdc = {
      type: result.type,
      coded: result.coding === 1,
      timestamp: result.timestamp,
      logo_place: result.logo,
      logo: result.logo ? { x: ox + lc.cx * m, y: oy + lc.cy * m, radius: lc.radius * m } : null,
      module_px: m,
    };
    return canvas;
  }

  async function generate(options) {
    const width = options.canvas_width || 1000;
    const height = options.canvas_height || 1000;
    const result = await encode(options);
    return draw(result, width, height);
  }

  async function placeLogo(canvas, source, options) {
    if (!canvas || !canvas.cdc || !canvas.cdc.logo) throw new Error("this canvas has no logo area (use logo_place: true)");
    const img = typeof source === "string" ? await loadImage(source) : source;
    const { x, y, radius } = canvas.cdc.logo;
    const ctx = canvas.getContext("2d");
    const inner = radius * ((options && options.inset) || 0.96);
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, inner, 0, Math.PI * 2);
    ctx.clip();
    const sw = img.naturalWidth || img.width, sh = img.naturalHeight || img.height;
    const s = Math.max((inner * 2) / sw, (inner * 2) / sh);
    ctx.drawImage(img, x - (sw * s) / 2, y - (sh * s) / 2, sw * s, sh * s);
    ctx.restore();
    return canvas;
  }
  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("the logo image could not be loaded"));
      img.src = src;
    });
  }
  function toDataURL(canvas, type) {
    return canvas.toDataURL(type || "image/png");
  }

  return { VERSION, encode, generate, draw, placeLogo, toDataURL, base64ToBytes, bytesToBase64, inflate, deflate };
});
