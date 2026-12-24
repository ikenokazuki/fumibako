import { CHUNK_SIZE, plaintextLength } from "../../shared/stream.ts";
import { recordEvent } from "../audit/events.ts";
import type { BlobStore } from "../blobs/store.ts";
import { AppError, notFound } from "../errors.ts";
import { hashToken, newPublicId, newToken } from "../ids.ts";
import { MAX_PACKAGE_BYTES, PART_SIZE } from "../limits.ts";
import type { Scope } from "../tenants/scope.ts";
import { tenantById } from "../tenants/store.ts";

export interface PackageRow {
  id: string;
  member_id: string;
  state: "uploading" | "ready" | "revoked" | "expired";
  manifest: Uint8Array | null;
  audited: number;
  notify: number;
  size: number;
  expires_at: number;
  created_at: number;
}
export interface GrantRow {
  id: string;
  package_id: string;
  kind: "sender" | "link" | "enroll" | "recipient" | "audit";
  state: "active" | "used";
  recipient_id: string | null;
  audit_key_id: string | null;
  email: string | null;
  label: string | null;
  auth_hash: string | null;
  salt: Uint8Array | null;
  wrapped: Uint8Array | null;
  sender_wrapped: Uint8Array | null;
  enrollment_tag: Uint8Array | null;
  max_opens: number | null;
  opens: number;
}
export type NewGrant = Partial<Omit<GrantRow, "id" | "package_id" | "state" | "opens">> & { kind: GrantRow["kind"]; wrapped: Uint8Array };

/** Long enough for 1 GB over a slow connection. Revoking and expiry end a ticket at once. */
const TICKET_TTL = 4 * 3600_000;
export const partCount = (size: number): number => Math.ceil(size / PART_SIZE);
const partSize = (fileSize: number, part: number): number => Math.min(PART_SIZE, fileSize - part * PART_SIZE);
export const blobPrefix = (tenantId: string, packageId: string): string => `${tenantId}/${packageId}`;
const blobKey = (tenantId: string, packageId: string, idx: number, part: number) => `${blobPrefix(tenantId, packageId)}/${idx}/${part}`;

export function getPackage(s: Scope, id: string): PackageRow {
  const p = s.get<PackageRow>("SELECT * FROM packages WHERE id = $id AND tenant_id = $t", { id });
  if (!p) throw notFound();
  return p;
}

/** Reads the current state, so expiry takes effect at once and not at the next sweep. */
export function assertDeliverable(p: PackageRow, now: number): void {
  if (p.state === "uploading") throw notFound();
  if (p.state === "revoked") throw new AppError(410, "REVOKED");
  if (p.state === "expired" || p.expires_at <= now) throw new AppError(410, "EXPIRED");
}

export function createPackage(s: Scope, memberId: string, p: { sizes: number[]; expiresAt: number; notify: boolean }, now: number): string {
  let plain = 0;
  for (const size of p.sizes) plain += plaintextLength(size) ?? NaN;
  if (Number.isNaN(plain) || p.sizes.length === 0) throw new AppError(400, "INVALID_FILES");
  if (plain > MAX_PACKAGE_BYTES) throw new AppError(413, "PACKAGE_TOO_LARGE");
  const size = p.sizes.reduce((a, b) => a + b, 0);
  const id = newPublicId();
  s.transaction(() => {
    const max = tenantById(s.db, s.tenantId)!.max_storage_bytes;
    if (max !== null) {
      const used = s.get<{ n: number }>("SELECT coalesce(sum(size), 0) n FROM packages WHERE tenant_id = $t AND blobs_deleted_at IS NULL")!.n;
      if (used + size > max) throw new AppError(413, "STORAGE_LIMIT");
    }
    s.run("INSERT INTO packages (id, tenant_id, member_id, state, notify, size, expires_at, created_at) VALUES ($id, $t, $memberId, 'uploading', $notify, $size, $expiresAt, $now)", {
      id, memberId, notify: p.notify ? 1 : 0, size, expiresAt: p.expiresAt, now,
    });
    p.sizes.forEach((fileSize, idx) => s.run("INSERT INTO package_files (tenant_id, package_id, idx, size) VALUES ($t, $id, $idx, $fileSize)", { id, idx, fileSize }));
  });
  return id;
}

