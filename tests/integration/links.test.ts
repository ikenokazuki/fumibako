import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { toBase64Url } from "../../shared/bytes.ts";
import { Api, ApiError } from "../../shared/client/api.ts";
import { downloadFile, openLink, parseLink, type LinkInfo } from "../../shared/client/receive.ts";
import { CHUNK_SIZE, ciphertextLength } from "../../shared/stream.ts";
import { sweep } from "../../src/packages/expiry.ts";
import { DAY, PART_SIZE } from "../../src/limits.ts";
import { type Client, file, Fixture, ORIGIN } from "../helpers/fixture.ts";

let f: Fixture;
let o: Client;
beforeEach(async () => { f = new Fixture(); o = await f.owner(); });
afterEach(() => f.close());

const code = async (p: Promise<unknown>) => p.then(() => "OK", (e: ApiError) => e.code ?? e.message);
async function open(url: string, passphrase?: string, who = f.client()) {
  const l = parseLink(url);
  const api = who.api();
  return { api, p: await openLink(api, l.grantId, l.linkKey, await api.json<LinkInfo>("GET", `/links/${l.grantId}`), passphrase) };
}
const read = async (s: ReadableStream<Uint8Array>) => new Uint8Array(await new Response(s).arrayBuffer());
const files = (dir: string) => { try { return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)); } catch { return []; } };

describe("sending and receiving with a link", () => {
  test("files of awkward sizes and names arrive unchanged", async () => {
    const big = new Uint8Array(PART_SIZE + CHUNK_SIZE + 3).map((_, i) => (i * 7) & 255);
    const sent = [file("空.txt", ""), file("../a", "x"), file("same", "1"), file("same", "2"), file("big.bin", big), file("exact", big.slice(0, CHUNK_SIZE))];
    const s = await o.send({ files: sent, message: "ご確認ください\n📦", links: [{}] });
    const { api, p } = await open(s.links[0]!.url);
    expect(p.manifest.message).toBe("ご確認ください\n📦");
    expect(p.manifest.files.map((x) => x.name)).toEqual(sent.map((x) => x.name));
    for (const [i, x] of sent.entries()) expect(Buffer.compare(await read(await downloadFile(api, p, i)), await read(x.stream()))).toBe(0);
  });
  test("a lost connection costs one part, and a missing part is an error", async () => {
    const big = new Uint8Array(PART_SIZE + 5).map((_, i) => i & 255);
    const s = await o.send({ files: [file("big", big)], links: [{}] });
    const { p } = await open(s.links[0]!.url);
    const client = f.client().api();
    const asked: string[] = [];
    const flaky = (fail: (n: number) => boolean) => new Api(ORIGIN, async (u, i) => {
      asked.push(u.split("/").at(-1)!);
      if (fail(asked.length)) throw new TypeError("connection lost");
      return client.raw("GET", u.split("/api")[1]!, { headers: i.headers as Record<string, string> });
    });
    expect(Buffer.compare(await read(await downloadFile(flaky((n) => n === 2), p, 0, undefined, [0])), big)).toBe(0);
    expect(asked).toEqual(["0", "1", "1"]);
    expect(await code(downloadFile(flaky((n) => n > 4), p, 0, undefined, [0]).then(read))).toBe("NETWORK_ERROR");
    rmSync(files(join(f.dir, "blobs")).find((x) => x.endsWith("/1"))!);
    expect(await code(downloadFile(flaky(() => false), p, 0, undefined, []).then(read))).not.toBe("OK");
  });
  test("looking at a link does not count; opening does, and never past the limit", async () => {
    const s = await o.send({ links: [{ maxOpens: 2 }] });
    const l = parseLink(s.links[0]!.url);
    const c = f.client();
    for (let i = 0; i < 10; i++) expect((await c.call("GET", `/api/links/${l.grantId}`)).status).toBe(200);
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => code(open(s.links[0]!.url))));
    expect(results.filter((x) => x === "OK").length).toBe(2);
    expect(await code(open(s.links[0]!.url))).toBe("LINK_USED_UP");
  });
  test("a passphrase is needed, and guessing is stopped for 15 minutes", async () => {
    const s = await o.send({ links: [{ passphrase: "合言葉１２３" }] });
    const url = s.links[0]!.url;
    expect(await code(open(url, "合言葉123"))).toBe("OK");
    expect(await code(open(url))).toBe("LINK_KEY_WRONG");
    const l = parseLink(url);
    const guess = () => f.client().call("POST", `/api/links/${l.grantId}/open`, { authToken: toBase64Url(new Uint8Array(32)) });
    for (let i = 0; i < 9; i++) expect((await guess()).status).toBe(404);
    expect((await guess()).status).toBe(429);
    expect(await code(open(url, "合言葉123"))).toBe("TOO_MANY_REQUESTS");
    f.clock += 15 * 60_000 + 1;
    expect(await code(open(url, "合言葉123"))).toBe("OK");
  });
  test("a cut link is recognised before any request", () => {
    const base = `${ORIGIN}/l/${"A".repeat(22)}`;
    for (const u of [base, `${base}#`, `${base}#abc`, `${base}#${"A".repeat(42)}`]) expect(() => parseLink(u)).toThrow("LINK_INCOMPLETE");
    for (const u of ["", "nonsense", `${ORIGIN}/x`]) expect(() => parseLink(u)).toThrow("LINK_INVALID");
  });
  test("revoking stops open tickets, and storage is emptied", async () => {
    const s = await o.send({ links: [{}] });
    const { api, p } = await open(s.links[0]!.url);
    expect((await o.call("DELETE", `/api/packages/${s.packageId}`)).status).toBe(200);
    expect(await code(downloadFile(api, p, 0))).toBe("TICKET_EXPIRED");
    expect(await code(open(s.links[0]!.url))).toBe("REVOKED");
    expect(files(join(f.dir, "blobs")).length).toBe(1);
    expect(await sweep(f.db, f.deps.blobs, f.clock)).toBe(1);
    expect(files(join(f.dir, "blobs"))).toEqual([]);
    expect(f.db.query("SELECT manifest FROM packages").get()).toEqual({ manifest: null });
  });
  test("expiry takes effect before the sweep runs, also for open tickets", async () => {
    const s = await o.send({ expiresInDays: 1, links: [{}] });
    f.clock += DAY - 1000;
    const { api, p } = await open(s.links[0]!.url);
    f.clock += 1000;
    expect(await code(downloadFile(api, p, 0))).toBe("EXPIRED");
    expect(await code(open(s.links[0]!.url))).toBe("EXPIRED");
  });
  test("the server stores no key, link secret, name or message", async () => {
    const s = await o.send({ files: [file("secret-name.txt", "secret-content")], message: "secret-message", links: [{ passphrase: "secret-passphrase" }] });
    await open(s.links[0]!.url, "secret-passphrase");
    f.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const { linkKey } = parseLink(s.links[0]!.url);
    const all = Buffer.concat(files(f.dir).map((x) => readFileSync(x)));
    for (const needle of ["secret-name", "secret-content", "secret-message", "secret-passphrase", Buffer.from(linkKey), toBase64Url(linkKey), Buffer.from(linkKey).toString("hex"), Buffer.from(o.prf())]) expect(all.includes(needle)).toBe(false);
  });
});

