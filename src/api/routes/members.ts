import { Hono } from "hono";
import { recordEvent } from "../../audit/events.ts";
import { endMemberSessions } from "../../auth/sessions.ts";
import { AppError, notFound } from "../../errors.ts";
import { hashToken, newId, newToken } from "../../ids.ts";
import { body, email, oneOf, requireMember, type Deps, type Env } from "../context.ts";
import { afterAuditKeyRevoked } from "./audit.ts";

const INVITE_TTL = 7 * 24 * 3600_000;

export function memberRoutes(deps: Deps): Hono<Env> {
  const { db, config, now } = deps;
  const app = new Hono<Env>();

  app.get("/", requireMember(deps, { owner: true }), (c) => {
    const s = c.get("scope");
    return c.json({
      members: s.all("SELECT id, email, name, role, status, created_at AS createdAt FROM members WHERE tenant_id = $t ORDER BY created_at"),
      invites: s.all("SELECT id, email, role, expires_at AS expiresAt FROM invites WHERE tenant_id = $t AND used_at IS NULL AND expires_at > $now ORDER BY created_at", { now: now() }),
    });
  });

  app.post("/invites", requireMember(deps, { owner: true, recent: true }), async (c) => {
    const b = await body(c, { email, role: oneOf("owner", "member") });
    const s = c.get("scope");
    const token = newToken();
    s.transaction(() => {
      s.run("DELETE FROM invites WHERE tenant_id = $t AND email = $email AND used_at IS NULL", { email: b.email });
      s.run("INSERT INTO invites (id, tenant_id, email, role, token_hash, expires_at, created_at) VALUES ($id, $t, $email, $role, $hash, $expires, $now)", {
        id: newId(), email: b.email, role: b.role, hash: hashToken(token), expires: now() + INVITE_TTL, now: now(),
      });
      recordEvent(s, { kind: "invite_created", actor: c.get("session").member.email, detail: { email: b.email, role: b.role } }, now());
    });
    // After "#", so the token does not end up in proxy or access logs.
    return c.json({ url: `${config.origin}/join#${token}` });
  });

  app.delete("/invites/:id", requireMember(deps, { owner: true }), (c) => {
    if (c.get("scope").run("DELETE FROM invites WHERE id = $id AND tenant_id = $t AND used_at IS NULL", { id: c.req.param("id") }) !== 1) throw notFound();
    return c.json({ ok: true });
  });

  /** Disables rather than deletes: what the person sent stays on record. Owners can revoke open deliveries. */
  app.delete("/:id", requireMember(deps, { owner: true, recent: true }), (c) => {
    const s = c.get("scope");
    const id = c.req.param("id");
    s.transaction(() => {
      const m = s.get<{ email: string; role: string }>("SELECT email, role FROM members WHERE id = $id AND tenant_id = $t AND status = 'active'", { id });
      if (!m) throw notFound();
      const owners = s.get<{ n: number }>("SELECT count(*) n FROM members WHERE tenant_id = $t AND role = 'owner' AND status = 'active'")!.n;
      if (m.role === "owner" && owners === 1) throw new AppError(409, "LAST_OWNER");
      s.run("UPDATE members SET status = 'disabled' WHERE id = $id AND tenant_id = $t", { id });
      s.run("DELETE FROM api_tokens WHERE member_id = $id AND tenant_id = $t", { id });
      s.run("UPDATE audit_keys SET revoked_at = $now WHERE member_id = $id AND tenant_id = $t AND revoked_at IS NULL", { id, now: now() });
      endMemberSessions(db, id);
      afterAuditKeyRevoked(deps, s.tenantId);
      recordEvent(s, { kind: "member_removed", actor: c.get("session").member.email, detail: { email: m.email } }, now());
    });
    return c.json({ ok: true });
  });
  return app;
}
