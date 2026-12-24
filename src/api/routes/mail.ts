import { generateKeyPairSync, randomInt } from "node:crypto";
import { Hono, type Context } from "hono";
import { recordEvent } from "../../audit/events.ts";
import { AppError, notFound } from "../../errors.ts";
import { hashToken, sameHash } from "../../ids.ts";
import { mailRow, SERVER, type MailRow } from "../../mail/mailer.ts";
import { renderMail } from "../../mail/messages.ts";
import { sealSecret } from "../../secrets.ts";
import { body, bool, oneOf, optional, requireMember, str, type Deps, type Env } from "../context.ts";

const TEST_TTL = 10 * 60_000;
const hostName = (v: unknown) => {
  const s = str(253)(v).toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])$/.test(s)) throw new Error();
  return s;
};
const port = (v: unknown): 465 | 587 => {
  if (v !== 465 && v !== 587) throw new Error();
  return v;
};

export function dnsRecords(r: MailRow): { name: string; type: "TXT"; value: string }[] {
  return [
    { name: `${r.dkim_selector}._domainkey.${r.domain}`, type: "TXT", value: `v=DKIM1; k=rsa; p=${r.dkim_public}` },
    { name: `_dmarc.${r.domain}`, type: "TXT", value: "v=DMARC1; p=reject; adkim=s" },
    ...(r.spf_include ? [{ name: r.domain, type: "TXT" as const, value: `v=spf1 include:${r.spf_include} ~all` }] : []),
  ];
}

/** Mounted twice: for an organization's own relay (owners) and for the server's (the operator). */
export function mailRoutes(deps: Deps, target: "org" | "server"): Hono<Env> {
  const { db, config, now, mailer } = deps;
  const app = new Hono<Env>();
  const need = target === "org" ? { owner: true } : { operator: true };
  const ownerOf = (c: Context<Env>) => (target === "org" ? c.get("session").tenant.id : SERVER);
  const row = (c: Context<Env>) => {
    const r = mailRow(db, ownerOf(c));
    if (!r) throw notFound();
    return r;
  };

  app.get("/", requireMember(deps, need), (c) => {
    const r = mailRow(db, ownerOf(c));
    return c.json({
      settings: r && { enabled: r.enabled === 1, host: r.host, port: r.port, username: r.username, passwordSet: r.password_enc !== null, domain: r.domain, spfInclude: r.spf_include, tested: r.tested_at !== null, dns: dnsRecords(r) },
      fallback: target === "org" && mailRow(db, SERVER)?.enabled === 1,
    });
  });
  /** Any change turns sending off until a new test passes. `password` undefined keeps the old one, null removes it. */
  app.put("/", requireMember(deps, { ...need, recent: true }), async (c) => {
    const b = await body(c, { host: hostName, port, username: optional(str(200)), password: (v) => (v === undefined ? undefined : optional(str(500))(v)), domain: hostName, spfInclude: optional(hostName) });
    const owner = ownerOf(c);
    await mailer.checkHost(owner, b.host);
    const old = mailRow(db, owner);
    // Keeping the password while changing the host would hand it to whoever runs the new host.
    if (old?.password_enc && b.password === undefined && old.host !== b.host) throw new AppError(400, "PASSWORD_REQUIRED");
    const password = b.password === undefined ? old?.password_enc ?? null : b.password && sealSecret(config.masterKey, `smtp-password|${owner}`, b.password);
    let dkim = old && { selector: old.dkim_selector, priv: old.dkim_private_enc, pub: old.dkim_public };
    if (!dkim) {
      const k = generateKeyPairSync("rsa", { modulusLength: 2048 });
      dkim = {
        selector: `fumibako${new Date(now()).toISOString().slice(0, 10).replaceAll("-", "")}`,
        priv: sealSecret(config.masterKey, `dkim-key|${owner}`, k.privateKey.export({ type: "pkcs8", format: "pem" }) as string),
        pub: k.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
      };
    }
    db.query(
      `INSERT OR REPLACE INTO mail_settings (tenant_id, enabled, host, port, username, password_enc, domain, dkim_selector, dkim_private_enc, dkim_public, spf_include, updated_at)
       VALUES ($owner, 0, $host, $port, $username, $password, $domain, $selector, $priv, $pub, $spf, $now)`,
    ).run({ owner, host: b.host, port: b.port, username: b.username, password, domain: b.domain, ...dkim, spf: b.spfInclude, now: now() });
    recordEvent(c.get("scope"), { kind: "mail_changed", actor: c.get("session").member.email }, now());
    return c.json({ ok: true });
  });
  app.post("/test", requireMember(deps, need), async (c) => {
    const r = row(c);
    const code = String(randomInt(1_000_000)).padStart(6, "0");
    db.query("UPDATE mail_settings SET test_code_hash = $hash, test_expires_at = $expires, test_attempts = 0 WHERE tenant_id = $owner").run({ hash: hashToken(code), expires: now() + TEST_TTL, owner: r.tenant_id });
    const { member, tenant } = c.get("session");
    const out = await mailer.sendVia(r, tenant.name, member.email, renderMail("test", { code }));
    return c.json({ ok: out.ok, response: out.response });
  });
  app.post("/enable", requireMember(deps, { ...need, recent: true }), async (c) => {
    const b = await body(c, { enabled: bool, code: optional(str(6, 6)), consent: optional(oneOf("yes")) });
    const r = row(c);
    if (b.enabled && !r.tested_at) {
      db.query("UPDATE mail_settings SET test_attempts = test_attempts + 1 WHERE tenant_id = $owner").run({ owner: r.tenant_id });
      if (!r.test_code_hash || r.test_attempts >= 5 || (r.test_expires_at ?? 0) < now() || !b.code || !sameHash(hashToken(b.code), r.test_code_hash)) throw new AppError(400, "MAIL_TEST_FAILED");
    }
    // The relay sees who sends to whom: that is the administrator's decision to make knowingly.
    if (b.enabled && !b.consent) throw new AppError(400, "CONSENT_REQUIRED");
    db.query("UPDATE mail_settings SET enabled = $on, tested_at = coalesce(tested_at, $tested), test_code_hash = NULL WHERE tenant_id = $owner").run({ on: b.enabled ? 1 : 0, tested: b.enabled ? now() : null, owner: r.tenant_id });
    recordEvent(c.get("scope"), { kind: "mail_changed", actor: c.get("session").member.email }, now());
    return c.json({ ok: true });
  });
  app.delete("/", requireMember(deps, { ...need, recent: true }), (c) => {
    db.query("DELETE FROM mail_settings WHERE tenant_id = $owner").run({ owner: row(c).tenant_id });
    return c.json({ ok: true });
  });
  return app;
}
