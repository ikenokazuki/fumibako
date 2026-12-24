import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { Hono } from "hono";
import { AppError, notFound } from "../../errors.ts";
import { hashToken, sameHash } from "../../ids.ts";
import { authenticationOptions, takeChallenge, verifyAuthentication, type StoredPasskey } from "../../auth/webauthn.ts";
import { assertDeliverable, countUsage, readPart, getPackage, openGrant, type GrantRow, type PackageRow } from "../../packages/store.ts";
import { Scope } from "../../tenants/scope.ts";
import { tenantById, type Tenant } from "../../tenants/store.ts";
import { body, bytes, clientIp, obj, RateLimiter, str, type Deps, type Env } from "../context.ts";
import { b64 } from "./packages.ts";

const FAILURES = { max: 10, windowMs: 15 * 60_000 };

/** The grant id in the URL finds the organization; everything after that goes through its Scope. */
export function findGrant(deps: Deps, id: string, kinds: GrantRow["kind"][]): { s: Scope; tenant: Tenant; grant: GrantRow } {
  const row = deps.db.query("SELECT tenant_id FROM grants WHERE id = $id").get({ id }) as { tenant_id: string } | null;
  const tenant = row && tenantById(deps.db, row.tenant_id);
  if (!tenant) throw notFound();
  const s = new Scope(deps.db, tenant.id);
  const grant = s.get<GrantRow>("SELECT * FROM grants WHERE id = $id AND tenant_id = $t", { id })!;
  if (!kinds.includes(grant.kind)) throw notFound();
  if (tenant.status !== "active") throw new AppError(403, "ORG_SUSPENDED");
  return { s, tenant, grant };
}

/** Checks the proof derived from the link key. Wrong proofs are limited per link, so a passphrase cannot be guessed. */
export function linkProof(limiter: RateLimiter, grant: GrantRow, authToken: Uint8Array, now: number): void {
  if (limiter.blocked(grant.id, now)) throw new AppError(429, "TOO_MANY_REQUESTS");
  if (!grant.auth_hash || !sameHash(hashToken(authToken), grant.auth_hash)) {
    limiter.hit(grant.id, now);
    throw new AppError(404, "LINK_KEY_WRONG");
  }
}
/** Tells the sender, if they asked for it. */
export function notifyOpened(deps: Deps, s: Scope, p: PackageRow, target: string): void {
  if (!p.notify || !deps.mailer.enabled(s.tenantId)) return;
  const m = s.get<{ email: string }>("SELECT email FROM members WHERE id = $id AND tenant_id = $t AND status = 'active'", { id: p.member_id });
  if (m) deps.mailer.sendLater(s, p.member_id, "received", m.email, { target, at: deps.now(), url: `${deps.config.origin}/sent/${p.id}` }, p.id);
}
export const newProofLimiter = () => new RateLimiter(FAILURES.max, FAILURES.windowMs);

