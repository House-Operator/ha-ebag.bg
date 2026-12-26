/* A tiny static server for the browser tests: the repository's files, and the page that mounts
 * the panel the way Home Assistant does. Nothing else, and nothing from outside the repository. */

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const PORT = Number(process.env.PORT || 4173);
const TYPES = { ".js": "text/javascript", ".html": "text/html; charset=utf-8", ".json": "application/json" };
const PAGE = "/tests/browser/index.html";

createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const file = resolve(join(ROOT, normalize(path === "/" ? PAGE : path)));
  const allowed = file.startsWith(ROOT + sep) && (file.includes(`${sep}custom_components${sep}ebag${sep}frontend${sep}`) || file.endsWith("index.html"));
  if (!allowed) {
    response.writeHead(404).end("not found");
    return;
  }
  try {
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
    response.end(await readFile(file));
  } catch {
    response.writeHead(404).end("not found");
  }
}).listen(PORT, "127.0.0.1", () => console.log(`serving on http://127.0.0.1:${PORT}`));
