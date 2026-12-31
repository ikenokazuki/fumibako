import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDocs } from "../../src/build-docs.ts";
import { Fixture, ORIGIN } from "../helpers/fixture.ts";

const DOCS = join(import.meta.dir, "../../docs");
let dir: string;
let f: Fixture;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "fumibako-web-"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "index.html"), "<title>page</title>");
  writeFileSync(join(dir, "assets/main-0123abcd.js"), "1");
  writeFileSync(join(dir, "assets/scanner-model-0123abcd.bin"), "2");
  await buildDocs(DOCS, join(dir, "docs"), "/assets/app.css");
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
  // The scanner's model has to stay in the browser's cache: see web/src/lib/scan.ts.
  const model = await get("/assets/scanner-model-0123abcd.bin");
  expect([model.status, model.headers.get("content-type")]).toEqual([200, "application/octet-stream"]);
  expect(model.headers.get("cache-control")).toContain("immutable");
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
test("the design documents are pages without script, in both languages", async () => {
  for (const name of ["HOW_IT_WORKS", "THREAT_MODEL", "FORMAT", "ARCHITECTURE"]) {
    const shape = [".md", ".ja.md"].map((e) => readFileSync(join(DOCS, name + e), "utf8").split("\n").filter((l) => /^(#|\|)/.test(l)).map((l) => /^#*/.exec(l)![0]));
    expect(shape[1]).toEqual(shape[0]!);
    for (const lang of ["en", "ja"]) {
      const r = await get(`/docs/${name}${lang === "ja" ? ".ja" : ""}.html`);
      const html = await r.text();
      expect(r.headers.get("content-type")).toContain("text/html");
      expect(html).toContain(`<html lang="${lang}">`);
      expect(html).toContain('aria-current="page"');
      // The content security policy would block these.
      expect(html).not.toMatch(/<script|<style| style=/);
    }
  }
  expect((await get("/docs/images/flow.svg")).headers.get("content-type")).toBe("image/svg+xml");
});
