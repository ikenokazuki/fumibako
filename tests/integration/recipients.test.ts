import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { toBase64Url } from "../../shared/bytes.ts";
import type { ApiError } from "../../shared/client/api.ts";
import { enroll, type PasskeyChoice, receive, receiveOptions, requestCode } from "../../shared/client/enroll.ts";
import { downloadFile, openWithIdentity, parseLink, type LinkInfo } from "../../shared/client/receive.ts";
import type { SendContext } from "../../shared/client/send.ts";
import { deriveEnrollKey, newLinkKey, sealEnrollKey } from "../../shared/link.ts";
import { acceptAuditKeys, forgetRecipients, judgeRecipients, loadPins, savePins, unknownAuditKeys, type LookupReply, type Pins } from "../../shared/client/trust.ts";
import { deriveEnrollBoxKey, deriveIdentity, derivePinKey, enrollmentTag } from "../../shared/identity.ts";
import { wrapFor } from "../../shared/wrap.ts";
import { type Client, file, Fixture } from "../helpers/fixture.ts";

let f: Fixture;
let o: Client;
beforeEach(async () => { f = new Fixture(); o = await f.owner(); await f.enableMail(o); });
afterEach(async () => { await f.deps.mailer.settled(); f.close(); });

const BOB = "bob@example.net";
const code = async (p: Promise<unknown>) => p.then(() => "OK", (e: ApiError) => e.code ?? e.message);
const text = async (c: Client, p: Awaited<ReturnType<typeof enroll>>, i = 0) => new Response(await downloadFile(c.api(), p, i)).text();
const mailedCode = () => /\d{6}/.exec(f.mails.at(-1)!.text)![0];
const boxKey = (c: Client) => deriveEnrollBoxKey(c.prf(), c.tenantId);
const openAgain = (c: Client, id: string) => receiveOptions(c.api(), id).then((i) => receive(c.api(), c.passkeys, i));
const noPins = (): Pins => ({ v: 1, r: {}, a: {} });

async function start(c: Client, url: string) {
  const l = parseLink(url);
  const info = await c.api().json<LinkInfo>("GET", `/links/${l.grantId}`);
  await requestCode(c.api(), l.grantId, l.linkKey, info);
  return { ...l, info };
}
async function enrolled(sender = o, email = BOB, c = f.client(), passkey: PasskeyChoice = "new") {
  const s = await sender.send({ enrolls: [email] });
  const l = await start(c, s.enrolls[0]!.url);
  c.tenantId = l.info.tenantId;
  const p = await enroll(c.api(), c.passkeys, { ...l, code: mailedCode(), passkey });
  return { client: c, package: p, sent: s };
}
const lookup = (c: Client, emails = [BOB]) => c.api().json<LookupReply>("POST", "/recipients/lookup", { emails });
const judge = async (c: Client, pins = noPins()) => judgeRecipients([BOB], await lookup(c), boxKey(c), c.tenantId, pins)[0]!;

