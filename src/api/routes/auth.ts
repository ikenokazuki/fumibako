import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { Hono } from "hono";
import { PUBLIC_KEY_SIZE } from "../../../shared/wrap.ts";
import { recordEvent } from "../../audit/events.ts";
import { createSession, endMemberSessions, endSession, type Session } from "../../auth/sessions.ts";
import { authenticationOptions, registrationOptions, takeChallenge, verifyAuthentication, verifyRegistration, type StoredPasskey } from "../../auth/webauthn.ts";
import { AppError, notFound } from "../../errors.ts";
import { hashToken, newId, sameHash } from "../../ids.ts";
import { Scope } from "../../tenants/scope.ts";
import { anyTenant, checkSlug, insertTenant, tenantById, tenantBySlug } from "../../tenants/store.ts";
import { body, bytes, clientIp, email, obj, optional, RateLimiter, requireMember, setSessionCookie, str, type Deps, type Env } from "../context.ts";
import { afterAuditKeyRevoked } from "./audit.ts";
import { assertOtherOwner } from "./members.ts";
import { ssoDomains, ssoLogin } from "./sso.ts";

interface RegisterData {
  memberId: string;
  email: string;
  name: string;
  newOrg: { slug: string; name: string; operator: boolean; inviteHash: string | null } | null;
  inviteId: string | null;
  /** Hash naming the finished single sign-on that lets this person join without an invitation. */
  sso: string | null;
}

export function meOf(s: Session) {
  return {
    member: { id: s.member.id, email: s.member.email, name: s.member.name, role: s.member.role, operator: s.member.is_operator === 1 },
    org: { id: s.tenant.id, slug: s.tenant.slug, name: s.tenant.name, auditEnabled: s.tenant.audit_enabled === 1, ssoRequired: s.tenant.sso_required === 1 },
  };
}

