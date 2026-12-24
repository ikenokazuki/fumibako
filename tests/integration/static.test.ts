import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Fixture, ORIGIN } from "../helpers/fixture.ts";

let dir: string;
let f: Fixture;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "fumibako-web-"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "index.html"), "<title>page</title>");
  writeFileSync(join(dir, "assets/main-0123abcd.js"), "1");
  f = new Fixture({ webDir: dir });
});
afterAll(() => { f.close(); rmSync(dir, { recursive: true }); });
const get = (path: string, headers = {}) => f.app.request(`${ORIGIN}${path}`, { headers });

test("pages, assets and the API each answer in their own way", async () => {
  for (const p of ["/", "/l/AAAAAAAAAAAAAAAAAAAAAA", "/nonsense"]) expect(await (await get(p)).text()).toContain("page");
  const a = await get("/assets/main-0123abcd.js", { "accept-encoding": "gzip" });
  expect(a.headers.get("cache-control")).toContain("immutable");
  expect(a.headers.get("content-encoding")).toBe("gzip");
  expect((await get("/")).headers.get("cache-control")).toBe("no-cache");
  expect((await get("/assets/none.js")).status).toBe(404);
  expect((await get("/api/none")).headers.get("content-type")).toContain("json");
});
test("every answer forbids foreign scripts, framing and referrers", async () => {
  for (const p of ["/", "/assets/main-0123abcd.js", "/api/health"]) {
    const h = (await get(p)).headers;
    expect(h.get("content-security-policy")).toContain("script-src 'self'");
    expect(h.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(h.get("content-security-policy")).not.toContain("unsafe");
    expect(h.get("referrer-policy")).toBe("no-referrer");
  }
});
