import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ApiError } from "../../shared/client/api.ts";
import { Api } from "../../shared/client/api.ts";
import { openLink, parseLink, type LinkInfo } from "../../shared/client/receive.ts";
import { sendPackage, type SendContext } from "../../shared/client/send.ts";
import { runAdmin } from "../../src/admin.ts";
import { type Client, file, Fixture, ORIGIN } from "../helpers/fixture.ts";

let f: Fixture;
let o: Client;
beforeEach(async () => { f = new Fixture({ signup: "invite", operatorToken: "operator-token-for-billing-0000", abuseContact: "abuse@host.example" }); o = await f.owner(); });
afterEach(async () => { await f.deps.mailer.settled(); f.close(); });
const code = async (p: Promise<unknown>) => p.then(() => "OK", (e: ApiError) => e.code ?? e.message);

async function secondOrg(): Promise<Client> {
  const { url } = (await o.call("POST", "/api/operator/invites")).body;
  const c = f.client();
  const r = await c.register("/api/auth/signup/options", { token: url.split("#")[1], orgName: "Beta", slug: "beta", email: "b@beta.example", name: "Beta Owner" });
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return c;
}
const limits = { status: "active", maxStorageBytes: null, maxMonthlyTransferBytes: null, maxMonthlyMails: null, maxMembers: null };

describe("operator", () => {
  test("changes need a recent passkey check", async () => {
    const b = await secondOrg();
    f.clock += 6 * 60_000;
    for (const [method, path, body] of [["PUT", `/orgs/${b.tenantId}`, limits], ["POST", "/invites", {}], ["POST", "/reports/x", { action: "close" }], ["POST", "/mail/enable", { enabled: false }]] as const) {
      expect([path, (await o.call(method, `/api/operator${path}`, body)).body.error]).toEqual([path, "REAUTH_REQUIRED"]);
    }
  });
  test("an organization that nobody approved starts with limits; an invited one does not", async () => {
    const maxStorage = (slug: string) => (f.db.query("SELECT max_storage_bytes n FROM tenants WHERE slug = $slug").get({ slug }) as { n: number | null }).n;
    await secondOrg();
    expect(maxStorage("beta")).toBeNull();
    f.deps.config.signup = "open";
    const r = await f.client().register("/api/auth/signup/options", { orgName: "Gamma", slug: "gamma", email: "g@gamma.example", name: "G" });
    expect([r.status, maxStorage("gamma")]).toEqual([200, 5 * 1024 ** 3]);
  });
  test("sees use, not content, and only the operator may look", async () => {
    const b = await secondOrg();
    await b.send({ files: [file("secret-name", "x")], links: [{ label: "to-someone" }] });
    const r = await o.call("GET", "/api/operator/orgs");
    const beta = r.body.orgs.find((x: { slug: string }) => x.slug === "beta");
    expect(beta.storageBytes).toBeGreaterThan(0);
    expect(JSON.stringify(r.body)).not.toMatch(/secret-name|to-someone|b@beta/);
    expect((await b.call("GET", "/api/operator/orgs")).status).toBe(404);
    const token = (t: string) => f.client().call("GET", "/api/operator/orgs", undefined, { authorization: `Bearer ${t}` });
    expect((await token("operator-token-for-billing-0000")).status).toBe(200);
    expect((await token("wrong")).status).toBe(401);
  });
  test("limits stop storage, members and transfer", async () => {
    const b = await secondOrg();
    const s = await b.send({ links: [{}] });
    const set = (over: object) => o.call("PUT", `/api/operator/orgs/${b.tenantId}`, { ...limits, ...over });
    await set({ maxStorageBytes: 1 });
    expect(await code(b.send({ links: [{}] }))).not.toBe("OK");
    await set({ maxMembers: 1 });
    expect(await f.join(b, "x@beta.example").then(() => "OK", () => "refused")).toBe("refused");
    await set({ maxMonthlyTransferBytes: 1 });
    const l = parseLink(s.links[0]!.url);
    const api = f.client().api();
    const p = await openLink(api, l.grantId, l.linkKey, await api.json<LinkInfo>("GET", `/links/${l.grantId}`));
    expect(await code(api.raw("GET", "/downloads/files/0/parts/0", { headers: { authorization: `Bearer ${p.ticket}` } }))).not.toBe("OK");
  });
  test("a suspended organization can neither send, sign in nor deliver; the operator's own cannot be suspended", async () => {
    const b = await secondOrg();
    const s = await b.send({ links: [{}] });
    await o.call("PUT", `/api/operator/orgs/${b.tenantId}`, { ...limits, status: "suspended" });
    expect(await code(b.send({ links: [{}] }))).toBe("ORG_SUSPENDED");
    expect((await b.login("beta")).status).toBe(403);
    expect((await f.client().call("GET", `/api/links/${parseLink(s.links[0]!.url).grantId}`)).body.error).toBe("ORG_SUSPENDED");
    expect((await o.call("PUT", `/api/operator/orgs/${o.tenantId}`, { ...limits, status: "suspended" })).body.error).toBe("OWN_ORG");
  });
});

