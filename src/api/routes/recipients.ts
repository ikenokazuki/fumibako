import { randomInt } from "node:crypto";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { Hono } from "hono";
import { PUBLIC_KEY_SIZE } from "../../../shared/wrap.ts";
import { recordEvent } from "../../audit/events.ts";
import { authenticationOptions, passkeyAddresses, registrationOptions, takeChallenge, verifyAuthentication, verifyRegistration, type StoredPasskey } from "../../auth/webauthn.ts";
import { AppError } from "../../errors.ts";
import { hashToken, newId, sameHash } from "../../ids.ts";
import { DAY, MAX_RECIPIENTS } from "../../limits.ts";
import { assertDeliverable, getPackage, insertGrant, openGrant, type GrantRow } from "../../packages/store.ts";
import { Scope } from "../../tenants/scope.ts";
import { body, bytes, email, int, list, obj, oneOf, RateLimiter, requireMember, str, type Deps, type Env } from "../context.ts";
import { findGrant, linkProof, notifyOpened } from "./links.ts";
import { b64 } from "./packages.ts";

const CODE_TTL = 10 * 60_000;
const CODE_ATTEMPTS = 5;

/** What a sender needs to decide whether to trust a stored key. The decision itself is made in the client. */
export function recipientRoutes(deps: Deps): Hono<Env> {
  const app = new Hono<Env>();
  app.use("*", requireMember(deps));
  app.post("/lookup", async (c) => {
    const { emails } = await body(c, { emails: list(email, MAX_RECIPIENTS) });
    const s = c.get("scope");
    const me = c.get("session").member.id;
    return c.json({
      mailEnabled: deps.mailer.enabled(s.tenantId),
      recipients: emails.flatMap((address) => {
        const r = s.get<{ id: string; public_key: Uint8Array }>("SELECT id, public_key FROM recipients WHERE tenant_id = $t AND email = $address", { address });
        if (!r) return [];
        const proof = s.get<{ package_id: string; sender_wrapped: Uint8Array; enrollment_tag: Uint8Array }>(
          `SELECT g.package_id, g.sender_wrapped, g.enrollment_tag FROM grants g JOIN packages p ON p.id = g.package_id
           WHERE g.tenant_id = $t AND g.recipient_id = $id AND g.kind = 'enroll' AND g.enrollment_tag IS NOT NULL AND p.member_id = $me ORDER BY g.used_at DESC, g.rowid DESC LIMIT 1`, { id: r.id, me });
        return [{ id: r.id, email: address, publicKey: b64(r.public_key), proof: proof && { packageId: proof.package_id, senderWrapped: b64(proof.sender_wrapped), tag: b64(proof.enrollment_tag) } }];
      }),
    });
  });
  /** Fingerprints this member trusts, encrypted with a key from the member's passkey. */
  app.get("/pins", (c) => {
    const r = c.get("scope").get<{ pins: Uint8Array | null; pins_version: number }>("SELECT pins, pins_version FROM members WHERE id = $id AND tenant_id = $t", { id: c.get("session").member.id })!;
    return c.json({ pins: b64(r.pins), version: r.pins_version });
  });
  app.put("/pins", async (c) => {
    const b = await body(c, { pins: bytes(41, 1024 * 1024), version: int(0, Number.MAX_SAFE_INTEGER) });
    if (c.get("scope").run("UPDATE members SET pins = $pins, pins_version = pins_version + 1 WHERE id = $id AND tenant_id = $t AND pins_version = $version", { ...b, id: c.get("session").member.id }) !== 1) throw new AppError(409, "PINS_CHANGED");
    return c.json({ version: b.version + 1 });
  });
  return app;
}

interface EnrollData { grantId: string; passkey: "new" | "existing" | "replace" }

