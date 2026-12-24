import type { Database } from "bun:sqlite";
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

export function insertTenant(db: Database, t: { id: string; slug: string; name: string }, now: number): void {
  if (tenantBySlug(db, t.slug)) throw new AppError(409, "SLUG_TAKEN");
  db.query("INSERT INTO tenants (id, slug, name, created_at) VALUES ($id, $slug, $name, $now)").run({ ...t, now });
}
export const tenantBySlug = (db: Database, slug: string) => db.query("SELECT * FROM tenants WHERE slug = $slug").get({ slug }) as Tenant | null;
export const tenantById = (db: Database, id: string) => db.query("SELECT * FROM tenants WHERE id = $id").get({ id }) as Tenant | null;
export const anyTenant = (db: Database): boolean => db.query("SELECT 1 FROM tenants LIMIT 1").get() !== null;