export async function putPart(s: Scope, blobs: BlobStore, memberId: string, id: string, idx: number, part: number, data: ReadableStream<Uint8Array>): Promise<void> {
  const check = () => {
    const p = getPackage(s, id);
    if (p.member_id !== memberId) throw notFound();
    if (p.state !== "uploading") throw new AppError(409, "NOT_UPLOADING");
  };
  check();
  const file = s.get<{ size: number }>("SELECT size FROM package_files WHERE package_id = $id AND idx = $idx AND tenant_id = $t", { id, idx });
  if (!file || !Number.isInteger(part) || part < 0 || part >= partCount(file.size)) throw notFound();
  await blobs.put(blobKey(s.tenantId, id, idx, part), data, partSize(file.size, part));
  try {
    check();
  } catch (e) {
    // Ended while this part was on its way, perhaps after the cleanup. A finished delivery keeps its parts.
    const state = s.get<{ state: string }>("SELECT state FROM packages WHERE id = $id AND tenant_id = $t", { id })?.state;
    if (state !== "ready") await blobs.deletePrefix(blobPrefix(s.tenantId, id));
    throw e;
  }
  s.run("INSERT OR IGNORE INTO package_parts (tenant_id, package_id, idx, part) VALUES ($t, $id, $idx, $part)", { id, idx, part });
}

export function insertGrant(s: Scope, packageId: string, g: NewGrant, now: number): string {
  const id = newPublicId();
  s.run(
    `INSERT INTO grants (id, tenant_id, package_id, kind, recipient_id, audit_key_id, email, label, auth_hash, salt, wrapped, sender_wrapped, max_opens, created_at)
     VALUES ($id, $t, $packageId, $kind, $recipientId, $auditKeyId, $email, $label, $authHash, $salt, $wrapped, $senderWrapped, $maxOpens, $now)`,
    {
      id, packageId, kind: g.kind, recipientId: g.recipient_id ?? null, auditKeyId: g.audit_key_id ?? null, email: g.email ?? null, label: g.label ?? null,
      authHash: g.auth_hash ?? null, salt: g.salt ?? null, wrapped: g.wrapped, senderWrapped: g.sender_wrapped ?? null, maxOpens: g.max_opens ?? null, now,
    },
  );
  return id;
}

export function finalizePackage(s: Scope, memberId: string, actor: string, id: string, f: { manifest: Uint8Array; grants: NewGrant[] }, now: number): string[] {
  return s.transaction(() => {
    const p = getPackage(s, id);
    if (p.member_id !== memberId) throw notFound();
    if (p.state !== "uploading") throw new AppError(409, "NOT_UPLOADING");
    if (p.expires_at <= now) throw new AppError(410, "EXPIRED");
    const files = s.all<{ size: number }>("SELECT size FROM package_files WHERE package_id = $id AND tenant_id = $t", { id });
    const have = s.get<{ n: number }>("SELECT count(*) n FROM package_parts WHERE package_id = $id AND tenant_id = $t", { id })!.n;
    if (have !== files.reduce((n, x) => n + partCount(x.size), 0)) throw new AppError(409, "PARTS_MISSING");

    // The server cannot look inside the wrapped keys, but it can insist that one exists for every audit key.
    const auditIds = tenantById(s.db, s.tenantId)!.audit_enabled
      ? s.all<{ id: string }>("SELECT id FROM audit_keys WHERE tenant_id = $t AND revoked_at IS NULL ORDER BY id").map((a) => a.id) : [];
    const given = f.grants.filter((g) => g.kind === "audit").map((g) => g.audit_key_id!).sort();
    if (JSON.stringify(given) !== JSON.stringify(auditIds)) throw new AppError(400, "AUDIT_KEYS_CHANGED");
    if (f.grants.filter((g) => g.kind === "sender").length !== 1) throw new AppError(400, "INVALID_GRANTS");

    s.run("UPDATE packages SET state = 'ready', manifest = $manifest, audited = $audited WHERE id = $id AND tenant_id = $t", { id, manifest: f.manifest, audited: auditIds.length > 0 ? 1 : 0 });
    const ids = f.grants.map((g) => insertGrant(s, id, g, now));
    recordEvent(s, { kind: "package_sent", actor, packageId: id, detail: { files: files.length, size: p.size } }, now);
    return ids;
  });
}

