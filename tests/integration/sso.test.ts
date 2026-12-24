import { afterEach, beforeEach, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { type Client, Fixture } from "../helpers/fixture.ts";

const ISS = "https://idp.example";
const key = generateKeyPairSync("rsa", { modulusLength: 2048 });
let f: Fixture;
let o: Client;
let claims: Record<string, unknown>;
let header: Record<string, unknown>;
let exchanged: URLSearchParams | null;
let nonce = "";
const b64 = (x: unknown) => Buffer.from(JSON.stringify(x)).toString("base64url");
const idp = async (url: string, init?: RequestInit): Promise<Response> => {
  if (url === `${ISS}/.well-known/openid-configuration`) return Response.json({ issuer: ISS, authorization_endpoint: `${ISS}/auth`, token_endpoint: `${ISS}/token`, jwks_uri: `${ISS}/jwks` });
  if (url === `${ISS}/jwks`) return Response.json({ keys: [{ ...key.publicKey.export({ format: "jwk" }), kid: "k1", use: "sig" }] });
  if (url !== `${ISS}/token`) return new Response(null, { status: 404 });
  exchanged = new URLSearchParams(init!.body as string);
  const now = Math.floor(f.clock / 1000);
  const text = `${b64({ alg: "RS256", kid: "k1", ...header })}.${b64({ iss: ISS, aud: "client", nonce, exp: now + 300, iat: now, email: "owner@example.com", email_verified: true, ...claims })}`;
  return Response.json({ id_token: `${text}.${sign("sha256", Buffer.from(text), key.privateKey).toString("base64url")}` });
};
beforeEach(async () => {
  claims = {}; header = {}; exchanged = null;
  f = new Fixture({ signup: "invite" }, { oidcFetch: idp });
  o = await f.owner();
  const r = await o.call("PUT", "/api/sso/settings", { issuer: ISS, clientId: "client", clientSecret: "client-secret", allowedDomains: ["example.com"] });
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
});
afterEach(() => f.close());

async function begin(c: Client): Promise<string> {
  const u = new URL((await c.call("POST", "/api/sso/start", { slug: "acme" })).body.url);
  nonce = u.searchParams.get("nonce")!;
  return u.searchParams.get("state")!;
}
async function sso(c: Client): Promise<string> {
  const state = await begin(c);
  return (await c.call("GET", `/api/sso/callback?code=c&state=${state}`)).res.headers.get("location")!;
}
const requireSso = async () => { await sso(o); return o.call("POST", "/api/sso/required", { required: true }); };

test("requiring SSO needs a working sign-in first; then a passkey alone is not enough", async () => {
  expect((await o.call("POST", "/api/sso/required", { required: true })).body.error).toBe("SSO_NOT_TESTED");
  expect(await sso(o)).toBe("/login/acme?sso=ok");
  expect(exchanged!.get("code_verifier")).toMatch(/^[\w-]{43}$/);
  expect((await o.call("POST", "/api/sso/required", { required: true })).status).toBe(200);
  o.cookie = "";
  expect((await o.login("acme")).body.error).toBe("SSO_REQUIRED");
  await sso(o);
  expect((await o.login("acme")).status).toBe(200);
});
test("signing in as someone else at the provider does not unlock a member's passkey", async () => {
  await requireSso();
  o.cookie = "";
  claims = { email: "other@example.com" };
  await sso(o);
  expect((await o.login("acme")).body.error).toBe("SSO_REQUIRED");
});
test("forged, stale and foreign tokens are refused", async () => {
  const c = f.client();
  const now = Math.floor(f.clock / 1000);
  for (const bad of [{ iss: "https://evil.example" }, { aud: "other" }, { aud: ["client", "other"] }, { nonce: "x" }, { exp: now - 61 }, { iat: now + 120 }]) {
    claims = bad;
    expect([bad, await sso(c)]).toEqual([bad, "/login/acme?sso=failed"]);
  }
  claims = {};
  for (const alg of ["none", "HS256", "constructor"]) {
    header = { alg };
    expect(await sso(c)).toBe("/login/acme?sso=failed");
  }
  header = {};
  claims = { email_verified: false };
  expect(await sso(c)).toBe("/login/acme?sso=unverified");
});
test("an answer works once and only in the browser that asked", async () => {
  const c = f.client();
  const state = await begin(c);
  const url = `/api/sso/callback?code=c&state=${state}`;
  expect((await f.client().call("GET", url)).res.headers.get("location")).toBe("/login?sso=failed");
  expect((await c.call("GET", url)).res.headers.get("location")).toBe("/login/acme?sso=ok");
  expect((await c.call("GET", url)).res.headers.get("location")).toBe("/login?sso=failed");
});
test("a colleague on an allowed domain joins alone; others cannot", async () => {
  const c = f.client();
  claims = { email: "new@example.com", name: "New" };
  await sso(c);
  expect((await c.register("/api/auth/sso/options", { slug: "acme" })).status).toBe(200);
  const x = f.client();
  claims = { email: "x@evil.example" };
  await sso(x);
  expect((await x.register("/api/auth/sso/options", { slug: "acme" })).body.error).toBe("SSO_DOMAIN_NOT_ALLOWED");
  expect((await f.client().register("/api/auth/sso/options", { slug: "acme" })).body.error).toBe("SSO_REQUIRED");
});
