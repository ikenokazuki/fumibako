import { afterAll, beforeAll, expect, test } from "bun:test";
import { toBase64Url } from "../../shared/bytes.ts";
import { type Client, Fixture } from "../helpers/fixture.ts";

let f: Fixture;
let a: Client;
let b: Client;
beforeAll(async () => {
  f = new Fixture({ signup: "invite" });
  a = await f.owner();
  await f.enableMail(a);
  b = f.client();
  const { url } = (await a.call("POST", "/api/operator/invites")).body;
  await b.register("/api/auth/signup/options", { token: url.split("#")[1], orgName: "Beta", slug: "beta", email: "b@beta.example", name: "B" });
});
afterAll(async () => { await f.deps.mailer.settled(); f.close(); });

/** Every route is taken from the program, so a new one cannot be forgotten here. */
test("no route touches another organization's data by id", async () => {
  await a.call("POST", "/api/audit/keys", { publicKey: toBase64Url(a.identity("audit").publicKey) });
  await a.call("POST", "/api/tokens", { name: "a" });
  await a.call("POST", "/api/members/invites", { email: "i@example.com", role: "member" });
  await f.join(a, "m@example.com");
  const sent = await a.send({ links: [{}] });
  const id = (sql: string) => (f.db.query(sql).get({ t: a.tenantId }) as { id: string }).id;
  const ids: Record<string, string> = {
    packages: sent.packageId, grantId: id("SELECT id FROM grants WHERE tenant_id = $t AND kind = 'link'"), members: id("SELECT id FROM members WHERE tenant_id = $t AND role = 'member'"),
    invites: id("SELECT id FROM invites WHERE tenant_id = $t AND used_at IS NULL"), tokens: id("SELECT id FROM api_tokens WHERE tenant_id = $t"), keys: id("SELECT id FROM audit_keys WHERE tenant_id = $t"),
  };
  const box = toBase64Url(new Uint8Array(1193));
  const body = { links: [{ label: null, authHash: toBase64Url(new Uint8Array(32)), wrapped: toBase64Url(new Uint8Array(72)), senderWrapped: box }], enrolls: [], recipients: [], manifest: toBase64Url(new Uint8Array(50)), senderWrapped: box, audit: [] };
  const snapshot = () => JSON.stringify(["packages", "grants", "members", "invites", "api_tokens", "audit_keys"].map((t) => f.db.query(`SELECT * FROM ${t} WHERE tenant_id = $t`).all({ t: a.tenantId })));
  const before = snapshot();
  // These are open to receivers by design, or need the operator.
  const open = /^\/api\/(links|enroll|receive|downloads|operator)\//;
  const routes = [...new Set(f.app.routes.filter((r) => r.path.includes(":") && !open.test(r.path) && r.method !== "ALL").map((r) => `${r.method} ${r.path}`))];
  expect(routes.length).toBeGreaterThan(8);
  for (const r of routes) {
    const [method, path] = r.split(" ") as [string, string];
    const url = path.replace(/([^/]+)\/:(\w+)/g, (_, parent: string, name: string) => `${parent}/${ids[name] ?? ids[parent] ?? "0"}`);
    const res = await b.call(method, url, method === "POST" ? body : undefined, method === "PUT" ? { "content-type": "application/octet-stream" } : {});
    expect([r, res.status >= 400]).toEqual([r, true]);
    expect([r, JSON.stringify(res.body)]).not.toContain(sent.packageId);
  }
  expect(snapshot()).toBe(before);
});
test("every route that is not public asks who is calling", async () => {
  const anonymous = f.client();
  const open = /^\/api\/(health$|auth\/|links\/|enroll\/|receive\/|downloads\/|reports$|sso\/(start|callback))|\*/;
  for (const r of f.app.routes.filter((x) => !open.test(x.path) && x.method !== "ALL")) {
    const res = await anonymous.call(r.method, r.path.replace(/:\w+/g, "x"), r.method === "GET" || r.method === "DELETE" ? undefined : {});
    expect([r.method, r.path, res.status]).toEqual([r.method, r.path, 401]);
  }
});
test("receivers of one organization mean nothing in another", async () => {
  f.db.query("INSERT INTO recipients (id, tenant_id, email, public_key, created_at) VALUES ('ra', $t, 'x@example.net', $k, 1)").run({ t: a.tenantId, k: new Uint8Array(1216) });
  expect((await b.call("POST", "/api/recipients/lookup", { emails: ["x@example.net"] })).body.recipients).toEqual([]);
  expect((await a.call("POST", "/api/recipients/lookup", { emails: ["x@example.net"] })).body.recipients.length).toBe(1);
});
