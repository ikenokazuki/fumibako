import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toBase64Url } from "../../shared/bytes.ts";
import { cliToken } from "../../shared/client/token.ts";
import { confirmationNumber } from "../../shared/identity.ts";
import { CHUNK_SIZE } from "../../shared/stream.ts";
import { type Client, file, Fixture, ORIGIN } from "../helpers/fixture.ts";

let f: Fixture;
let o: Client;
let dir: string;
let server: ReturnType<typeof Bun.serve>;
let base: string;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "fumibako-cli-"));
  mkdirSync(join(dir, "web/assets"), { recursive: true });
  writeFileSync(join(dir, "web/index.html"), "page");
  f = new Fixture({ webDir: join(dir, "web") });
  o = await f.owner();
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (r) => f.app.fetch(r) });
  base = `http://localhost:${server.port}`;
});
afterAll(async () => { await server.stop(true); f.close(); rmSync(dir, { recursive: true }); });

async function cli(args: string[], o: { env?: Record<string, string>; stdin?: string } = {}) {
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "../../cli/main.ts"), ...args], { env: { ...process.env, ...o.env }, stdin: new Blob([o.stdin ?? ""]), stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out: out.trim(), err, code };
}
const local = (url: string) => url.replace(ORIGIN, base);

test("receives what the web client sent, without overwriting, and leaves nothing half-written", async () => {
  const big = new Uint8Array(3 * CHUNK_SIZE + 5).map((_, i) => i);
  const s = await o.send({ files: [file("../a.txt", "one"), file("big.bin", big), file("empty", "")], links: [{ passphrase: "合言葉" }] });
  const to = join(dir, "in");
  mkdirSync(to);
  writeFileSync(join(to, "a.txt"), "mine");
  const url = local(s.links[0]!.url);
  expect((await cli(["receive", "--dir", to], { stdin: url, env: { FUMIBAKO_PASSPHRASE: "wrong" } })).code).toBe(1);
  expect(await cli(["receive", "--dir", to], { stdin: url, env: { FUMIBAKO_PASSPHRASE: "合言葉" } })).toMatchObject({ code: 0 });
  expect(readdirSync(to).sort()).toEqual(["a (2).txt", "a.txt", "big.bin", "empty"]);
  expect(readFileSync(join(to, "a.txt"), "utf8")).toBe("mine");
  expect(Buffer.compare(readFileSync(join(to, "big.bin")), big)).toBe(0);
  expect((await cli(["receive", url.split("#")[0]!])).err).toContain("cut off");
});
test("the link and the passphrase can both come from a pipe", async () => {
  const s = await o.send({ files: [file("p.txt", "piped")], links: [{ passphrase: "合言葉" }] });
  expect(await cli(["receive", "--dir", join(dir, "piped")], { stdin: `${local(s.links[0]!.url)}\n合言葉\n` })).toMatchObject({ code: 0 });
  expect(readFileSync(join(dir, "piped/p.txt"), "utf8")).toBe("piped");
});
test("a damaged file gets no name", async () => {
  const s = await o.send({ files: [file("x.bin", new Uint8Array(2 * CHUNK_SIZE))], links: [{}] });
  const blobs = join(f.dir, "blobs");
  const blob = readdirSync(blobs, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).find((x) => x.includes(s.packageId))!;
  const b = readFileSync(blob);
  b[b.length - 1]! ^= 1;
  writeFileSync(blob, b);
  const r = await cli(["receive", local(s.links[0]!.url), "--dir", join(dir, "bad")]);
  expect(r.err).toContain("damaged");
  expect(readdirSync(join(dir, "bad"))).toEqual([]);
});
test("sends with a token, but not for a server that swaps the sender's key or adds an audit key", async () => {
  const { token } = (await o.call("POST", "/api/tokens", { name: "x" })).body;
  writeFileSync(join(dir, "report.csv"), "1,2,3");
  const env = { FUMIBAKO_TOKEN: cliToken(token, o.identity().publicKey) };
  const args = ["send", join(dir, "report.csv"), "--server", base, "--message", "nightly"];
  const s = await cli(args, { env });
  expect(s.out).toMatch(/\/l\/[\w-]{22}#[\w-]{43}$/);
  await cli(["receive", s.out, "--dir", join(dir, "out")]);
  expect(readFileSync(join(dir, "out/report.csv"), "utf8")).toBe("1,2,3");
  for (const wrong of [["--max-opens", "1x"], ["--max-opens", "0"], ["--max-opens", "2000"], ["--days", "31"]]) expect([wrong, await cli([...args, ...wrong], { env })]).toMatchObject([wrong, { code: 1, out: "" }]);
  const swapped = await cli(args, { env: { FUMIBAKO_TOKEN: cliToken(token, f.client().identity("audit").publicKey) } });
  expect(swapped).toMatchObject({ code: 1, out: "" });
  const audit = o.identity("audit").publicKey;
  await o.call("POST", "/api/audit/keys", { publicKey: toBase64Url(audit) });
  const refused = await cli(args, { env });
  expect(refused.err).toContain(confirmationNumber(audit));
  expect((await cli([...args, "--audit", confirmationNumber(audit)], { env })).code).toBe(0);
});
test("compares the delivered web client with a release", async () => {
  const sum = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");
  writeFileSync(join(dir, "good"), `${sum("page")}  index.html\n`);
  writeFileSync(join(dir, "other"), `${sum("other")}  index.html\n`);
  expect((await cli(["verify-assets", base, "--checksums", join(dir, "good")])).code).toBe(0);
  expect((await cli(["verify-assets", base, "--checksums", join(dir, "other")])).code).toBe(1);
});
