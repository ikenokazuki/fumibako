import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { recordEvent } from "../../audit/events.ts";
import { OidcClient, pkceChallenge } from "../../auth/oidc.ts";
import { AppError, notFound } from "../../errors.ts";
import { hashToken, newToken } from "../../ids.ts";
import { openSecret, sealSecret } from "../../secrets.ts";
import { Scope } from "../../tenants/scope.ts";
import { tenantBySlug } from "../../tenants/store.ts";
import { body, bool, clientIp, email, list, RateLimiter, requireMember, str, type Deps, type Env } from "../context.ts";

const COOKIE = "fumibako_sso";
const START_TTL = 10 * 60_000;

interface Settings { issuer: string; client_id: string; client_secret_enc: string; allowed_domains: string }
export interface SsoLogin { state_hash: string; tenant_id: string; email: string; name: string | null }

const settingsOf = (s: Scope) => s.get<Settings>("SELECT * FROM oidc_settings WHERE tenant_id = $t");
const secretPurpose = (tenantId: string) => `oidc-secret|${tenantId}`;

/** The finished SSO sign-in of this browser, if it is still fresh. */
export function ssoLogin(deps: Deps, c: Context, tenantId: string): SsoLogin | null {
  const token = getCookie(c, COOKIE);
  if (!token) return null;
  return deps.db.query("SELECT state_hash, tenant_id, email, name FROM oidc_logins WHERE browser_hash = $hash AND tenant_id = $tenantId AND completed_at IS NOT NULL AND expires_at > $now ORDER BY completed_at DESC LIMIT 1")
    .get({ hash: hashToken(token), tenantId, now: deps.now() }) as SsoLogin | null;
}
export const ssoDomains = (s: Scope): string[] => JSON.parse(settingsOf(s)?.allowed_domains ?? "[]") as string[];

