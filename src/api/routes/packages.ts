import { Hono, type MiddlewareHandler } from "hono";
import type { Member, Session } from "../../auth/sessions.ts";
import { AppError, notFound } from "../../errors.ts";
import { hashToken } from "../../ids.ts";
import { DAY, MAX_DAYS, MAX_FILES, MAX_RECIPIENTS, PART_SIZE } from "../../limits.ts";
import { createPackage, finalizePackage, getPackage, insertGrant, putPart, revokePackage, type GrantRow, type NewGrant } from "../../packages/store.ts";
import { Scope } from "../../tenants/scope.ts";
import type { Tenant } from "../../tenants/store.ts";
import { body, bool, bytes, email, int, largeBody, list, obj, optional, requireMember, str, type Deps, type Env } from "../context.ts";

export const b64 = (b: Uint8Array | null) => (b === null ? null : Buffer.from(b).toString("base64url"));
const WRAPPED = bytes(1 + 1120 + 24 + 32 + 16);
const LINK_BOX = bytes(24 + 32 + 16);
const HASH = (v: unknown) => Buffer.from(bytes(32)(v)).toString("hex");

type Checked<T> = { [K in keyof T]: (v: unknown) => T[K] };
const shape = <T>(fields: Checked<T>) => (v: unknown): T => {
  const o = obj<Record<string, unknown>>(v);
  const out = {} as T;
  for (const k in fields) out[k] = fields[k](o[k]);
  return out;
};
const linkShape = shape({ label: optional(str(80)), authHash: HASH, salt: optional(bytes(16)), wrapped: LINK_BOX, senderWrapped: WRAPPED, maxOpens: optional(int(1, 1000)) });
const enrollShape = shape({ email, authHash: HASH, wrapped: LINK_BOX, senderWrapped: LINK_BOX });
const recipientShape = shape({ recipientId: str(64), wrapped: WRAPPED });
const auditShape = shape({ keyId: str(64), wrapped: WRAPPED });
const deliveryFields = { links: list(linkShape, 20), enrolls: list(enrollShape, MAX_RECIPIENTS), recipients: list(recipientShape, MAX_RECIPIENTS) };

interface Delivery {
  links: ReturnType<typeof linkShape>[];
  enrolls: ReturnType<typeof enrollShape>[];
  recipients: ReturnType<typeof recipientShape>[];
}

function deliveryGrants(s: Scope, d: Delivery): NewGrant[] {
  if (d.enrolls.length + d.recipients.length > MAX_RECIPIENTS) throw new AppError(400, "TOO_MANY_RECIPIENTS");
  return [
    ...d.links.map((l): NewGrant => ({ kind: "link", label: l.label, auth_hash: l.authHash, salt: l.salt, wrapped: l.wrapped, sender_wrapped: l.senderWrapped, max_opens: l.maxOpens })),
    ...d.enrolls.map((e): NewGrant => ({ kind: "enroll", email: e.email, auth_hash: e.authHash, wrapped: e.wrapped, sender_wrapped: e.senderWrapped })),
    ...d.recipients.map((r): NewGrant => {
      const found = s.get<{ email: string }>("SELECT email FROM recipients WHERE id = $id AND tenant_id = $t", { id: r.recipientId });
      if (!found) throw notFound();
      return { kind: "recipient", recipient_id: r.recipientId, email: found.email, wrapped: r.wrapped };
    }),
  ];
}

/** A signed-in member, or an API token, which can only send. */
function requireSender(deps: Deps): MiddlewareHandler<Env> {
  const session = requireMember(deps);
  return async (c, next) => {
    const token = /^Bearer (fbk_[A-Za-z0-9_-]{43})$/.exec(c.req.header("authorization") ?? "")?.[1];
    if (!token) return session(c, next);
    const row = deps.db.query("SELECT id, tenant_id, member_id FROM api_tokens WHERE token_hash = $hash").get({ hash: hashToken(token) }) as { id: string; tenant_id: string; member_id: string } | null;
    const member = row && (deps.db.query("SELECT id, tenant_id, email, name, role, is_operator, status FROM members WHERE id = $id AND status = 'active'").get({ id: row.member_id }) as Member | null);
    const tenant = row && (deps.db.query("SELECT * FROM tenants WHERE id = $id").get({ id: row.tenant_id }) as Tenant | null);
    if (!row || !member || !tenant) throw new AppError(401, "TOKEN_INVALID");
    if (tenant.status !== "active") throw new AppError(403, "ORG_SUSPENDED");
    deps.db.query("UPDATE api_tokens SET last_used_at = $now WHERE id = $id").run({ now: deps.now(), id: row.id });
    c.set("session", { tokenHash: "", verifiedAt: 0, member, tenant });
    c.set("scope", new Scope(deps.db, tenant.id));
    return largeBody(c, next);
  };
}

