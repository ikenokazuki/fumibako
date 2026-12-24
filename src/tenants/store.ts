import type { Database } from "../db/sqlite.ts";
import { AppError } from "../errors.ts";

export interface Tenant {
  id: string;
  slug: string;
  name: string;
  status: "active" | "suspended";
  audit_enabled: number;
  sso_required: number;
  max_storage_bytes: number | null;
  max_monthly_transfer_bytes: number | null;
  max_monthly_mails: number | null;
  max_members: number | null;
  created_at: number;
}

const RESERVED = new Set(["api", "assets", "l", "e", "r", "join", "setup", "signup", "operator", "login", "server"]);

export function checkSlug(slug: string): string {
  if (!/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/.test(slug) || RESERVED.has(slug)) throw new AppError(400, "INVALID_SLUG");
  return slug;
}

/** For organizations that nobody approved. The operator can change them for each one. */
const OPEN_SIGNUP_LIMITS = { storage: 5 * 1024 ** 3, transfer: 50 * 1024 ** 3, mails: 500, members: 20 };
const NO_LIMITS = { storage: null, transfer: null, mails: null, members: null };

export function insertTenant(db: Database, t: { id: string; slug: string; name: string }, limited: boolean, now: number): void {
  if (tenantBySlug(db, t.slug)) throw new AppError(409, "SLUG_TAKEN");
  db.query("INSERT INTO tenants (id, slug, name, max_storage_bytes, max_monthly_transfer_bytes, max_monthly_mails, max_members, created_at) VALUES ($id, $slug, $name, $storage, $transfer, $mails, $members, $now)")
    .run({ ...t, ...(limited ? OPEN_SIGNUP_LIMITS : NO_LIMITS), now });
}
export const tenantBySlug = (db: Database, slug: string) => db.query("SELECT * FROM tenants WHERE slug = $slug").get({ slug }) as Tenant | null;
export const tenantById = (db: Database, id: string) => db.query("SELECT * FROM tenants WHERE id = $id").get({ id }) as Tenant | null;
export const anyTenant = (db: Database): boolean => db.query("SELECT 1 FROM tenants LIMIT 1").get() !== null;
