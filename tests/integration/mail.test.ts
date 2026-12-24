import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { sendWith, smtpOptions, smtpTransport } from "../../src/mail/transport.ts";
import { renderMail } from "../../src/mail/messages.ts";
import { type Client, Fixture } from "../helpers/fixture.ts";
import { startCaptureSmtp } from "../helpers/smtp-capture.ts";

let f: Fixture;
let o: Client;
beforeEach(async () => { f = new Fixture(); o = await f.owner(); });
afterEach(() => f.close());

/** Checks a relaxed/relaxed rsa-sha256 signature without any code from the sending side. */
function dkimValid(raw: string, publicKey: string): boolean {
  const cut = raw.indexOf("\r\n\r\n");
  const headers = raw.slice(0, cut).split(/\r\n(?![ \t])/).map((h) => ({ name: h.slice(0, h.indexOf(":")).toLowerCase().trim(), value: h.slice(h.indexOf(":") + 1).replace(/\r\n/g, "").replace(/[ \t]+/g, " ").trim() }));
  const body = raw.slice(cut + 4).split("\r\n").map((l) => l.replace(/[ \t]+/g, " ").replace(/ $/, "")).join("\r\n").replace(/(\r\n)*$/, "\r\n");
  const sig = headers.find((h) => h.name === "dkim-signature")!.value;
  const tags = Object.fromEntries(sig.split(";").map((t) => t.trim()).filter(Boolean).map((t) => [t.slice(0, t.indexOf("=")).trim(), t.slice(t.indexOf("=") + 1).replace(/\s/g, "")]));
  if (createHash("sha256").update(body, "latin1").digest("base64") !== tags["bh"]) return false;
  const signed = tags["h"]!.toLowerCase().split(":").map((n) => headers.findLast((h) => h.name === n)).filter((h) => h !== undefined).map((h) => `${h.name}:${h.value}\r\n`).join("");
  const own = `dkim-signature:${sig.replace(/(\bb=)[^;]*/, "$1").trimEnd()}`;
  return verify("sha256", Buffer.from(signed + own, "latin1"), createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" }), Buffer.from(tags["b"]!, "base64"));
}

describe("the message on the wire", () => {
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const relay = (port: number) => ({ host: "127.0.0.1", port, username: null, password: null, domain: "send.example.jp", dkim: { selector: "s1", privateKeyPem: keys.privateKey.export({ type: "pkcs8", format: "pem" }) as string } });
  const publicKey = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64");
  test("is DKIM-signed, and a sender name cannot add headers", async () => {
    const smtp = startCaptureSmtp();
    try {
      const out = await sendWith({ ...smtpOptions(relay(smtp.port)), requireTls: false }, "send.example.jp", { fromName: "株式会社\r\nBcc: evil@example.com", to: "a@example.com", ...renderMail("test", { code: "123456" }) });
      expect(out).toEqual({ ok: true, response: "accepted" });
      const raw = Buffer.from(smtp.messages[0]!).toString("latin1");
      expect(raw).not.toMatch(/^Bcc:/im);
      expect(dkimValid(raw, publicKey)).toBe(true);
      expect(dkimValid(raw.replace("a@example.com", "b@example.com"), publicKey)).toBe(false);
    } finally {
      smtp.stop();
    }
  });
  test("a relay without TLS gets nothing", async () => {
    const smtp = startCaptureSmtp();
    try {
      expect((await smtpTransport({ ...relay(smtp.port), username: "u", password: "p" }, { fromName: "x", to: "a@example.com", subject: "s", text: "t" })).ok).toBe(false);
      expect(smtp.messages).toEqual([]);
    } finally {
      smtp.stop();
    }
  });
});

describe("settings", () => {
  const put = (over = {}) => o.call("PUT", "/api/mail", { host: "relay.example", port: 587, username: "u", password: "relay-password", domain: "send.example.jp", spfInclude: null, ...over });
  test("sending starts only after the test number comes back, and any change stops it", async () => {
    expect((await put({ port: 25 })).body.error).toBe("INVALID_PORT");
    await put();
    expect((await o.call("POST", "/api/mail/enable", { enabled: true, code: "000000", consent: "yes" })).body.error).toBe("MAIL_TEST_FAILED");
    await f.enableMail(o, "/api/mail");
    expect(f.deps.mailer.enabled(o.tenantId)).toBe(true);
    await put({ password: undefined });
    expect(f.deps.mailer.enabled(o.tenantId)).toBe(false);
  });
  test("the password is never returned, is encrypted at rest, and does not follow a changed host", async () => {
    await put();
    const g = await o.call("GET", "/api/mail");
    expect(g.body.settings.passwordSet).toBe(true);
    expect(JSON.stringify(g.body)).not.toContain("relay-password");
    expect(JSON.stringify(f.db.query("SELECT * FROM mail_settings").all())).not.toContain("relay-password");
    expect((await put({ host: "other.example", password: undefined })).body.error).toBe("PASSWORD_REQUIRED");
  });
  test("an own relay that is off does not fall back to the server's", async () => {
    await f.enableMail(o);
    expect(f.deps.mailer.enabled(o.tenantId)).toBe(true);
    await put();
    expect(f.deps.mailer.enabled(o.tenantId)).toBe(false);
    await o.call("DELETE", "/api/mail");
    expect(f.deps.mailer.enabled(o.tenantId)).toBe(true);
  });
  test("members cannot read or change them", async () => {
    const m = await f.join(o, "m@example.com");
    expect((await m.call("GET", "/api/mail")).status).toBe(403);
    expect((await m.call("GET", "/api/operator/mail")).status).toBe(404);
  });
  test("on a shared server an internal relay is refused", async () => {
    const shared = new Fixture({ signup: "open" }, { lookup: async () => ["10.0.0.5"] });
    try {
      const so = await shared.owner();
      expect((await so.call("PUT", "/api/mail", { host: "smtp.internal", port: 587, domain: "a.example", username: null, password: null, spfInclude: null })).body.error).toBe("HOST_NOT_PUBLIC");
    } finally {
      shared.close();
    }
  });
});

test("one member's mail is limited per day", async () => {
  await f.enableMail(o);
  const { scope, me } = await (async () => {
    const { Scope } = await import("../../src/tenants/scope.ts");
    return { scope: new Scope(f.db, o.tenantId), me: (f.db.query("SELECT id FROM members").get() as { id: string }).id };
  })();
  const send = () => f.deps.mailer.send(scope, me, "test", "a@example.com", { code: "1" }).then(() => "OK", (e) => e.code);
  for (let i = 0; i < 200; i++) expect(await send()).toBe("OK");
  expect(await send()).toBe("MAIL_LIMIT");
  f.clock += 86_400_001;
  expect(await send()).toBe("OK");
});