describe("first delivery", () => {
  test("link, code and passkey open the files; the second delivery needs the passkey alone", async () => {
    const { client: bob, package: p } = await enrolled();
    expect(f.mails.at(-1)!.to).toBe(BOB);
    expect(await text(bob, p)).toBe("hello");
    const t = await judge(o);
    if (t.state !== "trusted") throw new Error(t.state);
    expect(Buffer.from(t.publicKey)).toEqual(Buffer.from(bob.identity("recipient").publicKey));
    const s = await o.send({ files: [file("b.txt", "second")], recipients: [t], notify: true });
    await f.deps.mailer.settled();
    const mail = f.mails.at(-1)!;
    expect(mail.to).toBe(BOB);
    expect(mail.text).toContain(`/r/${s.packageId}`);
    expect(mail.text).not.toContain("#");
    expect(mail.text).not.toContain("b.txt");
    const info = await receiveOptions(bob.api(), s.packageId);
    expect(await text(bob, await receive(bob.api(), bob.passkeys, info))).toBe("second");
    await f.deps.mailer.settled();
    expect(f.mails.at(-1)!.to).toBe("owner@example.com");
  });
  test("the code is limited to five guesses and ten minutes", async () => {
    const c = f.client();
    const l = await start(c, (await o.send({ enrolls: [BOB] })).enrolls[0]!.url);
    const right = mailedCode();
    const wrong = right === "000000" ? "111111" : "000000";
    const attempt = (x: string) => code(enroll(c.api(), c.passkeys, { ...l, code: x, passkey: "new" }));
    expect(await code(requestCode(c.api(), l.grantId, l.linkKey, l.info))).toBe("CODE_TOO_SOON");
    for (let i = 0; i < 5; i++) expect(await attempt(wrong)).toBe("CODE_WRONG");
    expect(await attempt(right)).toBe("CODE_EXPIRED");
    f.clock += 60_001;
    await requestCode(c.api(), l.grantId, l.linkKey, l.info);
    f.clock += 10 * 60_000 + 1;
    expect(await attempt(mailedCode())).toBe("CODE_EXPIRED");
  });
  test("no code is sent without the link key, and a used link stays used", async () => {
    const s = await o.send({ enrolls: [BOB] });
    const l = parseLink(s.enrolls[0]!.url);
    const before = f.mails.length;
    expect((await f.client().call("POST", `/api/enroll/${l.grantId}/code`, { authToken: toBase64Url(new Uint8Array(32)) })).status).toBe(404);
    expect(f.mails.length).toBe(before);
    const c = f.client();
    const st = await start(c, s.enrolls[0]!.url);
    await enroll(c.api(), c.passkeys, { ...st, code: mailedCode(), passkey: "new" });
    expect((await f.client().call("GET", `/api/links/${l.grantId}`)).body.enrolled).toBe(true);
    expect((await f.client().call("POST", `/api/enroll/${l.grantId}/code`, { authToken: toBase64Url(new Uint8Array(32)) })).body.error).toBe("ALREADY_ENROLLED");
  });
  test("two people racing for one link: one wins, and the other changes nothing", async () => {
    const url = (await o.send({ enrolls: [BOB] })).enrolls[0]!.url;
    const [a, b] = [f.client(), f.client()];
    const l = await start(a, url);
    const c = mailedCode();
    const r = await Promise.all([a, b].map((x) => code(enroll(x.api(), x.passkeys, { ...l, code: c, passkey: "new" }))));
    expect(r.sort()).toEqual(["ALREADY_ENROLLED", "OK"]);
    expect(f.db.query("SELECT count(*) n FROM passkeys WHERE recipient_id IS NOT NULL").get()).toEqual({ n: 1 });
  });
  test("without mail, sending to an address is refused", async () => {
    await o.call("DELETE", "/api/operator/mail");
    expect(await code(o.send({ enrolls: [BOB] }))).toBe("MAIL_DISABLED");
  });
  test("the list names the first-time links nobody has used yet, also to an owner who did not send them", async () => {
    const carol = await f.join(o, "carol@example.com");
    const s = await carol.send({ enrolls: [BOB, "dave@example.net"], links: [{}] });
    const rows = async (c: Client, q = "") => (await c.api().json<{ packages: { id: string; mine: number; waiting: string | null }[] }>("GET", `/packages${q}`)).packages.map((p) => [p.id, p.mine, p.waiting?.split("\n").sort() ?? null]);
    const [bobs, daves] = s.enrolls.map((e) => e.id) as [string, string];
    expect(parseLink(s.enrolls[0]!.url).grantId).toBe(bobs);
    expect(await rows(carol)).toEqual([[s.packageId, 1, [bobs, daves].sort()]]);
    expect(await rows(o, "?all=1")).toEqual([[s.packageId, 0, [bobs, daves].sort()]]);
    const c = f.client();
    await enroll(c.api(), c.passkeys, { ...(await start(c, s.enrolls[0]!.url)), code: mailedCode(), passkey: "new" });
    expect(await rows(carol)).toEqual([[s.packageId, 1, [daves]]]);
  });
  test("a passkey belongs to one address", async () => {
    const { client: bob, sent } = await enrolled();
    const l = await start(bob, (await o.send({ enrolls: ["dave@example.net"] })).enrolls[0]!.url);
    const c = mailedCode();
    expect(await code(enroll(bob.api(), bob.passkeys, { ...l, code: c, passkey: "existing" }))).toBe("PASSKEY_OTHER_ADDRESS");
    // The refusal uses nothing up: the right person goes on with the same link and code.
    const dave = f.client();
    expect(await text(dave, await enroll(dave.api(), dave.passkeys, { ...l, code: c, passkey: "new" }))).toBe("hello");
    expect(await text(bob, await openAgain(bob, sent.packageId))).toBe("hello");
  });
});