export function revokePackage(s: Scope, actor: string, id: string, now: number): void {
  if (s.run("UPDATE packages SET state = 'revoked' WHERE id = $id AND tenant_id = $t AND state IN ('uploading', 'ready')", { id }) !== 1) throw notFound();
  s.run("DELETE FROM tickets WHERE package_id = $id AND tenant_id = $t", { id });
  recordEvent(s, { kind: "package_revoked", actor, packageId: id }, now);
}

/** Counts one opening and issues a download ticket. The count and the limit are one statement, so parallel openings cannot pass it. */
export function openGrant(s: Scope, g: GrantRow, actor: string, now: number) {
  return s.transaction(() => {
    const p = getPackage(s, g.package_id);
    assertDeliverable(p, now);
    if (s.run("UPDATE grants SET opens = opens + 1 WHERE id = $id AND tenant_id = $t AND state = 'active' AND (max_opens IS NULL OR opens < max_opens)", { id: g.id }) !== 1) throw new AppError(410, "LINK_USED_UP");
    const ticket = newToken();
    s.run("DELETE FROM tickets WHERE tenant_id = $t AND expires_at < $now", { now });
    s.run("INSERT INTO tickets (token_hash, tenant_id, package_id, grant_id, expires_at) VALUES ($hash, $t, $packageId, $grantId, $expires)", {
      hash: hashToken(ticket), packageId: p.id, grantId: g.id, expires: now + TICKET_TTL,
    });
    recordEvent(s, { kind: g.kind === "audit" ? "audit_opened" : "package_opened", actor, packageId: p.id }, now);
    return { package: p, ticket, first: g.opens === 0 };
  });
}

const monthOf = (now: number) => new Date(now).toISOString().slice(0, 7);

/** Adds to this month's use, or throws when it would pass the organization's limit. */
export function countUsage(s: Scope, column: "transfer_bytes" | "mails", amount: number, now: number): void {
  s.transaction(() => {
    const t = tenantById(s.db, s.tenantId)!;
    const max = column === "mails" ? t.max_monthly_mails : t.max_monthly_transfer_bytes;
    const month = monthOf(now);
    s.run("INSERT OR IGNORE INTO usage_monthly (tenant_id, month) VALUES ($t, $month)", { month });
    if (s.run(`UPDATE usage_monthly SET ${column} = ${column} + $amount WHERE tenant_id = $t AND month = $month AND ($max IS NULL OR ${column} + $amount <= $max)`, { amount, month, max }) !== 1) {
      throw new AppError(429, column === "mails" ? "MAIL_LIMIT" : "TRANSFER_LIMIT");
    }
  });
}

export async function readPart(s: Scope, blobs: BlobStore, packageId: string, idx: number, part: number): Promise<{ size: number; stream: ReadableStream<Uint8Array> }> {
  const file = s.get<{ size: number }>("SELECT size FROM package_files WHERE package_id = $packageId AND idx = $idx AND tenant_id = $t", { packageId, idx });
  if (!file || !Number.isInteger(part) || part < 0 || part >= partCount(file.size)) throw notFound();
  return { size: partSize(file.size, part), stream: await blobs.get(blobKey(s.tenantId, packageId, idx, part)) };
}
