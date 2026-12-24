import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { en } from "../../web/src/i18n/en.ts";
import { ja } from "../../web/src/i18n/ja.ts";

const root = join(import.meta.dir, "../..");
const source = (dir: string) => readdirSync(join(root, dir), { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && /\.tsx?$/.test(e.name)).map((e) => readFileSync(join(e.parentPath, e.name), "utf8")).join("\n");

test("both languages have the same texts and the same blanks", () => {
  expect(Object.keys(en)).toEqual(Object.keys(ja));
  const blanks = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
  for (const k of Object.keys(ja) as (keyof typeof ja)[]) expect([k, blanks(en[k])]).toEqual([k, blanks(ja[k])]);
});
test("every error a person can meet has a text", () => {
  // Only a changed client, a wrong program or the command line can cause these.
  const technical = new Set(["INVALID_BODY", "INVALID_MONTH", "SSO_EMAIL_UNVERIFIED", "SSO_TOKEN_INVALID", "TOKEN_INVALID", "SENDER_KEY_CHANGED"]);
  const codes = [...(source("src") + source("shared") + source("web/src")).matchAll(/(?:AppError|ApiError)\(\d+, (?:[^"()]*\? )?"([A-Z_]+)"(?: : "([A-Z_]+)")?/g)].flatMap((m) => [m[1]!, m[2]]).filter((c) => c !== undefined);
  expect(codes.length).toBeGreaterThan(60);
  expect([...new Set(codes)].filter((c) => !technical.has(c) && !Object.hasOwn(ja, `err.${c}`))).toEqual([]);
});
test("no text is left unused", () => {
  const all = source("web/src/pages") + readFileSync(join(root, "web/src/main.tsx"), "utf8") + readFileSync(join(root, "web/src/components.tsx"), "utf8");
  const dynamic = [...all.matchAll(/`([a-zA-Z.]*)\$\{/g)].map((m) => m[1]!).filter(Boolean);
  expect(Object.keys(ja).filter((k) => !all.includes(`"${k}"`) && !dynamic.some((d) => k.startsWith(d)))).toEqual([]);
});