describe("uploads", () => {
  const create = (sizes: number[]) => o.call("POST", "/api/packages", { sizes, expiresInDays: 7, notify: false });
  const put = (id: string, i: number, n: number, data: Uint8Array) => o.api().raw("PUT", `/packages/${id}/files/${i}/parts/${n}`, { body: data as BodyInit });
  test("sizes are checked", async () => {
    expect((await create([])).status).toBe(400);
    expect((await create([10])).body.error).toBe("INVALID_FILES");
    expect((await create([ciphertextLength(1024 ** 3)])).status).toBe(201);
    expect((await create([ciphertextLength(1024 ** 3), ciphertextLength(1)])).status).toBe(413);
  });
  test("parts may come in any order and twice; wrong sizes leave nothing", async () => {
    const size = ciphertextLength(PART_SIZE);
    const id = (await create([size])).body.id;
    expect(await code(put(id, 0, 1, new Uint8Array(5)))).toBe("WRONG_SIZE");
    expect(await code(put(id, 0, 2, new Uint8Array(5)))).toBe("NOT_FOUND");
    expect(files(join(f.dir, "blobs"))).toEqual([]);
    await put(id, 0, 1, new Uint8Array(size - PART_SIZE));
    await put(id, 0, 1, new Uint8Array(size - PART_SIZE));
    const fin = () => o.call("POST", `/api/packages/${id}/finalize`, { manifest: toBase64Url(new Uint8Array(50)), senderWrapped: toBase64Url(new Uint8Array(1193)), audit: [], links: [], enrolls: [], recipients: [] });
    expect((await fin()).body.error).toBe("PARTS_MISSING");
    await put(id, 0, 0, new Uint8Array(PART_SIZE));
    expect((await fin()).status).toBe(200);
    expect(await code(put(id, 0, 0, new Uint8Array(PART_SIZE)))).toBe("NOT_UPLOADING");
  });
  test("an unfinished upload disappears after a day", async () => {
    const id = (await create([ciphertextLength(5)])).body.id;
    await put(id, 0, 0, new Uint8Array(ciphertextLength(5)));
    f.clock += DAY;
    await sweep(f.db, f.deps.blobs, f.clock);
    expect(files(join(f.dir, "blobs"))).toEqual([]);
    await o.login("acme");
    expect(await code(put(id, 0, 0, new Uint8Array(ciphertextLength(5))))).toBe("NOT_FOUND");
    expect(f.db.query("SELECT count(*) n FROM packages").get()).toEqual({ n: 0 });
  });
  test("a part that arrives while the upload is being cleaned up leaves nothing in storage", async () => {
    const id = (await create([ciphertextLength(5)])).body.id;
    const store = f.deps.blobs;
    const original = store.put.bind(store);
    store.put = async (...a: Parameters<typeof original>) => {
      await original(...a);
      f.clock += DAY;
      await sweep(f.db, store, f.clock);
      await original(a[0], new Blob([new Uint8Array(ciphertextLength(5))]).stream() as never, a[2]);
    };
    expect(await code(put(id, 0, 0, new Uint8Array(ciphertextLength(5))))).not.toBe("OK");
    expect(files(join(f.dir, "blobs"))).toEqual([]);
  });
  test("a failing part is retried, and a cancelled upload stops", async () => {
    const api = o.api();
    let failures = 2;
    const flaky = new (api.constructor as any)(ORIGIN, async (url: string, init: RequestInit) => {
      if (init.method === "PUT" && failures-- > 0) throw new TypeError("network");
      return f.app.request(url, { ...init, headers: { ...(init.headers as object), cookie: o.cookie, origin: ORIGIN } });
    });
    const { sendPackage } = await import("../../shared/client/send.ts");
    const ctx = await api.json<any>("GET", "/packages/context");
    const req = { files: [file("a", "x")], message: "", expiresInDays: 1, notify: false, links: [{}], enrolls: [], recipients: [], senderPublicKey: o.identity().publicKey };
    expect((await sendPackage(flaky, ctx, req, [1, 1, 1])).links.length).toBe(1);
    failures = 9;
    expect(await code(sendPackage(flaky, ctx, req, [1, 1, 1]))).toBe("NETWORK_ERROR");
  });
  test("another member's upload is not found", async () => {
    const id = (await create([ciphertextLength(5)])).body.id;
    const m = await f.join(o, "m@example.com");
    expect(await code(m.api().raw("PUT", `/packages/${id}/files/0/parts/0`, { body: new Uint8Array(ciphertextLength(5)) }))).toBe("NOT_FOUND");
  });
});

