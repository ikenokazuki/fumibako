// Installs the packed package into an empty folder and uses it with Node.js, the way a person would.
import { deepStrictEqual, match, ok } from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliToken } from "../shared/client/token.ts";
import { Client, type Fixture, file, ORIGIN } from "../tests/helpers/fixture.ts";

const root = join(import.meta.dir, "..");
const dir = mkdtempSync(join(tmpdir(), "fumibako-npm-"));
const run = async (cmd: string[], env: Record<string, string> = {}) => {
  const p = Bun.spawn(cmd, { cwd: dir, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(`${cmd.join(" ")} ended with ${code}\n${out}${err}`);
  return out.trim();
};
let server: ReturnType<typeof Bun.spawn> | undefined;
try {
  await run(["npm", "pack", join(root, "dist/npm"), "--silent"]);
  writeFileSync(join(dir, "package.json"), '{ "type": "commonjs" }');
  await run(["npm", "install", "--ignore-scripts", "--no-audit", "--no-fund", "--offline", `./${readdirSync(dir).find((f) => f.endsWith(".tgz"))}`]);
  deepStrictEqual(readdirSync(join(dir, "node_modules")).filter((f) => !f.startsWith(".")), ["fumibako"]);
  const bin = join(dir, "node_modules/.bin/fumibako");

  const s = (server = Bun.spawn(["node", bin, "serve"], { cwd: dir, env: { ...process.env, ORIGIN, PORT: "0", NODE_NO_WARNINGS: "1" }, stdout: "pipe", stderr: "inherit" }));
  let log = "";
  for await (const chunk of s.stdout) {
    log += new TextDecoder().decode(chunk);
    if (log.includes("/setup#")) break;
  }
  const base = `http://127.0.0.1:${/port (\d+)/.exec(log)![1]}`;
  const away = { app: { request: (url: string, init: RequestInit) => fetch(url.replace(ORIGIN, base), { redirect: "manual", ...init }) } } as unknown as Fixture;
  const o = new Client(away);
  deepStrictEqual((await o.register("/api/auth/setup/options", { token: /setup#(\S+)/.exec(log)![1], orgName: "Acme", slug: "acme", email: "owner@example.com", name: "Owner" })).status, 200);
  const page = await fetch(base, { headers: { "accept-encoding": "gzip" } });
  match(await page.text(), /<div id="root">/);
  match(page.headers.get("content-security-policy")!, /default-src 'none'/);
  // Bodies above the limits are refused by the program itself, not only by Bun's server.
  deepStrictEqual((await o.call("POST", "/api/links/x/open", { x: "x".repeat(100_000) })).status, 413);
  deepStrictEqual((await fetch(`${base}/api/recipients/pins`, { method: "PUT", body: new Uint8Array(9 * 1024 * 1024), headers: { cookie: o.cookie, origin: ORIGIN } })).status, 413);

  const big = crypto.getRandomValues(new Uint8Array(65_536));
  const data = new Uint8Array(20 * 1024 * 1024 + 7).map((_, i) => big[i % 65_521]!);
  const sent = await o.send({ files: [file("big.bin", data), file("empty", "")], links: [{}] });
  await run(["node", bin, "receive", sent.links[0]!.url.replace(ORIGIN, base.replace("127.0.0.1", "localhost")), "--dir", "in"]);
  ok(Buffer.from(data).equals(readFileSync(join(dir, "in/big.bin"))));
  const { token } = (await o.call("POST", "/api/tokens", { name: "t" })).body;
  writeFileSync(join(dir, "a.txt"), "a");
  match(await run(["node", bin, "send", "a.txt", "--server", base.replace("127.0.0.1", "localhost")], { FUMIBAKO_TOKEN: cliToken(token, o.identity().publicKey) }), /\/l\/[\w-]{22}#/);
  match(await run(["node", bin, "owner-invite", "acme", "owner@example.com"], { ORIGIN }), /\/join#/);
  deepStrictEqual((await o.call("DELETE", `/api/packages/${sent.packageId}`)).status, 200);

  s.kill("SIGTERM");
  deepStrictEqual(await s.exited, 0);
  match(await run(["node", "--input-type=module", "-e", `
    import { createFumibako } from "fumibako";
    const f = createFumibako({ DATA_DIR: "other" });
    console.log((await f.fetch(new Request("http://localhost:3000/api/health"), "127.0.0.1")).status, f.setupUrl);
    await f.close();
    process.exit(0);`]), /^200 http:\/\/localhost:3000\/setup#/);
  console.log("The npm package works.");
} finally {
  server?.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
}
