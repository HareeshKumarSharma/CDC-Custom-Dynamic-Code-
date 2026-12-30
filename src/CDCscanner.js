(function (root, factory) {
  const core = typeof module === "object" && module.exports ? require("./cdc-codec.js") : root.CDCcodec;
  const cdc = typeof module === "object" && module.exports ? require("./CDC.js") : root.CDC;
  const api = factory(core, cdc);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CDCscanner = api;
})(typeof self !== "undefined" ? self : globalThis, function (core, cdc) {
  "use strict";

  const VERSION = "1.0.0";
  const DETECT_MAX = 1280;
  const SCAN_MAX = 3000;

  const MIME = { gif: "image/gif" };
  function imageMime(bytes) {
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
    if (bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
    return "image/webp";
  }

  async function format(found, width, height) {
    let bytes = found.bytes;
    if (found.coding === 1) {
      bytes = await cdc.inflate(bytes, core.MAX_BYTES[found.typeName]);
    }
    core.validateContent(found.typeName, bytes);
    const type = found.typeName;
    const result = {
      type,
      data: cdc.bytesToBase64(bytes),
      size: bytes.length,
      coded: found.coding === 1,
      logo_place: !!found.logo,
      reduced: !!found.reduced,
      timestamp: found.timestamp,
      timestamp_iso: new Date(found.timestamp * 1000).toISOString(),
      canvas_width: width,
      canvas_height: height,
      corners: found.quad || null,
    };
    if (type === "image") result.mime = imageMime(bytes);
    else if (type === "gif") result.mime = MIME.gif;
    else {
      result.text = new TextDecoder().decode(bytes);
      if (type === "wifi") result.wifi = core.parseWifi(result.text);
    }
    return result;
  }

  const MIN_MODULE_PX = 4;
  const area = (q) => Math.abs(q.reduce((a, p, i) => { const r = q[(i + 1) % 4]; return a + p[0] * r[1] - r[0] * p[1]; }, 0)) / 2;
  function assess(quads, width, height, result) {
    if (result) return "read";
    if (!quads.length) return "looking";

    const q = quads.slice().sort((a, b) => area(b) - area(a))[0];
    let edge = Infinity, side = 0;
    for (let i = 0; i < 4; i++) {
      const [x, y] = q[i], [nx, ny] = q[(i + 1) % 4];
      side += Math.hypot(nx - x, ny - y) / 4;
      edge = Math.min(edge, x, y, width - x, height - y);
    }
    if (edge < 2) return "partly_visible";
    if (side / core.G < MIN_MODULE_PX) return "move_closer";
    return "hold_steady";
  }

  async function inspectGray(gray, width, height, options) {
    const opts = options || {};

    const passes = opts.detectMax ? [opts.detectMax] : [DETECT_MAX, Infinity];
    let quads = [];
    let result = null;
    for (const maxDim of passes) {
      quads = core.detectFrames(gray, width, height, { maxDim });
      for (const quad of quads) {
        const found = core.readAt(gray, width, height, quad);
        if (found) { result = await format(found, width, height); break; }
      }
      if (result || !quads.length) break;
    }
    return { corners: quads, result, hint: assess(quads, width, height, result) };
  }

  async function scanGray(gray, width, height, options) {
    return (await inspectGray(gray, width, height, options)).result;
  }

  async function toGray(source) {
    if (typeof document === "undefined") throw new Error("CDCscanner.scan needs a browser; use scanGray() in Node");
    let drawable, sw, sh, close = null;
    if (typeof source === "string") {
      drawable = await loadImage(source.startsWith("data:") ? source : "data:image/png;base64," + source);
      sw = drawable.naturalWidth; sh = drawable.naturalHeight;
    } else if (typeof Blob !== "undefined" && source instanceof Blob) {
      drawable = await createImageBitmap(source);
      sw = drawable.width; sh = drawable.height; close = () => drawable.close && drawable.close();
    } else if (source && source.data && source.width && source.height && !source.getContext) {

      const canvas = document.createElement("canvas");
      canvas.width = source.width; canvas.height = source.height;
      canvas.getContext("2d").putImageData(source, 0, 0);
      drawable = canvas; sw = source.width; sh = source.height;
    } else if (source && (source.naturalWidth || source.videoWidth || source.width)) {
      drawable = source;
      sw = source.naturalWidth || source.videoWidth || source.width;
      sh = source.naturalHeight || source.videoHeight || source.height;
    } else {
      throw new TypeError("unsupported source: use a base64 string, Blob, img, canvas, ImageBitmap or ImageData");
    }
    const k = Math.min(1, SCAN_MAX / Math.max(sw, sh));
    const w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
    const canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(drawable, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    const gray = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < gray.length; i++, j += 4) gray[i] = (data[j] * 299 + data[j + 1] * 587 + data[j + 2] * 114) / 1000;
    if (close) close();
    return { gray, w, h, sw, sh };
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("the image could not be loaded"));
      img.src = src;
    });
  }

  async function inspect(source, options) {
    const px = await toGray(source);
    const { corners, result } = await inspectGray(px.gray, px.w, px.h, options);
    const k = px.sw / px.w;
    const toSource = (q) => q.map(([x, y]) => [x * k, y * k]);
    const hint = assess(corners, px.w, px.h, result);
    if (result) {
      result.canvas_width = px.sw;
      result.canvas_height = px.sh;
      result.corners = toSource(corners[0]);
    }
    return { corners: corners.map(toSource), result, hint };
  }

  async function scan(source, options) {
    return (await inspect(source, options)).result;
  }

  const DEFAULT_MESSAGES = {
    looking: "Point the camera at a code",
    partly_visible: "Keep the whole code inside the frame",
    move_closer: "Move closer so the code fills more of the view",
    hold_steady: "Code found. Hold steady.",
    read: "Code read",
    stuck: "Still can't read it. Reduce glare, or tilt the code slightly.",
  };
  const STYLE_ID = "cdc-scanner-style";
  const STYLE = `
    .cdc-scanner { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; color: #f4f6fb; max-width: 560px; }
    .cdc-scanner .cdc-stage { position: relative; aspect-ratio: 4 / 3; background: #000; border-radius: 12px; overflow: hidden; }
    .cdc-scanner video, .cdc-scanner canvas.cdc-overlay { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; }
    .cdc-scanner video { object-fit: contain; }
    .cdc-scanner .cdc-status { position: absolute; left: 0; right: 0; bottom: 0; padding: 9px 12px; font-size: 14px; text-align: center; background: rgba(10,14,22,.82); }
    .cdc-scanner .cdc-status.cdc-ok { color: #7de0bd; }
    .cdc-scanner .cdc-idle { position: absolute; inset: 0; display: grid; place-items: center; padding: 20px; text-align: center; color: #a3adc2; font-size: 14px; background: #0b0e16; }
    .cdc-scanner .cdc-idle[hidden] { display: none; }
    .cdc-scanner .cdc-controls { display: flex; gap: 8px; align-items: center; margin-top: 10px; flex-wrap: wrap; }
    .cdc-scanner button, .cdc-scanner .cdc-file { padding: 9px 15px; border: 0; border-radius: 9px; background: #c7bdff; color: #171326; font: inherit; font-weight: 700; cursor: pointer; }
    .cdc-scanner button.cdc-secondary, .cdc-scanner .cdc-file { background: #2a3347; color: #f4f6fb; }
    .cdc-scanner .cdc-file input { display: none; }
    .cdc-scanner .cdc-error { color: #ffc3cb; font-size: 13px; margin-top: 8px; }`;
  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = STYLE;
    document.head.appendChild(style);
  }
  function drawOutline(canvas, video, corners, found) {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, w, h);
    if (!corners.length || !video.videoWidth) return;

    const k = Math.min(w / video.videoWidth, h / video.videoHeight);
    const ox = (w - video.videoWidth * k) / 2, oy = (h - video.videoHeight * k) / 2;
    ctx.strokeStyle = found ? "#7de0bd" : "#ffd27a";
    ctx.lineWidth = Math.max(3, w / 180);
    for (const quad of corners) {
      ctx.beginPath();
      quad.forEach(([x, y], i) => (i ? ctx.lineTo(x * k + ox, y * k + oy) : ctx.moveTo(x * k + ox, y * k + oy)));
      ctx.closePath();
      ctx.stroke();
    }
  }

  function mount(container, options) {
    if (typeof document === "undefined") throw new Error("CDCscanner.mount needs a browser page");
    if (!container || !container.appendChild) throw new TypeError("mount() needs an element to put the scanner in");
    const opts = Object.assign({ autoStart: false, allowFile: true, once: false, messages: {}, onResult: null, onHint: null, onError: null }, options || {});
    const msg = Object.assign({}, DEFAULT_MESSAGES, opts.messages);
    injectStyle();

    const root = document.createElement("div");
    root.className = "cdc-scanner";
    root.innerHTML = `
      <div class="cdc-stage">
        <video playsinline muted></video>
        <canvas class="cdc-overlay"></canvas>
        <div class="cdc-idle">Press “Start camera” to scan a code</div>
        <div class="cdc-status" role="status" aria-live="polite"></div>
      </div>
      <div class="cdc-controls">
        <button type="button" class="cdc-start">Start camera</button>
        ${opts.allowFile ? '<label class="cdc-file">Choose a photo<input type="file" accept="image/*"></label>' : ""}
      </div>
      <div class="cdc-error" hidden></div>`;
    container.appendChild(root);

    const video = root.querySelector("video");
    const overlay = root.querySelector(".cdc-overlay");
    const status = root.querySelector(".cdc-status");
    const idle = root.querySelector(".cdc-idle");
    const startBtn = root.querySelector(".cdc-start");
    const errorBox = root.querySelector(".cdc-error");

    let stream = null, timer = null, busy = false, lastKey = "", seenAt = 0, done = false;

    const setStatus = (text, ok) => { status.textContent = text; status.classList.toggle("cdc-ok", !!ok); };
    const fail = (err) => {
      errorBox.textContent = err.message || String(err);
      errorBox.hidden = false;
      if (opts.onError) opts.onError(err);
    };
    const deliver = (result) => {
      const key = result.data.slice(0, 48) + ":" + result.size + ":" + result.timestamp;
      if (key === lastKey) return;
      lastKey = key;
      root.dispatchEvent(new CustomEvent("cdc:result", { detail: result, bubbles: true }));
      if (opts.onResult) opts.onResult(result, root);
      if (opts.once) stop();
    };

    async function tick() {
      if (!stream) return;
      if (!busy && video.readyState >= 2 && video.videoWidth) {
        busy = true;
        try {
          const { corners, result, hint } = await inspect(video);
          drawOutline(overlay, video, corners, !!result);
          if (opts.onHint) opts.onHint(hint, root);
          if (result) {
            setStatus(msg.read, true);
            seenAt = 0;
            deliver(result);
          } else {
            if (hint === "hold_steady") { if (!seenAt) seenAt = Date.now(); } else seenAt = 0;
            const stuck = seenAt && Date.now() - seenAt > 4000;
            setStatus(stuck ? msg.stuck : msg[hint] || msg.looking, false);
          }
        } catch (e) {
          fail(e);
        } finally {
          busy = false;
        }
      }
      timer = setTimeout(tick, 250);
    }

    async function start() {
      if (stream) return;
      errorBox.hidden = true;
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        return fail(new Error("This page cannot use the camera. It needs https or localhost."));
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: 3840 }, height: { ideal: 2160 } },
          audio: false,
        });
      } catch (e) {
        return fail(new Error(e.name === "NotAllowedError" ? "Camera permission was denied." : "The camera could not be started."));
      }
      try {
        const track = stream.getVideoTracks()[0];
        await track.applyConstraints({ advanced: [{ focusMode: "continuous" }] });
      } catch (e) {  }
      video.srcObject = stream;
      await video.play();
      idle.hidden = true;
      startBtn.textContent = "Stop camera";
      lastKey = "";
      done = false;
      tick();
    }
    function stop() {
      clearTimeout(timer);
      timer = null;
      if (stream) stream.getTracks().forEach((t) => t.stop());
      stream = null;
      video.srcObject = null;
      idle.hidden = false;
      startBtn.textContent = "Start camera";
      setStatus("", false);
      done = true;
    }
    async function scanFile(file) {
      errorBox.hidden = true;
      try {
        const result = await scan(file);
        if (result) { setStatus(msg.read, true); deliver(result); }
        else setStatus("No code found in that photo. Try a sharper photo with the whole code in view.", false);
      } catch (e) {
        fail(e);
      }
    }

    startBtn.addEventListener("click", () => (stream ? stop() : start()));
    const fileInput = root.querySelector("input[type=file]");
    if (fileInput) fileInput.addEventListener("change", (event) => {
      const file = event.target.files[0];
      event.target.value = "";
      if (file) scanFile(file);
    });
    if (opts.autoStart) start();

    return {
      element: root,
      start,
      stop,
      scanFile,
      destroy() { stop(); root.remove(); },
      get running() { return !!stream && !done; },
    };
  }

  return { VERSION, scan, scanGray, inspect, inspectGray, mount };
});