/** First delivery to an address: link key, code sent to that address, then a passkey. */
export function enrollRoutes(deps: Deps, proofs: RateLimiter): Hono<Env> {
  const { db, config, now, mailer } = deps;
  const app = new Hono<Env>();
  // Five guesses for each code, so without a limit on codes someone with the link could go on guessing.
  const codes = new RateLimiter(20, DAY);
  const ready = (grantId: string, authToken: Uint8Array) => {
    const found = findGrant(deps, grantId, ["enroll"]);
    const p = getPackage(found.s, found.grant.package_id);
    assertDeliverable(p, now());
    if (found.grant.state === "used") throw new AppError(410, "ALREADY_ENROLLED");
    linkProof(proofs, found.grant, authToken, now());
    return { ...found, package: p };
  };

  app.post("/:id/code", async (c) => {
    const { authToken } = await body(c, { authToken: bytes(32) });
    const { s, tenant, grant, package: p } = ready(c.req.param("id"), authToken);
    codes.hit(grant.id, now());
    if (!mailer.enabled(tenant.id)) throw new AppError(409, "MAIL_DISABLED");
    const code = String(randomInt(1_000_000)).padStart(6, "0");
    s.transaction(() => {
      const old = s.get<{ sent_at: number }>("SELECT sent_at FROM codes WHERE grant_id = $id AND tenant_id = $t", { id: grant.id });
      if (old && now() - old.sent_at < 60_000) throw new AppError(429, "CODE_TOO_SOON");
      s.run("INSERT OR REPLACE INTO codes (grant_id, tenant_id, code_hash, attempts, sent_at, expires_at) VALUES ($id, $t, $hash, 0, $now, $expires)", { id: grant.id, hash: hashToken(`${grant.id}:${code}`), now: now(), expires: now() + CODE_TTL });
    });
    const sender = s.get<{ name: string }>("SELECT name FROM members WHERE id = $id AND tenant_id = $t", { id: p.member_id })!;
    try {
      await mailer.send(s, p.member_id, "code", grant.email!, { orgName: tenant.name, senderName: sender.name, code }, p.id);
    } catch (e) {
      s.run("DELETE FROM codes WHERE grant_id = $id AND tenant_id = $t", { id: grant.id });
      throw e;
    }
    return c.json({ email: grant.email });
  });

  /** `existing`: the browser already has a passkey for this site, perhaps from another organization. */
  app.post("/:id/options", async (c) => {
    const b = await body(c, { authToken: bytes(32), code: str(6, 6), passkey: oneOf("new", "existing", "replace") });
    const { s, tenant, grant } = ready(c.req.param("id"), b.authToken);
    const row = s.get<{ code_hash: string; expires_at: number }>("UPDATE codes SET attempts = attempts + 1 WHERE grant_id = $id AND tenant_id = $t AND attempts < $max RETURNING code_hash, expires_at", { id: grant.id, max: CODE_ATTEMPTS });
    if (!row || row.expires_at < now()) throw new AppError(410, "CODE_EXPIRED");
    if (!sameHash(hashToken(`${grant.id}:${b.code}`), row.code_hash)) throw new AppError(400, "CODE_WRONG");
    // A right code does not use up an attempt: the person may cancel the passkey prompt and try again.
    s.run("UPDATE codes SET attempts = attempts - 1 WHERE grant_id = $id AND tenant_id = $t", { id: grant.id });
    // Said only after the code: whether an address is registered is nobody else's business.
    if (b.passkey === "new" && s.get("SELECT 1 FROM recipients WHERE tenant_id = $t AND email = $email", { email: grant.email })) throw new AppError(409, "ALREADY_REGISTERED");
    const data: EnrollData = { grantId: grant.id, passkey: b.passkey };
    const options = b.passkey === "existing"
      ? await authenticationOptions(db, config, now(), { tenantId: tenant.id, flow: "enroll", data })
      : await registrationOptions(db, config, now(), { tenantId: tenant.id, flow: "enroll", data, userName: grant.email!, orgName: tenant.name });
    return c.json({ ...options, email: grant.email, wrapped: b64(grant.wrapped) });
  });

  app.post("/verify", async (c) => {
    const b = await body(c, { challengeId: str(64), response: obj<RegistrationResponseJSON | AuthenticationResponseJSON>, publicKey: bytes(PUBLIC_KEY_SIZE), tag: bytes(32), wrapped: bytes(1193) });
    const ch = takeChallenge<EnrollData>(db, b.challengeId, "enroll", now());
    const s = new Scope(db, ch.tenantId);
    let passkey: StoredPasskey;
    if (ch.data.passkey !== "existing") passkey = await verifyRegistration(db, config, ch.challenge, b.response as RegistrationResponseJSON);
    else {
      // A passkey belongs to this site, not to one organization, so any organization's record of it can verify it.
      const known = db.query("SELECT * FROM passkeys WHERE credential_id = $cid LIMIT 1").get({ cid: String(b.response.id) }) as StoredPasskey | null;
      if (!known) throw new AppError(401, "PASSKEY_UNKNOWN");
      passkey = { ...known, counter: await verifyAuthentication(config, ch.challenge, b.response as AuthenticationResponseJSON, known) };
      // On a shared computer people pick someone else's passkey by mistake, and that person could then open their files.
      const grant = s.get<{ email: string }>("SELECT email FROM grants WHERE id = $id AND tenant_id = $t", { id: ch.data.grantId });
      if (!grant || !passkeyAddresses(db, known.credential_id).includes(grant.email)) throw new AppError(409, "PASSKEY_OTHER_ADDRESS");
    }
    const { opened, address, owner } = s.transaction(() => {
      const at = now();
      const g = s.get<GrantRow>("UPDATE grants SET state = 'used', used_at = $at, wrapped = NULL, auth_hash = NULL, enrollment_tag = $tag, opens = 1 WHERE id = $id AND tenant_id = $t AND state = 'active' RETURNING *", { at, id: ch.data.grantId, tag: b.tag });
      if (!g) throw new AppError(410, "ALREADY_ENROLLED");
      const p = getPackage(s, g.package_id);
      const old = s.get<{ id: string; public_key: Uint8Array }>("SELECT id, public_key FROM recipients WHERE tenant_id = $t AND email = $email", { email: g.email });
      const id = old?.id ?? newId();
      if (!old) s.run("INSERT INTO recipients (id, tenant_id, email, public_key, created_at) VALUES ($id, $t, $email, $key, $at)", { id, email: g.email, key: b.publicKey, at });
      else if (Buffer.compare(old.public_key, b.publicKey) !== 0) {
        if (ch.data.passkey !== "replace") throw new AppError(409, "ALREADY_REGISTERED");
        s.run("UPDATE recipients SET public_key = $key WHERE id = $id AND tenant_id = $t", { id, key: b.publicKey });
        // Earlier deliveries were wrapped for the lost key; senders see that they have to add this person again.
        s.run("UPDATE grants SET state = 'used', wrapped = NULL WHERE recipient_id = $id AND tenant_id = $t AND kind = 'recipient'", { id });
      }
      s.run("DELETE FROM passkeys WHERE tenant_id = $t AND recipient_id = $id", { id });
      s.run("INSERT INTO passkeys (id, tenant_id, recipient_id, credential_id, public_key, counter, transports, created_at) VALUES ($pid, $t, $id, $cid, $cose, $counter, $transports, $at)", {
        pid: newId(), id, cid: passkey.credential_id, cose: passkey.public_key, counter: passkey.counter, transports: passkey.transports, at,
      });
      s.run("UPDATE grants SET recipient_id = $id WHERE id = $gid AND tenant_id = $t", { id, gid: g.id });
      s.run("DELETE FROM codes WHERE grant_id = $gid AND tenant_id = $t", { gid: g.id });
      const gid = insertGrant(s, p.id, { kind: "recipient", recipient_id: id, email: g.email, wrapped: b.wrapped }, at);
      recordEvent(s, { kind: "recipient_enrolled", actor: g.email!, packageId: p.id }, at);
      const grant = s.get<GrantRow>("SELECT * FROM grants WHERE id = $gid AND tenant_id = $t", { gid })!;
      return { opened: openGrant(s, grant, g.email!, at), address: g.email!, owner: p };
    });
    notifyOpened(deps, s, owner, address);
    return c.json({ packageId: owner.id, manifest: b64(opened.package.manifest), wrapped: b64(b.wrapped), ticket: opened.ticket });
  });
  return app;
}