test("a delivery opens only with the passkey of the person it was sent to", async () => {
  const { client: bob } = await enrolled();
  const { client: dave } = await enrolled(o, "dave@example.net");
  const t = await judge(o);
  if (t.state !== "trusted") throw new Error(t.state);
  const { packageId } = await o.send({ recipients: [t] });
  expect(await code(openAgain(dave, packageId))).toBe("NOT_FOR_YOU");
  const stranger = f.client();
  await stranger.passkeys.create({ challenge: "AAAA" });
  expect(await code(openAgain(stranger, packageId))).toBe("PASSKEY_UNKNOWN");
  expect(await text(bob, await openAgain(bob, packageId))).toBe("hello");
});

describe("a second first-time link for someone who is registered", () => {
  test("does not touch earlier deliveries unless the person says the passkey is lost", async () => {
    const { client: bob } = await enrolled();
    const t = await judge(o);
    if (t.state !== "trusted") throw new Error(t.state);
    const earlier = await o.send({ recipients: [t] });
    const carol = await f.join(o, "carol@example.com");
    const l = await start(bob, (await carol.send({ enrolls: [BOB] })).enrolls[0]!.url);
    const c = mailedCode();
    expect(await code(enroll(bob.api(), bob.passkeys, { ...l, code: c, passkey: "new" }))).toBe("ALREADY_REGISTERED");
    const stranger = f.client();
    await stranger.passkeys.create({ challenge: "AAAA" });
    expect(await code(enroll(stranger.api(), stranger.passkeys, { ...l, code: c, passkey: "existing" }))).not.toBe("OK");
    expect(await text(bob, await enroll(bob.api(), bob.passkeys, { ...l, code: c, passkey: "existing" }))).toBe("hello");
    expect(await text(bob, await openAgain(bob, earlier.packageId))).toBe("hello");
    expect((await judge(carol)).state).toBe("trusted");
  });
});

describe("a server that lies", () => {
  const evil = deriveIdentity(new Uint8Array(32).fill(66), "recipient", "x");
  test("a swapped key is refused, both by proof and by pin", async () => {
    await enrolled();
    const pins = noPins();
    expect((await judge(o, pins)).state).toBe("trusted");
    f.db.query("UPDATE recipients SET public_key = $k").run({ k: evil.publicKey });
    expect((await judge(o)).state).toBe("changed");
    expect((await judge(o, pins)).state).toBe("changed");
  });
  test("a key without proof for this sender is not used", async () => {
    await enrolled();
    const m = await f.join(o, "m@example.com");
    expect((await judge(m)).state).toBe("enroll");
    const reply = await lookup(o);
    reply.recipients[0]!.proof = null;
    expect(judgeRecipients([BOB], reply, boxKey(o), o.tenantId, noPins())[0]!.state).toBe("enroll");
  });
  test("a proof made with only the sender's public key is refused", async () => {
    await enrolled();
    const packageId = crypto.getRandomValues(new Uint8Array(16));
    const linkKey = newLinkKey();
    const tag = enrollmentTag(deriveEnrollKey(linkKey, packageId), { tenantId: o.tenantId, packageId, email: BOB, publicKey: evil.publicKey });
    const reply = await lookup(o);
    const judged = (senderWrapped: Uint8Array) => {
      Object.assign(reply.recipients[0]!, { publicKey: toBase64Url(evil.publicKey), proof: { packageId: toBase64Url(packageId), senderWrapped: toBase64Url(senderWrapped), tag: toBase64Url(tag) } });
      return judgeRecipients([BOB], reply, boxKey(o), o.tenantId, noPins())[0]!.state;
    };
    expect(judged(wrapFor(o.identity().publicKey, linkKey, { purpose: "sender", packageId }))).toBe("enroll");
    expect(judged(sealEnrollKey(new Uint8Array(32), linkKey, packageId, BOB))).toBe("enroll");
    // The control: only a box made with the sender's own secret is accepted.
    expect(judged(sealEnrollKey(boxKey(o), linkKey, packageId, BOB))).toBe("trusted");
  });
  test("a key that was replaced cannot be brought back with its old, genuine proof", async () => {
    await enrolled();
    const pins = noPins();
    const old = await lookup(o);
    await judge(o, pins);
    await enrolled(o, BOB, f.client(), "replace");
    expect((await judge(o, pins)).state).toBe("trusted");
    const again = () => judgeRecipients([BOB], old, boxKey(o), o.tenantId, pins)[0]!.state;
    expect(again()).toBe("changed");
    forgetRecipients([BOB], pins);
    expect(again()).toBe("trusted");
  });
  test("an unknown audit key is noticed", async () => {
    await o.call("POST", "/api/audit/keys", { publicKey: toBase64Url(o.identity("audit").publicKey) });
    const ctx = await o.api().json<SendContext>("GET", "/packages/context");
    const pins = noPins();
    expect(unknownAuditKeys(ctx, pins).length).toBe(1);
    acceptAuditKeys(ctx, pins);
    expect(unknownAuditKeys(ctx, pins)).toEqual([]);
    ctx.auditKeys[0]!.publicKey = toBase64Url(evil.publicKey);
    expect(unknownAuditKeys(ctx, pins).length).toBe(1);
  });
});