export function packageRoutes(deps: Deps): Hono<Env> {
  const { now, mailer } = deps;
  /** Tells registered recipients. The notice carries no key; enrollment links are sent by the sender, never from here. */
  const announce = (s: Scope, session: Session, packageId: string, recipientIds: string[]) => {
    const { expires_at } = getPackage(s, packageId);
    for (const id of recipientIds) {
      const r = s.get<{ email: string }>("SELECT email FROM recipients WHERE id = $id AND tenant_id = $t", { id })!;
      mailer.sendLater(s, session.member.id, "delivered", r.email, { orgName: session.tenant.name, senderName: session.member.name, url: `${deps.config.origin}/r/${packageId}`, expiresAt: expires_at }, packageId);
    }
  };
  const needMail = (s: Scope, d: Delivery) => {
    if (d.enrolls.length + d.recipients.length > 0 && !mailer.enabled(s.tenantId)) throw new AppError(409, "MAIL_DISABLED");
  };
  const app = new Hono<Env>();
  const sender = requireSender(deps);

  /** What a client needs before encrypting. */
  app.get("/context", sender, (c) => {
    const s = c.get("scope");
    const { member, tenant } = c.get("session");
    const own = s.get<{ public_key: Uint8Array }>("SELECT public_key FROM members WHERE id = $id AND tenant_id = $t", { id: member.id })!;
    const audit = tenant.audit_enabled ? s.all<{ id: string; public_key: Uint8Array; name: string }>("SELECT a.id, a.public_key, m.name FROM audit_keys a JOIN members m ON m.id = a.member_id WHERE a.tenant_id = $t AND a.revoked_at IS NULL ORDER BY a.id") : [];
    return c.json({ tenantId: tenant.id, mailEnabled: mailer.enabled(tenant.id), publicKey: b64(own.public_key), partSize: PART_SIZE, auditKeys: audit.map((a) => ({ id: a.id, publicKey: b64(a.public_key), owner: a.name })) });
  });

  app.post("/", sender, async (c) => {
    const b = await body(c, { sizes: list(int(1, Number.MAX_SAFE_INTEGER), MAX_FILES), expiresInDays: int(1, MAX_DAYS), notify: bool });
    const id = createPackage(c.get("scope"), c.get("session").member.id, { sizes: b.sizes, expiresAt: now() + b.expiresInDays * DAY, notify: b.notify }, now());
    return c.json({ id, partSize: PART_SIZE }, 201);
  });
  app.put("/:id/files/:idx/parts/:part", sender, async (c) => {
    if (!c.req.raw.body) throw new AppError(400, "WRONG_SIZE");
    await putPart(c.get("scope"), deps.blobs, c.get("session").member.id, c.req.param("id"), Number(c.req.param("idx")), Number(c.req.param("part")), c.req.raw.body);
    return c.json({ ok: true });
  });
  app.post("/:id/finalize", sender, async (c) => {
    const b = await body(c, { manifest: bytes(41, 512 * 1024), senderWrapped: WRAPPED, audit: list(auditShape, 3), ...deliveryFields });
    const s = c.get("scope");
    const { member } = c.get("session");
    needMail(s, b);
    const grants: NewGrant[] = [
      { kind: "sender", wrapped: b.senderWrapped },
      ...b.audit.map((a): NewGrant => ({ kind: "audit", audit_key_id: a.keyId, wrapped: a.wrapped })),
      ...deliveryGrants(s, b),
    ];
    const ids = finalizePackage(s, member.id, member.email, c.req.param("id"), { manifest: b.manifest, grants }, now()).slice(1 + b.audit.length);
    announce(s, c.get("session"), c.req.param("id"), b.recipients.map((r) => r.recipientId));
    return c.json({ links: ids.slice(0, b.links.length), enrolls: ids.slice(b.links.length, b.links.length + b.enrolls.length), recipients: ids.slice(b.links.length + b.enrolls.length) });
  });

  const member = requireMember(deps);
  const visible = (s: Scope, id: string, m: Member) => {
    const p = getPackage(s, id);
    if (p.member_id !== m.id && m.role !== "owner") throw notFound();
    return p;
  };
  app.get("/", member, (c) => {
    const m = c.get("session").member;
    const all = c.req.query("all") === "1" && m.role === "owner";
    return c.json({
      packages: c.get("scope").all(
        `SELECT p.id, m.name AS sender, p.member_id = $id AS mine, p.size, p.audited, p.created_at AS createdAt, p.expires_at AS expiresAt,
           CASE WHEN p.state = 'ready' AND p.expires_at <= $now THEN 'expired' ELSE p.state END AS state,
           (SELECT count(*) FROM package_files f WHERE f.package_id = p.id) AS files,
           (SELECT coalesce(sum(opens), 0) FROM grants g WHERE g.package_id = p.id AND g.kind IN ('link', 'enroll', 'recipient')) AS opens,
           (SELECT group_concat(coalesce(g.email, g.label, ''), char(10)) FROM grants g WHERE g.package_id = p.id AND g.kind IN ('link', 'enroll', 'recipient')) AS targets,
           (SELECT group_concat(g.id, char(10)) FROM grants g WHERE g.package_id = p.id AND g.kind = 'enroll' AND g.state = 'active') AS waiting
         FROM packages p JOIN members m ON m.id = p.member_id
         WHERE p.tenant_id = $t AND p.state <> 'uploading' AND ($all = 1 OR p.member_id = $id) ORDER BY p.created_at DESC LIMIT 200`,
        { now: now(), all: all ? 1 : 0, id: m.id }),
    });
  });
  app.get("/:id", member, (c) => {
    const s = c.get("scope");
    const m = c.get("session").member;
    const p = visible(s, c.req.param("id"), m);
    const mine = p.member_id === m.id;
    const grants = s.all<GrantRow>("SELECT * FROM grants WHERE package_id = $id AND tenant_id = $t ORDER BY created_at, id", { id: p.id });
    return c.json({
      id: p.id, state: p.state === "ready" && p.expires_at <= now() ? "expired" : p.state, size: p.size, audited: p.audited === 1, notify: p.notify === 1,
      createdAt: p.created_at, expiresAt: p.expires_at, mine,
      // Another member's keys would be useless to an owner; they are not sent.
      manifest: mine ? b64(p.manifest) : null,
      senderWrapped: mine ? b64(grants.find((g) => g.kind === "sender")?.wrapped ?? null) : null,
      grants: grants.filter((g) => g.kind !== "sender" && g.kind !== "audit").map((g) => ({
        id: g.id, kind: g.kind, state: g.state, email: g.email, label: g.label, passphrase: g.salt !== null, opens: g.opens, maxOpens: g.max_opens, senderWrapped: mine ? b64(g.sender_wrapped) : null,
      })),
      mails: s.all("SELECT kind, to_address AS address, status, created_at AS at FROM mail_deliveries WHERE package_id = $id AND tenant_id = $t ORDER BY created_at", { id: p.id }),
      events: s.all("SELECT actor, kind, at FROM events WHERE package_id = $id AND tenant_id = $t ORDER BY at, id", { id: p.id }),
    });
  });
  /** Adds links or recipients to a sent package; the client wraps the key it recovered with the sender's passkey. */
  app.post("/:id/grants", member, async (c) => {
    const b = await body(c, deliveryFields);
    const s = c.get("scope");
    needMail(s, b);
    const ids = s.transaction(() => {
      const p = getPackage(s, c.req.param("id"));
      if (p.member_id !== c.get("session").member.id) throw notFound();
      if (p.state !== "ready" || p.expires_at <= now()) throw new AppError(410, "EXPIRED");
      const grants = deliveryGrants(s, b);
      const n = s.get<{ n: number }>("SELECT count(*) n FROM grants WHERE package_id = $id AND tenant_id = $t", { id: p.id })!.n;
      if (n + grants.length > 100) throw new AppError(400, "TOO_MANY_RECIPIENTS");
      // A new enrollment link for the same address replaces the unused one.
      for (const e of b.enrolls) s.run("DELETE FROM grants WHERE package_id = $id AND tenant_id = $t AND kind = 'enroll' AND state = 'active' AND email = $email", { id: p.id, email: e.email });
      return grants.map((g) => insertGrant(s, p.id, g, now()));
    });
    announce(s, c.get("session"), c.req.param("id"), b.recipients.map((r) => r.recipientId));
    return c.json({ links: ids.slice(0, b.links.length), enrolls: ids.slice(b.links.length, b.links.length + b.enrolls.length), recipients: ids.slice(b.links.length + b.enrolls.length) });
  });
  app.delete("/:id/grants/:grantId", member, (c) => {
    const s = c.get("scope");
    const p = visible(s, c.req.param("id"), c.get("session").member);
    if (s.run("DELETE FROM grants WHERE id = $gid AND package_id = $id AND tenant_id = $t AND kind IN ('link', 'enroll', 'recipient')", { gid: c.req.param("grantId"), id: p.id }) !== 1) throw notFound();
    return c.json({ ok: true });
  });
  app.delete("/:id", member, (c) => {
    const s = c.get("scope");
    const m = c.get("session").member;
    revokePackage(s, m.email, visible(s, c.req.param("id"), m).id, now());
    return c.json({ ok: true });
  });
  return app;
}
