import { readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { gzipSync } from "node:zlib";
import type { MiddlewareHandler } from "hono";

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".bin": "application/octet-stream" };

/** The web client is small, so it is read once at startup. Unknown paths get the page, whose router shows "not found". */
export function serveWeb(dir: string): MiddlewareHandler {
  const files = new Map<string, { type: string; plain: Uint8Array<ArrayBuffer>; gzip: Uint8Array<ArrayBuffer> }>();
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const type = TYPES[extname(e.name)];
    if (!e.isFile() || !type) continue;
    const path = join(e.parentPath, e.name);
    const plain = new Uint8Array(readFileSync(path));
    files.set(path.slice(dir.length), { type, plain, gzip: new Uint8Array(gzipSync(plain, { level: 9 })) });
  }
  if (!files.has("/index.html")) throw new Error(`No web client in ${dir}`);
  return async (c, next) => {
    if (c.req.path.startsWith("/api/") || (c.req.method !== "GET" && c.req.method !== "HEAD")) return next();
    const asset = c.req.path.startsWith("/assets/");
    const f = files.get(c.req.path) ?? (asset ? undefined : files.get("/index.html"));
    if (!f) return c.text("Not found", 404);
    const zip = (c.req.header("accept-encoding") ?? "").includes("gzip");
    return c.body(zip ? f.gzip : f.plain, 200, {
      "Content-Type": f.type, Vary: "Accept-Encoding", ...(zip ? { "Content-Encoding": "gzip" } : {}),
      // Names carry a hash of the content, except the icon's.
      "Cache-Control": /-[a-z0-9]{8}\.\w+$/.test(c.req.path) && asset ? "public, max-age=31536000, immutable" : "no-cache",
    });
  };
}