test("a lost passkey: a new link replaces the key, and older deliveries say so", async () => {
  await enrolled();
  const pins = noPins();
  const t = await judge(o, pins);
  if (t.state !== "trusted") throw new Error(t.state);
  const old = await o.send({ recipients: [t] });
  const { client: bob2 } = await enrolled(o, BOB, f.client(), "replace");
  expect(await code(openAgain(bob2, old.packageId))).toBe("KEY_REPLACED");
  // This sender made the new link, so the new key is proven at once.
  expect((await judge(o, pins)).state).toBe("trusted");
});

test("pins survive a reload and refuse a stale write", async () => {
  const key = derivePinKey(o.prf(), o.tenantId);
  const s = await loadPins(o.api(), key);
  s.pins.r[BOB] = "x";
  await savePins(o.api(), key, s);
  expect((await loadPins(o.api(), key)).pins.r).toEqual({ [BOB]: "x" });
  expect(await code(savePins(o.api(), key, s))).toBe("PINS_CHANGED");
});

describe("audit", () => {
  const openAs = async (c: Client, id: string) => {
    const r = await c.call("POST", `/api/audit/packages/${id}/open`);
    return r.status === 200 ? openWithIdentity(r.body, c.identity("audit"), "audit") : r.body.error;
  };
  test("only packages sent afterwards can be opened, only by key holders, and it is recorded", async () => {
    const before = await o.send({ links: [{}] });
    expect((await o.call("POST", "/api/audit/keys", { publicKey: toBase64Url(o.identity("audit").publicKey) })).status).toBe(200);
    const after = await o.send({ links: [{}] });
    expect(await openAs(o, before.packageId)).toBe("NOT_AUDITABLE");
    expect(await text(o, await openAs(o, after.packageId))).toBe("hello");
    const second = await f.join(o, "o2@example.com", "owner");
    expect(await openAs(second, after.packageId)).toBe("NOT_AUDITABLE");
    expect(JSON.stringify((await o.call("GET", "/api/audit")).body.events)).toContain(after.packageId);
    const info = (await f.client().call("GET", `/api/links/${parseLink(after.links[0]!.url).grantId}`)).body;
    expect(info.audited).toBe(true);
  });
  test("a client that leaves out the audit key is refused", async () => {
    await o.call("POST", "/api/audit/keys", { publicKey: toBase64Url(o.identity("audit").publicKey) });
    const { sendPackage } = await import("../../shared/client/send.ts");
    const ctx = { ...(await o.api().json<SendContext>("GET", "/packages/context")), auditKeys: [] };
    expect(await code(sendPackage(o.api(), ctx, { files: [file("a", "a")], message: "", expiresInDays: 1, notify: false, links: [{}], enrolls: [], recipients: [], senderPublicKey: o.identity().publicKey }, []))).not.toBe("OK");
  });
  test("removing the last key turns auditing off", async () => {
    await o.call("POST", "/api/audit/keys", { publicKey: toBase64Url(o.identity("audit").publicKey) });
    await o.send({ links: [{}] });
    const { keys } = (await o.call("GET", "/api/audit")).body;
    await o.call("DELETE", `/api/audit/keys/${keys[0].id}`);
    expect(f.db.query("SELECT count(*) n FROM grants WHERE kind = 'audit'").get()).toEqual({ n: 0 });
    expect((await o.call("GET", "/api/packages/context")).body.auditKeys).toEqual([]);
    expect(await code(o.send({ links: [{}] }))).toBe("OK");
  });
});
