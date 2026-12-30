"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT) || 3000;
const root = __dirname;
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };

http.createServer((request, response) => {
  if (request.method !== "GET") { response.writeHead(405); return response.end(); }
  let pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
  if (pathname === "/") pathname = "/cdc-generate.html";
  if (pathname.endsWith("/")) pathname += "index.html";
  const file = path.normalize(path.join(root, pathname));
  if (!file.startsWith(root + path.sep)) { response.writeHead(403); return response.end(); }
  fs.readFile(file, (error, content) => {
    if (error) { response.writeHead(404, { "Content-Type": "text/plain" }); return response.end("Not found"); }
    response.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream", "X-Content-Type-Options": "nosniff" });
    response.end(content);
  });
}).listen(port, host, () => console.log(`CDC demo: http://${host}:${port}/cdc-generate.html`));