export function linkRoutes(deps: Deps, proofs: RateLimiter): Hono<Env> {
  const { now } = deps;
  const app = new Hono<Env>();
  // Each opening adds to the records.
  const openings = new RateLimiter(1000, 3600_000);

  /** Changes nothing: mail scanners open links before people do. */
  app.get("/links/:id", (c) => {
    const { s, tenant, grant } = findGrant(deps, c.req.param("id"), ["link", "enroll"]);
    const p = getPackage(s, grant.package_id);
    assertDeliverable(p, now());
    if (grant.max_opens !== null && grant.opens >= grant.max_opens) throw new AppError(410, "LINK_USED_UP");
    const sender = s.get<{ name: string }>("SELECT name FROM members WHERE id = $id AND tenant_id = $t", { id: p.member_id })!;
    return c.json({
      kind: grant.kind, tenantId: tenant.id, packageId: p.id, orgName: tenant.name, senderName: sender.name, audited: p.audited === 1, expiresAt: p.expires_at, size: p.size, salt: b64(grant.salt), enrolled: grant.state === "used", limited: grant.max_opens !== null,
    });
  });

  app.post("/links/:id/open", async (c) => {
    const { authToken } = await body(c, { authToken: bytes(32) });
    const { s, grant } = findGrant(deps, c.req.param("id"), ["link"]);
    assertDeliverable(getPackage(s, grant.package_id), now());
    linkProof(proofs, grant, authToken, now());
    openings.hit(grant.id, now());
    const o = openGrant(s, grant, grant.label ?? "link", now());
    if (o.first) notifyOpened(deps, s, o.package, grant.label ?? "link");
    return c.json({ packageId: o.package.id, manifest: b64(o.package.manifest), wrapped: b64(grant.wrapped), ticket: o.ticket });
  });

  /** The ticket travels in a header, not in the URL, so it stays out of access logs. */
  app.get("/downloads/files/:idx/parts/:part", async (c) => {
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(c.req.header("authorization") ?? "")?.[1];
    const row = token && (deps.db.query("SELECT tenant_id, package_id, expires_at FROM tickets WHERE token_hash = $hash").get({ hash: hashToken(token) }) as { tenant_id: string; package_id: string; expires_at: number } | null);
    if (!row) throw new AppError(410, "TICKET_EXPIRED");
    const s = new Scope(deps.db, row.tenant_id);
    if (tenantById(deps.db, row.tenant_id)!.status !== "active") throw new AppError(403, "ORG_SUSPENDED");
    assertDeliverable(getPackage(s, row.package_id), now());
    if (row.expires_at <= now()) throw new AppError(410, "TICKET_EXPIRED");
    const f = await readPart(s, deps.blobs, row.package_id, Number(c.req.param("idx")), Number(c.req.param("part")));
    countUsage(s, "transfer_bytes", f.size, now());
    return new Response(f.stream, { headers: { "content-type": "application/octet-stream", "content-length": String(f.size) } });
  });

  const ipLimiter = new RateLimiter(60, 60_000);
  /** Registered recipients open a package with their passkey alone. */
  app.post("/receive/:packageId/options", async (c) => {
    ipLimiter.hit(clientIp(c, deps.config.trustedProxies), now());
    const packageId = c.req.param("packageId");
    const row = deps.db.query("SELECT tenant_id FROM packages WHERE id = $packageId").get({ packageId }) as { tenant_id: string } | null;
    const tenant = row && tenantById(deps.db, row.tenant_id);
    if (!tenant) throw notFound();
    if (tenant.status !== "active") throw new AppError(403, "ORG_SUSPENDED");
    const p = getPackage(new Scope(deps.db, tenant.id), packageId);
    assertDeliverable(p, now());
    return c.json({ ...(await authenticationOptions(deps.db, deps.config, now(), { tenantId: tenant.id, flow: "receive", data: { packageId } })), orgName: tenant.name, audited: p.audited === 1, expiresAt: p.expires_at });
  });
  app.post("/receive/verify", async (c) => {
    const b = await body(c, { challengeId: str(64), response: obj<AuthenticationResponseJSON> });
    const ch = takeChallenge<{ packageId: string }>(deps.db, b.challengeId, "receive", now());
    const s = new Scope(deps.db, ch.tenantId);
    // Looked up by credential, not by row: early registrations may share one passkey between two addresses.
    const cid = String(b.response.id);
    const row = s.get<StoredPasskey>("SELECT * FROM passkeys WHERE tenant_id = $t AND recipient_id IS NOT NULL AND credential_id = $cid ORDER BY counter DESC LIMIT 1", { cid });
    if (!row) throw new AppError(401, "PASSKEY_UNKNOWN");
    const counter = await verifyAuthentication(deps.config, ch.challenge, b.response, row);
    s.run("UPDATE passkeys SET counter = $counter WHERE tenant_id = $t AND recipient_id IS NOT NULL AND credential_id = $cid", { counter, cid });
    const grant = s.get<GrantRow>(
      `SELECT * FROM grants WHERE tenant_id = $t AND package_id = $packageId AND kind = 'recipient'
         AND recipient_id IN (SELECT recipient_id FROM passkeys WHERE tenant_id = $t AND credential_id = $cid) ORDER BY state, created_at DESC LIMIT 1`, { packageId: ch.data.packageId, cid });
    if (!grant) throw new AppError(403, "NOT_FOR_YOU");
    if (grant.state === "used") throw new AppError(410, "KEY_REPLACED");
    const o = openGrant(s, grant, grant.email!, now());
    if (o.first) notifyOpened(deps, s, o.package, grant.email!);
    return c.json({ packageId: o.package.id, manifest: b64(o.package.manifest), wrapped: b64(grant.wrapped), ticket: o.ticket });
  });
  return app;
}