export function ssoRoutes(deps: Deps): Hono<Env> {
  const { db, config, now } = deps;
  const client = new OidcClient(config, deps.lookup, deps.oidcFetch);
  const app = new Hono<Env>();
  const redirectUri = `${config.origin}/api/sso/callback`;
  const limiter = new RateLimiter(20, 60_000);

  app.get("/settings", requireMember(deps, { owner: true }), (c) => {
    const s = settingsOf(c.get("scope"));
    return c.json({ redirectUri, required: c.get("session").tenant.sso_required === 1, settings: s && { issuer: s.issuer, clientId: s.client_id, allowedDomains: JSON.parse(s.allowed_domains) } });
  });
  app.put("/settings", requireMember(deps, { owner: true, recent: true }), async (c) => {
    const domain = (v: unknown) => email(`x@${str(253)(v)}`).slice(2);
    const b = await body(c, { issuer: str(500), clientId: str(300), clientSecret: str(500), allowedDomains: list(domain, 20) });
    await client.discover(b.issuer);
    const s = c.get("scope");
    s.run("INSERT OR REPLACE INTO oidc_settings (tenant_id, issuer, client_id, client_secret_enc, allowed_domains) VALUES ($t, $issuer, $clientId, $secret, $domains)", {
      issuer: b.issuer, clientId: b.clientId, secret: sealSecret(config.masterKey, secretPurpose(s.tenantId), b.clientSecret), domains: JSON.stringify(b.allowedDomains),
    });
    // The new provider has proven nothing yet, so it must not be able to lock everyone out.
    db.query("UPDATE tenants SET sso_required = 0 WHERE id = $id").run({ id: s.tenantId });
    s.run("DELETE FROM oidc_logins WHERE tenant_id = $t");
    recordEvent(s, { kind: "sso_changed", actor: c.get("session").member.email }, now());
    return c.json({ ok: true });
  });
  app.delete("/settings", requireMember(deps, { owner: true, recent: true }), (c) => {
    const s = c.get("scope");
    db.query("UPDATE tenants SET sso_required = 0 WHERE id = $id").run({ id: s.tenantId });
    s.run("DELETE FROM oidc_logins WHERE tenant_id = $t");
    if (s.run("DELETE FROM oidc_settings WHERE tenant_id = $t") !== 1) throw notFound();
    recordEvent(s, { kind: "sso_changed", actor: c.get("session").member.email }, now());
    return c.json({ ok: true });
  });
  app.post("/required", requireMember(deps, { owner: true, recent: true }), async (c) => {
    const { required } = await body(c, { required: bool });
    const s = c.get("scope");
    const { member } = c.get("session");
    if (required && ssoLogin(deps, c, s.tenantId)?.email !== member.email) throw new AppError(409, "SSO_NOT_TESTED");
    db.query("UPDATE tenants SET sso_required = $on WHERE id = $id").run({ on: required ? 1 : 0, id: s.tenantId });
    // Everyone else signs in again, now through the provider.
    if (required) s.run("DELETE FROM sessions WHERE tenant_id = $t AND token_hash <> $mine", { mine: c.get("session").tokenHash });
    recordEvent(s, { kind: "sso_changed", actor: member.email, detail: { required: required ? 1 : 0 } }, now());
    return c.json({ ok: true });
  });

  app.post("/start", async (c) => {
    limiter.hit(clientIp(c, config.trustedProxies), now());
    const { slug } = await body(c, { slug: str(40) });
    const t = tenantBySlug(db, slug);
    const s = t && new Scope(db, t.id);
    const set = s && settingsOf(s);
    if (!s || !set) throw new AppError(404, "SSO_NOT_CONFIGURED");
    const d = await client.discover(set.issuer);
    const [state, nonce, verifier, browser] = [newToken(), newToken(), newToken(), newToken()];
    db.query("DELETE FROM oidc_logins WHERE expires_at < $now").run({ now: now() });
    s.run("INSERT INTO oidc_logins (state_hash, tenant_id, browser_hash, nonce, verifier, expires_at) VALUES ($state, $t, $browser, $nonce, $verifier, $expires)", {
      state: hashToken(state), browser: hashToken(browser), nonce, verifier, expires: now() + START_TTL,
    });
    // Lax, because the provider sends the browser back from another site.
    setCookie(c, COOKIE, browser, { path: "/api", httpOnly: true, secure: config.secureCookies, sameSite: "Lax", maxAge: START_TTL / 1000 });
    const url = new URL(d.authorization_endpoint);
    for (const [k, v] of Object.entries({ response_type: "code", client_id: set.client_id, redirect_uri: redirectUri, scope: "openid email profile", state, nonce, code_challenge: pkceChallenge(verifier), code_challenge_method: "S256" })) url.searchParams.set(k, v);
    return c.json({ url: url.href });
  });

  app.get("/callback", async (c) => {
    const back = (slug: string, result: string) => c.redirect(`/login/${slug}?sso=${result}`, 303);
    const browser = getCookie(c, COOKIE);
    // Taken once: a replayed or foreign answer finds nothing.
    const row = db.query("UPDATE oidc_logins SET browser_hash = '' WHERE state_hash = $state AND browser_hash = $browser AND completed_at IS NULL AND expires_at > $now RETURNING tenant_id, nonce, verifier")
      .get({ state: hashToken(c.req.query("state") ?? ""), browser: hashToken(browser ?? ""), now: now() }) as { tenant_id: string; nonce: string; verifier: string } | null;
    if (!browser || !row) return c.redirect("/login?sso=failed", 303);
    const s = new Scope(db, row.tenant_id);
    const slug = (db.query("SELECT slug FROM tenants WHERE id = $id").get({ id: row.tenant_id }) as { slug: string }).slug;
    const set = settingsOf(s);
    const code = c.req.query("code");
    if (!set || !code) return back(slug, "failed");
    try {
      const who = await client.exchange(await client.discover(set.issuer), {
        clientId: set.client_id, clientSecret: openSecret(config.masterKey, secretPurpose(s.tenantId), set.client_secret_enc), code, redirectUri, verifier: row.verifier, nonce: row.nonce,
      }, now());
      s.run("UPDATE oidc_logins SET browser_hash = $browser, email = $email, name = $name, completed_at = $now, verifier = '', nonce = '' WHERE state_hash = $state AND tenant_id = $t", {
        browser: hashToken(browser), email: email(who.email), name: who.name, now: now(), state: hashToken(c.req.query("state")!),
      });
      return back(slug, "ok");
    } catch (e) {
      return back(slug, e instanceof AppError && e.code === "SSO_EMAIL_UNVERIFIED" ? "unverified" : "failed");
    }
  });
  return app;
}
