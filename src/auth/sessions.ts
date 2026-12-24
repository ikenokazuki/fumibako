import type { Database } from "../db/sqlite.ts";
import { hashToken, newToken } from "../ids.ts";
import type { Tenant } from "../tenants/store.ts";

export const SESSION_IDLE = 8 * 3600_000;
export const SESSION_MAX = 7 * 24 * 3600_000;
const REAUTH_WINDOW = 5 * 60_000;

export interface Member {
  id: string;
  tenant_id: string;
  email: string;
  name: string;
  role: "owner" | "member";
  is_operator: number;
  status: "active" | "disabled";
}
export interface Session {
  tokenHash: string;
  verifiedAt: number;
  member: Member;
  tenant: Tenant;
}

export function createSession(db: Database, tenantId: string, memberId: string, now: number): string {
  const token = newToken();
  db.query("DELETE FROM sessions WHERE expires_at < $now OR last_seen_at < $idle").run({ now, idle: now - SESSION_IDLE });
  db.query("INSERT INTO sessions VALUES ($hash, $tenantId, $memberId, $now, $now, $expires)").run({
    hash: hashToken(token), tenantId, memberId, now, expires: now + SESSION_MAX,
  });
  return token;
}

export function findSession(db: Database, token: string, now: number): Session | null {
  const tokenHash = hashToken(token);
  const s = db.query("SELECT * FROM sessions WHERE token_hash = $tokenHash").get({ tokenHash }) as
    { member_id: string; tenant_id: string; verified_at: number; last_seen_at: number; expires_at: number } | null;
  if (!s || s.expires_at < now || s.last_seen_at < now - SESSION_IDLE) return null;
  const member = db.query("SELECT id, tenant_id, email, name, role, is_operator, status FROM members WHERE id = $id AND tenant_id = $t").get({ id: s.member_id, t: s.tenant_id }) as Member | null;
  const tenant = db.query("SELECT * FROM tenants WHERE id = $t").get({ t: s.tenant_id }) as Tenant | null;
  if (!member || !tenant || member.status !== "active") return null;
  if (now - s.last_seen_at > 60_000) db.query("UPDATE sessions SET last_seen_at = $now WHERE token_hash = $tokenHash").run({ now, tokenHash });
  return { tokenHash, verifiedAt: s.verified_at, member, tenant };
}

export const isRecent = (s: Session, now: number): boolean => now - s.verifiedAt <= REAUTH_WINDOW;
export const endSession = (db: Database, tokenHash: string): void => void db.query("DELETE FROM sessions WHERE token_hash = $tokenHash").run({ tokenHash });
export const endMemberSessions = (db: Database, memberId: string): void => void db.query("DELETE FROM sessions WHERE member_id = $memberId").run({ memberId });
