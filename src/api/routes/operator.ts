import { Hono, type MiddlewareHandler } from "hono";
import { recordEvent } from "../../audit/events.ts";
import { AppError, notFound } from "../../errors.ts";
import { hashToken, newId, newToken, sameHash } from "../../ids.ts";
import { DAY } from "../../limits.ts";
import { revokePackage } from "../../packages/store.ts";
import { Scope } from "../../tenants/scope.ts";
import { tenantById } from "../../tenants/store.ts";
import { body, int, oneOf, optional, requireMember, str, type Deps, type Env } from "../context.ts";

/** Runs the server for all organizations: status, limits and use. No route here returns keys, manifests or recipients. */
export function operatorRoutes(deps: Deps): Hono<Env> {
  const { db, config, now } = deps;
  const app = new Hono<Env>();
  const operator = requireMember(deps, { operator: true });
  const recent = requireMember(deps, { operator: true, recent: true });
  const operatorOrToken: MiddlewareHandler<Env> = async (c, next) => {
    const token = /^Bearer (.+)$/.exec(c.req.header("authorization") ?? "")?.[1];
    if (token && config.operatorToken && sameHash(hashToken(token), hashToken(config.operatorToken))) return next();
    return operator(c, next);
  };

  app.get("/orgs", operatorOrToken, (c) => {
    const month = c.req.query("month") ?? new Date(now()).toISOString().slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) throw new AppError(400, "INVALID_MONTH");
    return c.json({
      month,
      orgs: db.query(
        `SELECT t.id, t.slug, t.name, t.status, t.created_at AS createdAt, t.max_storage_bytes AS maxStorageBytes, t.max_monthly_transfer_bytes AS maxMonthlyTransferBytes,
           t.max_monthly_mails AS maxMonthlyMails, t.max_members AS maxMembers, coalesce(u.transfer_bytes, 0) AS transferBytes, coalesce(u.mails, 0) AS mails,
           (SELECT count(*) FROM members m WHERE m.tenant_id = t.id AND m.status = 'active') AS members,
           (SELECT coalesce(sum(size), 0) FROM packages p WHERE p.tenant_id = t.id AND p.blobs_deleted_at IS NULL) AS storageBytes
         FROM tenants t LEFT JOIN usage_monthly u ON u.tenant_id = t.id AND u.month = $month ORDER BY t.created_at`).all({ month }),
    });
  });
  const limit = optional(int(0, Number.MAX_SAFE_INTEGER));
  app.put("/orgs/:id", recent, async (c) => {
    const b = await body(c, { status: oneOf("active", "suspended"), maxStorageBytes: limit, maxMonthlyTransferBytes: limit, maxMonthlyMails: limit, maxMembers: limit });
    const id = c.req.param("id");
    if (b.status === "suspended" && id === c.get("session").tenant.id) throw new AppError(409, "OWN_ORG");
    if (db.query("UPDATE tenants SET status = $status, max_storage_bytes = $maxStorageBytes, max_monthly_transfer_bytes = $maxMonthlyTransferBytes, max_monthly_mails = $maxMonthlyMails, max_members = $maxMembers WHERE id = $id").run({ ...b, id }) !== 1) throw notFound();
    return c.json({ ok: true });
  });
  app.post("/invites", recent, (c) => {
    const token = newToken();
    db.query("INSERT INTO org_invites (token_hash, tenant_id, expires_at) VALUES ($hash, '', $expires)").run({ hash: hashToken(token), expires: now() + 7 * DAY });
    return c.json({ url: `${config.origin}/signup#${token}` });
  });
  app.get("/reports", operator, (c) => c.json({
    reports: db.query("SELECT r.id, r.reason, r.detail, r.state, r.created_at AS createdAt, r.package_id AS packageId, t.id AS orgId, t.name AS orgName FROM reports r JOIN tenants t ON t.id = r.tenant_id ORDER BY r.state DESC, r.created_at DESC LIMIT 200").all(),
  }));
  app.post("/reports/:id", recent, async (c) => {
    const { action } = await body(c, { action: oneOf("close", "revoke", "suspend") });
    const r = db.query("SELECT tenant_id, package_id FROM reports WHERE id = $id").get({ id: c.req.param("id") }) as { tenant_id: string; package_id: string } | null;
    if (!r) throw notFound();
    if (action === "suspend") {
      if (r.tenant_id === c.get("session").tenant.id) throw new AppError(409, "OWN_ORG");
      db.query("UPDATE tenants SET status = 'suspended' WHERE id = $id").run({ id: r.tenant_id });
    }
    if (action === "revoke") revokePackage(new Scope(db, r.tenant_id), "operator", r.package_id, now());
    db.query("UPDATE reports SET state = 'closed' WHERE id = $id").run({ id: c.req.param("id") });
    return c.json({ ok: true });
  });
  return app;
}

/** Only someone who opened a package can report it, once per delivery. The client sends no key and no file. */
export function reportRoutes(deps: Deps): Hono<Env> {
  const { db, config, now, mailer } = deps;
  const app = new Hono<Env>();
  app.post("/", async (c) => {
    const b = await body(c, { reason: oneOf("malware", "illegal", "harassment", "other"), detail: (v) => (v === "" ? "" : str(1000)(v)) });
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
    const t = db.query("SELECT tenant_id, package_id, grant_id FROM tickets WHERE token_hash = $hash AND expires_at > $now").get({ hash: hashToken(token), now: now() }) as { tenant_id: string; package_id: string; grant_id: string } | null;
    if (!t) throw new AppError(410, "TICKET_EXPIRED");
    const s = new Scope(db, t.tenant_id);
    if (s.run("INSERT OR IGNORE INTO reports (id, tenant_id, package_id, grant_id, reason, detail, created_at) VALUES ($id, $t, $packageId, $grantId, $reason, $detail, $now)", { id: newId(), packageId: t.package_id, grantId: t.grant_id, ...b, now: now() }) !== 1) throw new AppError(409, "ALREADY_REPORTED");
    recordEvent(s, { kind: "package_reported", actor: "recipient", packageId: t.package_id }, now());
    const op = db.query("SELECT id, tenant_id FROM members WHERE is_operator = 1 AND status = 'active' LIMIT 1").get() as { id: string; tenant_id: string } | null;
    if (config.abuseContact && op) mailer.sendLater(new Scope(db, op.tenant_id), op.id, "report", config.abuseContact, { orgName: tenantById(db, t.tenant_id)!.name, reason: b.reason, url: `${config.origin}/operator` });
    return c.json({ ok: true });
  });
  return app;
}
