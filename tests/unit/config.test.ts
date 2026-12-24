import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config.ts";

const dir = mkdtempSync(join(tmpdir(), "fumibako-config-"));
afterAll(() => rmSync(dir, { recursive: true }));
const key = join(dir, "key");
writeFileSync(key, "ab".repeat(32));
const env = { ORIGIN: "https://send.example.com", MASTER_KEY_FILE: key };

test("defaults are closed and local", () => {
  const c = loadConfig(env);
  expect(c.signup).toBe("closed");
  expect(c.blob).toEqual({ kind: "disk" });
  expect(c.rpId).toBe("send.example.com");
  expect(c.secureCookies).toBe(true);
});
test("unsafe or incomplete settings stop the start", () => {
  expect(() => loadConfig({ ...env, ORIGIN: "http://send.example.com" })).toThrow("https");
  expect(() => loadConfig({ ...env, ORIGIN: "https://send.example.com/path" })).toThrow("scheme");
  expect(() => loadConfig({ ...env, SIGNUP: "open" })).toThrow("ABUSE_CONTACT");
  expect(() => loadConfig({ ...env, SIGNUP: "yes" })).toThrow("SIGNUP");
  expect(() => loadConfig({ ...env, BLOB_STORE: "s3" })).toThrow("S3_ENDPOINT");
  writeFileSync(join(dir, "short"), "abcd");
  expect(() => loadConfig({ ...env, MASTER_KEY_FILE: join(dir, "short") })).toThrow("32 bytes");
  expect(loadConfig({ ...env, ORIGIN: "http://localhost:3000" }).secureCookies).toBe(false);
});