test("reports need an opened package, count once, and let the operator revoke", async () => {
  await f.enableMail(o);
  const b = await secondOrg();
  const url = (await b.send({ links: [{}] })).links[0]!.url;
  const l = parseLink(url);
  const c = f.client();
  const report = (ticket: string) => c.call("POST", "/api/reports", { reason: "malware", detail: "" }, { authorization: `Bearer ${ticket}` });
  expect((await report("A".repeat(43))).body.error).toBe("TICKET_EXPIRED");
  const p = await openLink(c.api(), l.grantId, l.linkKey, await c.api().json<LinkInfo>("GET", `/links/${l.grantId}`));
  expect((await report(p.ticket)).status).toBe(200);
  expect((await report(p.ticket)).body.error).toBe("ALREADY_REPORTED");
  await f.deps.mailer.settled();
  expect(f.mails.at(-1)!.to).toBe("abuse@host.example");
  // The report outlives the recipient it came from.
  expect((await b.call("DELETE", `/api/packages/${Buffer.from(p.packageId).toString("base64url")}/grants/${l.grantId}`)).status).toBe(200);
  const { reports } = (await o.call("GET", "/api/operator/reports")).body;
  await o.call("POST", `/api/operator/reports/${reports[0].id}`, { action: "revoke" });
  expect(f.db.query("SELECT state FROM packages").get()).toEqual({ state: "revoked" });
});

test("an API token can send and nothing else, and stops when removed", async () => {
  const { token } = (await o.call("POST", "/api/tokens", { name: "nightly" })).body;
  const cli = new Api(ORIGIN, async (u, i) => f.app.request(u, i), { authorization: `Bearer ${token}` });
  const send = async () => sendPackage(cli, await cli.json<SendContext>("GET", "/packages/context"), { files: [file("a", "a")], message: "", expiresInDays: 1, notify: false, links: [{}], enrolls: [], recipients: [], senderPublicKey: o.identity().publicKey }, []);
  expect((await send()).links.length).toBe(1);
  for (const path of ["/packages", "/members", "/tokens", "/mail", "/audit", "/operator/orgs"]) expect([path, await code(cli.json("GET", path))]).toEqual([path, "LOGIN_REQUIRED"]);
  const { tokens } = (await o.call("GET", "/api/tokens")).body;
  expect(JSON.stringify(tokens)).not.toContain(token);
  await o.call("DELETE", `/api/tokens/${tokens[0].id}`);
  expect(await code(send())).toBe("TOKEN_INVALID");
});

test("a sole owner who lost the passkey gets back in through the server's command", async () => {
  const url = runAdmin(f.db, ORIGIN, ["owner-invite", "acme", "owner@example.com"], f.clock);
  const c = f.client();
  expect((await c.register("/api/auth/invite/options", { token: url.split("#")[1], name: "Owner" })).status).toBe(200);
  expect((await o.call("GET", "/api/members")).status).toBe(401);
  expect((await c.call("GET", "/api/members")).body.members.length).toBe(1);
  expect(() => runAdmin(f.db, ORIGIN, ["owner-invite", "nobody", "a@example.com"], f.clock)).toThrow();
});