export function authRoutes(deps: Deps): Hono<Env> {
  const { db, config, now } = deps;
  const app = new Hono<Env>();
  const limiter = new RateLimiter(30, 60_000);
  app.use("*", async (c, next) => {
    if (c.req.method !== "GET") limiter.hit(clientIp(c, config.trustedProxies), now());
    await next();
  });

  app.get("/status", (c) => c.json({ setupNeeded: !anyTenant(db), signup: config.signup, abuseContact: config.abuseContact }));

  const newOrgOptions = async (b: { orgName: string; slug: string; email: string; name: string }, operator: boolean, inviteHash: string | null) => {
    const slug = checkSlug(b.slug);
    if (tenantBySlug(db, slug)) throw new AppError(409, "SLUG_TAKEN");
    const data: RegisterData = { memberId: newId(), email: b.email, name: b.name, newOrg: { slug, name: b.orgName, operator, inviteHash }, inviteId: null, sso: null };
    return registrationOptions(db, config, now(), { tenantId: newId(), flow: "register", data, userName: b.email, orgName: b.orgName });
  };
  const orgFields = { orgName: str(80), slug: str(40), email, name: str(80) };

  app.post("/setup/options", async (c) => {
    const b = await body(c, { ...orgFields, token: str(100) });
    if (!deps.setupToken || anyTenant(db) || !sameHash(hashToken(b.token), hashToken(deps.setupToken))) throw new AppError(403, "SETUP_TOKEN_INVALID");
    return c.json(await newOrgOptions(b, true, null));
  });

  app.post("/signup/options", async (c) => {
    const b = await body(c, { ...orgFields, token: optional(str(100)) });
    if (config.signup === "closed" || !anyTenant(db)) throw new AppError(403, "SIGNUP_CLOSED");
    let inviteHash: string | null = null;
    if (config.signup === "invite") {
      inviteHash = hashToken(b.token ?? "");
      if (!db.query("SELECT 1 FROM org_invites WHERE token_hash = $inviteHash AND used_at IS NULL AND expires_at > $now").get({ inviteHash, now: now() })) throw new AppError(403, "INVITE_INVALID");
    }
    return c.json(await newOrgOptions(b, false, inviteHash));
  });

  const findInvite = (token: string) =>
    db.query("SELECT i.*, t.name AS org_name FROM invites i JOIN tenants t ON t.id = i.tenant_id WHERE i.token_hash = $hash AND i.used_at IS NULL AND i.expires_at > $now AND t.status = 'active'").get({ hash: hashToken(token), now: now() }) as
      { id: string; tenant_id: string; email: string; role: "owner" | "member"; org_name: string } | null;

  app.post("/invite/check", async (c) => {
    const inv = findInvite((await body(c, { token: str(100) })).token);
    if (!inv) throw new AppError(403, "INVITE_INVALID");
    return c.json({ email: inv.email, orgName: inv.org_name, role: inv.role });
  });
  app.post("/invite/options", async (c) => {
    const b = await body(c, { token: str(100), name: str(80) });
    const inv = findInvite(b.token);
    if (!inv) throw new AppError(403, "INVITE_INVALID");
    if (tenantById(db, inv.tenant_id)!.sso_required && ssoLogin(deps, c, inv.tenant_id)?.email !== inv.email) throw new AppError(403, "SSO_REQUIRED");
    const data: RegisterData = { memberId: newId(), email: inv.email, name: b.name, newOrg: null, inviteId: inv.id, sso: null };
    return c.json(await registrationOptions(db, config, now(), { tenantId: inv.tenant_id, flow: "register", data, userName: inv.email, orgName: inv.org_name }));
  });

  /** Colleagues whose address the identity provider confirmed may join by themselves, if an owner allowed their domain. */
  app.post("/sso/options", async (c) => {
    const { slug } = await body(c, { slug: str(40) });
    const t = tenantBySlug(db, slug);
    const login = t && ssoLogin(deps, c, t.id);
    if (!t || !login) throw new AppError(403, "SSO_REQUIRED");
    const s = new Scope(db, t.id);
    if (!ssoDomains(s).includes(login.email.split("@")[1]!)) throw new AppError(403, "SSO_DOMAIN_NOT_ALLOWED");
    if (s.get("SELECT 1 FROM members WHERE tenant_id = $t AND email = $email", { email: login.email })) throw new AppError(409, "MEMBER_EXISTS");
    const data: RegisterData = { memberId: newId(), email: login.email, name: login.name ?? login.email, newOrg: null, inviteId: null, sso: login.state_hash };
    return c.json(await registrationOptions(db, config, now(), { tenantId: t.id, flow: "register", data, userName: login.email, orgName: t.name }));
  });

  app.post("/register/verify", async (c) => {
    const b = await body(c, { challengeId: str(64), response: obj<RegistrationResponseJSON>, publicKey: bytes(PUBLIC_KEY_SIZE) });
    const ch = takeChallenge<RegisterData>(db, b.challengeId, "register", now());
    const passkey = await verifyRegistration(db, config, ch.challenge, b.response);
    const s = new Scope(db, ch.tenantId);
    const d = ch.data;
    const memberId = s.transaction(() => {
      const at = now();
      let role: "owner" | "member" = "owner";
      if (d.newOrg) {
        if (d.newOrg.operator && anyTenant(db)) throw new AppError(403, "SETUP_TOKEN_INVALID");
        if (d.newOrg.inviteHash && db.query("UPDATE org_invites SET used_at = $at, tenant_id = $id WHERE token_hash = $hash AND used_at IS NULL").run({ at, id: ch.tenantId, hash: d.newOrg.inviteHash }) !== 1) throw new AppError(403, "INVITE_INVALID");
        insertTenant(db, { id: ch.tenantId, slug: d.newOrg.slug, name: d.newOrg.name }, !d.newOrg.operator && !d.newOrg.inviteHash, at);
        recordEvent(s, { kind: "org_created", actor: d.email }, at);
      } else if (d.sso) {
        role = "member";
        if (!s.get("SELECT 1 FROM oidc_logins WHERE state_hash = $sso AND tenant_id = $t AND completed_at IS NOT NULL", { sso: d.sso })) throw new AppError(403, "SSO_REQUIRED");
        if (s.get("SELECT 1 FROM members WHERE tenant_id = $t AND email = $email", { email: d.email })) throw new AppError(409, "MEMBER_EXISTS");
      } else {
        const inv = s.get<{ role: "owner" | "member" }>("UPDATE invites SET used_at = $at WHERE id = $id AND tenant_id = $t AND used_at IS NULL RETURNING role", { at, id: d.inviteId });
        if (!inv) throw new AppError(403, "INVITE_INVALID");
        role = inv.role;
      }
      // Inviting an existing address again replaces a lost passkey: same person, new key, old sessions and pins gone.
      const old = s.get<{ id: string; role: string; status: string }>("SELECT id, role, status FROM members WHERE tenant_id = $t AND email = $email", { email: d.email });
      const id = old?.id ?? d.memberId;
      if (old?.status !== "active") {
        const max = tenantById(db, ch.tenantId)?.max_members;
        const used = s.get<{ n: number }>("SELECT count(*) n FROM members WHERE tenant_id = $t AND status = 'active'")!.n;
        if (max != null && used >= max) throw new AppError(403, "MEMBER_LIMIT");
      } else if (old.role === "owner" && role !== "owner") assertOtherOwner(s, id);
      if (old) {
        s.run("UPDATE members SET name = $name, role = $role, status = 'active', public_key = $key, pins = NULL, pins_version = pins_version + 1 WHERE id = $id AND tenant_id = $t", { name: d.name, role, key: b.publicKey, id });
        s.run("DELETE FROM passkeys WHERE member_id = $id AND tenant_id = $t", { id });
        s.run("DELETE FROM api_tokens WHERE member_id = $id AND tenant_id = $t", { id });
        s.run("UPDATE audit_keys SET revoked_at = $at WHERE member_id = $id AND tenant_id = $t AND revoked_at IS NULL", { at, id });
        endMemberSessions(db, id);
        afterAuditKeyRevoked(deps, s.tenantId);
      } else {
        s.run("INSERT INTO members (id, tenant_id, email, name, role, is_operator, public_key, created_at) VALUES ($id, $t, $email, $name, $role, $op, $key, $at)", {
          id, email: d.email, name: d.name, role, op: d.newOrg?.operator ? 1 : 0, key: b.publicKey, at,
        });
      }
      s.run("INSERT INTO passkeys (id, tenant_id, member_id, credential_id, public_key, counter, transports, created_at) VALUES ($pid, $t, $id, $cid, $cose, $counter, $transports, $at)", {
        pid: newId(), id, cid: passkey.credential_id, cose: passkey.public_key, counter: passkey.counter, transports: passkey.transports, at,
      });
      recordEvent(s, { kind: "member_joined", actor: d.email, detail: { role } }, at);
      return id;
    });
    setSessionCookie(c, config, createSession(db, ch.tenantId, memberId, now()));
    return c.json({ ok: true });
  });

  app.post("/login/options", async (c) => {
    const { slug } = await body(c, { slug: str(40) });
    const t = tenantBySlug(db, slug);
    if (!t) throw notFound();
    return c.json(await authenticationOptions(db, config, now(), { tenantId: t.id, flow: "login" }));
  });
  app.post("/login/verify", async (c) => {
    const b = await body(c, { challengeId: str(64), response: obj<AuthenticationResponseJSON> });
    const ch = takeChallenge(db, b.challengeId, "login", now());
    const t = tenantById(db, ch.tenantId);
    if (!t) throw notFound();
    if (t.status !== "active") throw new AppError(403, "ORG_SUSPENDED");
    const s = new Scope(db, t.id);
    const row = s.get<StoredPasskey & { member_id: string; email: string }>(
      "SELECT p.*, m.email FROM passkeys p JOIN members m ON m.id = p.member_id WHERE p.tenant_id = $t AND p.credential_id = $cid AND m.status = 'active'", { cid: String(b.response.id) });
    if (!row) throw new AppError(401, "PASSKEY_UNKNOWN");
    const counter = await verifyAuthentication(config, ch.challenge, b.response, row);
    if (t.sso_required && ssoLogin(deps, c, t.id)?.email !== row.email) throw new AppError(403, "SSO_REQUIRED");
    s.run("UPDATE passkeys SET counter = $counter WHERE tenant_id = $t AND member_id = $id", { counter, id: row.member_id });
    setSessionCookie(c, config, createSession(db, t.id, row.member_id, now()));
    return c.json({ ok: true });
  });

  app.get("/me", requireMember(deps), (c) => c.json(meOf(c.get("session"))));
  app.post("/logout", requireMember(deps), (c) => {
    endSession(db, c.get("session").tokenHash);
    setSessionCookie(c, config, null);
    return c.json({ ok: true });
  });
  return app;
}
