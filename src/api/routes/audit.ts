import { Hono } from "hono";
import { PUBLIC_KEY_SIZE } from "../../../shared/wrap.ts";
import { recordEvent } from "../../audit/events.ts";
import { AppError, notFound } from "../../errors.ts";
import { newId } from "../../ids.ts";
import { MAX_AUDIT_KEYS } from "../../limits.ts";
import { openGrant, type GrantRow } from "../../packages/store.ts";
import { Scope } from "../../tenants/scope.ts";
import { body, bytes, requireMember, type Deps, type Env } from "../context.ts";
import { b64 } from "./packages.ts";

export function auditRoutes(deps: Deps): Hono<Env> {
  const { db, now } = deps;
  const app = new Hono<Env>();

  app.get("/", requireMember(deps, { owner: true }), (c) => {
    const s = c.get("scope");
    return c.json({
      keys: s.all<{ id: string; public_key: Uint8Array; name: string; mine: number; created_at: number }>(
        "SELECT a.id, a.public_key, m.name, a.member_id = $me AS mine, a.created_at FROM audit_keys a JOIN members m ON m.id = a.member_id WHERE a.tenant_id = $t AND a.revoked_at IS NULL ORDER BY a.id", { me: c.get("session").member.id })
        .map((k) => ({ id: k.id, owner: k.name, mine: k.mine === 1, publicKey: b64(k.public_key), createdAt: k.created_at })),
      events: s.all("SELECT kind, actor, package_id AS packageId, detail, at FROM events WHERE tenant_id = $t ORDER BY at DESC, id DESC LIMIT 200"),
    });
  });
  /** Turns auditing on with the first key. Only later packages can be opened with it. */
  app.post("/keys", requireMember(deps, { owner: true, recent: true }), async (c) => {
    const { publicKey } = await body(c, { publicKey: bytes(PUBLIC_KEY_SIZE) });
    const s = c.get("scope");
    const m = c.get("session").member;
    s.transaction(() => {
      const keys = s.all<{ member_id: string }>("SELECT member_id FROM audit_keys WHERE tenant_id = $t AND revoked_at IS NULL");
      if (keys.some((k) => k.member_id === m.id)) throw new AppError(409, "AUDIT_KEY_EXISTS");
      if (keys.length >= MAX_AUDIT_KEYS) throw new AppError(409, "AUDIT_KEY_LIMIT");
      s.run("INSERT INTO audit_keys (id, tenant_id, member_id, public_key, created_at) VALUES ($id, $t, $me, $publicKey, $now)", { id: newId(), me: m.id, publicKey, now: now() });
      db.query("UPDATE tenants SET audit_enabled = 1 WHERE id = $id").run({ id: s.tenantId });
      recordEvent(s, { kind: "audit_enabled", actor: m.email }, now());
    });
    return c.json({ ok: true });
  });
  app.delete("/keys/:id", requireMember(deps, { owner: true, recent: true }), (c) => {
    const s = c.get("scope");
    s.transaction(() => {
      if (s.run("UPDATE audit_keys SET revoked_at = $now WHERE id = $id AND tenant_id = $t AND revoked_at IS NULL", { now: now(), id: c.req.param("id") }) !== 1) throw notFound();
      recordEvent(s, { kind: "audit_disabled", actor: c.get("session").member.email }, now());
      afterAuditKeyRevoked(deps, s.tenantId);
    });
    return c.json({ ok: true });
  });
  app.post("/packages/:id/open", requireMember(deps, { owner: true, recent: true }), (c) => {
    const s = c.get("scope");
    const m = c.get("session").member;
    const g = s.get<GrantRow>("SELECT g.* FROM grants g JOIN audit_keys a ON a.id = g.audit_key_id WHERE g.tenant_id = $t AND g.package_id = $id AND g.kind = 'audit' AND a.member_id = $me AND a.revoked_at IS NULL", { id: c.req.param("id"), me: m.id });
    if (!g) throw new AppError(403, "NOT_AUDITABLE");
    const o = openGrant(s, g, m.email, now());
    return c.json({ packageId: o.package.id, manifest: b64(o.package.manifest), wrapped: b64(g.wrapped), ticket: o.ticket });
  });
  return app;
}

/** After any audit key was revoked: its wrapped package keys go, and auditing is on exactly while an active key exists. */
export function afterAuditKeyRevoked(deps: Pick<Deps, "db">, tenantId: string): void {
  new Scope(deps.db, tenantId).run("DELETE FROM grants WHERE tenant_id = $t AND kind = 'audit' AND audit_key_id IN (SELECT id FROM audit_keys WHERE tenant_id = $t AND revoked_at IS NOT NULL)");
  deps.db.query("UPDATE tenants SET audit_enabled = EXISTS (SELECT 1 FROM audit_keys WHERE tenant_id = $tenantId AND revoked_at IS NULL) WHERE id = $tenantId").run({ tenantId });
}