test("the sender hears of the first opening only, and records go after a year", async () => {
  await f.enableMail(o);
  const s = await o.send({ links: [{}], notify: true });
  await open(s.links[0]!.url);
  await open(s.links[0]!.url);
  await f.deps.mailer.settled();
  expect(f.mails.length).toBe(1);
  const left = () => ["packages", "events", "mail_deliveries"].map((t) => (f.db.query(`SELECT count(*) n FROM ${t}`).get() as { n: number }).n);
  f.clock += 8 * DAY;
  await sweep(f.db, f.deps.blobs, f.clock);
  expect(left()[0]).toBe(1);
  f.clock += 366 * DAY;
  await sweep(f.db, f.deps.blobs, f.clock);
  expect(left()).toEqual([0, 0, 0]);
});

test("a member sees only their own packages; an owner sees all, without keys", async () => {
  const m = await f.join(o, "m@example.com");
  const mine = await m.send({ links: [{ label: "for B" }] });
  const other = await o.send({ links: [{}] });
  expect((await m.call("GET", `/api/packages/${other.packageId}`)).status).toBe(404);
  expect((await m.call("GET", "/api/packages?all=1")).body.packages.length).toBe(1);
  expect((await o.call("GET", "/api/packages?all=1")).body.packages.length).toBe(2);
  const seen = (await o.call("GET", `/api/packages/${mine.packageId}`)).body;
  expect([seen.mine, seen.manifest, seen.senderWrapped, seen.grants[0].senderWrapped]).toEqual([false, null, null, null]);
});
