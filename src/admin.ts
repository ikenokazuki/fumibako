import type { Database } from "./db/sqlite.ts";
import { hashToken, newId, newToken } from "./ids.ts";
import { DAY } from "./limits.ts";
import { Scope } from "./tenants/scope.ts";
import { tenantBySlug } from "./tenants/store.ts";

export const ADMIN_USAGE = `Commands for the person who runs the server:
  owner-invite <organization> <address>   print a one-time link that makes this address an owner (also after a lost passkey)
  disable-sso <organization>              stop requiring single sign-on`;

/** Works on the database directly and is safe while the server runs. */
export function runAdmin(db: Database, origin: string, args: string[], now: number): string {
  const [command, slug = "", address = ""] = args;
  const t = tenantBySlug(db, slug);
  if (!t) throw new Error(`No organization named "${slug}"`);
  if (command === "disable-sso") {
    db.query("UPDATE tenants SET sso_required = 0 WHERE id = $id").run({ id: t.id });
    return "Single sign-on is no longer required.";
  }
  if (command !== "owner-invite" || !/^\S+@\S+\.\S+$/.test(address)) throw new Error(ADMIN_USAGE);
  const s = new Scope(db, t.id);
  const token = newToken();
  s.transaction(() => {
    s.run("DELETE FROM invites WHERE tenant_id = $t AND email = $email AND used_at IS NULL", { email: address.toLowerCase() });
    s.run("INSERT INTO invites (id, tenant_id, email, role, token_hash, expires_at, created_at) VALUES ($id, $t, $email, 'owner', $hash, $expires, $now)", { id: newId(), email: address.toLowerCase(), hash: hashToken(token), expires: now + DAY, now });
  });
  return `${origin}/join#${token}`;
}
