import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { toBase64Url } from "../../shared/bytes.ts";
import { Scope } from "../../src/tenants/scope.ts";
import { Fixture, ORIGIN } from "../helpers/fixture.ts";

let f: Fixture;
beforeEach(() => { f = new Fixture(); });
afterEach(() => f.close());

describe("setup and sign-in", () => {
  test("the setup token works once, and the first owner is the operator", async () => {
    const bad = await f.client().register("/api/auth/setup/options", { token: "wrong", orgName: "A", slug: "acme", email: "a@example.com", name: "A" });
    expect([bad.status, bad.body.error]).toEqual([403, "SETUP_TOKEN_INVALID"]);
    const o = await f.owner();
    expect((await o.call("GET", "/api/auth/me")).body).toMatchObject({ member: { role: "owner", operator: true }, org: { slug: "acme" } });
    const again = await f.client().register("/api/auth/setup/options", { token: "setup-token", orgName: "B", slug: "other", email: "b@example.com", name: "B" });
    expect(again.status).toBe(403);
  });
  test("sign out, sign in, idle timeout", async () => {
    const o = await f.owner();
    await o.call("POST", "/api/auth/logout");
    expect((await o.call("GET", "/api/auth/me")).status).toBe(401);
    expect((await o.login("acme")).status).toBe(200);
    expect((await o.call("GET", "/api/auth/me")).status).toBe(200);
    f.clock += 9 * 3600_000;
    expect((await o.call("GET", "/api/auth/me")).status).toBe(401);
  });
  test("a PRF output or a passkey without PRF is refused", async () => {
    const c = f.client();
    await c.auth.init();
    for (const [prf, code] of [[{ results: { first: "x" } }, "PRF_OUTPUT_SENT"], [{ enabled: false }, "PRF_UNAVAILABLE"]] as const) {
      const o = await c.call("POST", "/api/auth/setup/options", { token: "setup-token", orgName: "A", slug: "acme", email: "a@example.com", name: "A" });
      const response = { ...(await c.auth.register(o.body.options.challenge, ORIGIN, "localhost")), clientExtensionResults: { prf } };
      const r = await c.call("POST", "/api/auth/register/verify", { challengeId: o.body.challengeId, response, publicKey: toBase64Url(new Uint8Array(1216)) });
      expect([r.status, r.body.error]).toEqual([400, code]);
    }
    expect((await c.call("GET", "/api/auth/status")).body.setupNeeded).toBe(true);
  });
  test("a challenge is single use, and a passkey for another site is refused", async () => {
    const o = await f.owner();
    const ch = (await o.call("POST", "/api/auth/login/options", { slug: "acme" })).body;
    const wrong = await o.auth.authenticate(ch.options.challenge, "https://evil.example", "localhost");
    expect((await o.call("POST", "/api/auth/login/verify", { challengeId: ch.challengeId, response: wrong })).status).toBe(401);
    const right = await o.auth.authenticate(ch.options.challenge, ORIGIN, "localhost");
    expect((await o.call("POST", "/api/auth/login/verify", { challengeId: ch.challengeId, response: right })).body.error).toBe("CHALLENGE_EXPIRED");
  });
  test("requests from another origin are refused, with and without Origin", async () => {
    const o = await f.owner();
    expect((await o.call("POST", "/api/auth/logout", undefined, { origin: "https://evil.example" })).body.error).toBe("BAD_ORIGIN");
    const res = await f.app.request(`${ORIGIN}/api/auth/logout`, { method: "POST", headers: { cookie: o.cookie } });
    expect(res.status).toBe(403);
  });
  test("a large body is refused before anyone reads it", async () => {
    const r = await f.client().call("POST", "/api/links/x/open", { authToken: "x".repeat(100_000) });
    expect([r.status, r.body.error]).toEqual([413, "BODY_TOO_LARGE"]);
  });
  test("security headers", async () => {
    const r = await f.client().call("GET", "/api/health");
    expect(r.body).toEqual({ ok: true });
    expect(r.res.headers.get("content-security-policy")).toContain("script-src 'self';");
    expect(r.res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("members", () => {
  test("an invitation works once and expires after 7 days", async () => {
    const o = await f.owner();
    const inv = async () => (await o.call("POST", "/api/members/invites", { email: "m@example.com", role: "member" })).body.url.split("#")[1];
    const t = await inv();
    expect((await f.client().register("/api/auth/invite/options", { token: t, name: "M" })).status).toBe(200);
    expect((await f.client().register("/api/auth/invite/options", { token: t, name: "M" })).body.error).toBe("INVITE_INVALID");
    const late = await inv();
    f.clock += 7 * 24 * 3600_000 + 1;
    expect((await f.client().register("/api/auth/invite/options", { token: late, name: "M" })).body.error).toBe("INVITE_INVALID");
  });
  test("members cannot do what owners do", async () => {
    const o = await f.owner();
    const m = await f.join(o, "m@example.com");
    expect((await m.call("GET", "/api/members")).status).toBe(403);
    expect((await m.call("POST", "/api/members/invites", { email: "x@example.com", role: "owner" })).status).toBe(403);
  });
  test("the last owner stays; a removed member is signed out", async () => {
    const o = await f.owner();
    const me = (await o.call("GET", "/api/auth/me")).body.member.id;
    expect((await o.call("DELETE", `/api/members/${me}`)).body.error).toBe("LAST_OWNER");
    const m = await f.join(o, "m@example.com");
    const id = (await m.call("GET", "/api/auth/me")).body.member.id;
    expect((await o.call("DELETE", `/api/members/${id}`)).status).toBe(200);
    expect((await m.call("GET", "/api/auth/me")).status).toBe(401);
    expect((await m.login("acme")).body.error).toBe("PASSKEY_UNKNOWN");
  });
  test("inviting an existing member again replaces the lost passkey", async () => {
    const o = await f.owner();
    const m = await f.join(o, "m@example.com");
    const m2 = await f.join(o, "m@example.com");
    expect((await m.call("GET", "/api/auth/me")).status).toBe(401);
    expect((await m.login("acme")).status).toBe(401);
    expect((await m2.login("acme")).status).toBe(200);
  });
  test("an invitation cannot leave an organization without an owner, bring back a removed member or pass the limit", async () => {
    const o = await f.owner();
    const invite = (email: string, role: string, by = o) => by.call("POST", "/api/members/invites", { email, role });
    expect((await invite("owner@example.com", "member")).body.error).toBe("LAST_OWNER");
    const second = await f.join(o, "o2@example.com", "owner");
    expect((await invite("owner@example.com", "member", second)).body.error).toBe("OPERATOR_ONLY");
    await f.join(o, "m@example.com");
    const token = (await invite("m@example.com", "member")).body.url.split("#")[1];
    const { members } = (await o.call("GET", "/api/members")).body;
    await o.call("DELETE", `/api/members/${members.find((m: { email: string }) => m.email === "m@example.com").id}`);
    expect((await f.client().register("/api/auth/invite/options", { token, name: "M" })).body.error).toBe("INVITE_INVALID");
    const later = (await invite("m@example.com", "member")).body.url.split("#")[1];
    f.db.query("UPDATE tenants SET max_members = 2").run();
    expect((await f.client().register("/api/auth/invite/options", { token: later, name: "M" })).body.error).toBe("MEMBER_LIMIT");
  });
  test("adding people needs a recent passkey check", async () => {
    const o = await f.owner();
    f.clock += 6 * 60_000;
    expect((await o.call("POST", "/api/members/invites", { email: "x@example.com", role: "member" })).body.error).toBe("REAUTH_REQUIRED");
  });
});

test("every table carries the organization, and Scope refuses a query without it", () => {
  const without = (f.db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[])
    .filter(({ name }) => !(f.db.query(`PRAGMA table_info(${name})`).all() as { name: string; notnull: number; pk: number }[]).some((c) => c.name === "tenant_id" && (c.notnull || c.pk)))
    .map((t) => t.name).sort();
  expect(without).toEqual(["schema_migrations", "tenants"]);
  expect(() => new Scope(f.db, "x").all("SELECT * FROM members")).toThrow("without an organization");
});
