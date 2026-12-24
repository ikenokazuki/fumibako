import { newId } from "../ids.ts";
import type { Scope } from "../tenants/scope.ts";

export type EventKind =
  | "org_created" | "member_joined" | "member_removed" | "invite_created"
  | "package_sent" | "package_revoked" | "package_opened" | "recipient_enrolled"
  | "audit_enabled" | "audit_disabled" | "audit_opened"
  | "sso_changed" | "mail_changed" | "api_token_created" | "api_token_revoked" | "package_reported";

/** `detail` must never hold a key, a token, a file name or anything after "#". */
export function recordEvent(s: Scope, e: { kind: EventKind; actor: string; packageId?: string; detail?: Record<string, string | number> }, now: number): void {
  s.run("INSERT INTO events (id, tenant_id, package_id, actor, kind, detail, at) VALUES ($id, $t, $packageId, $actor, $kind, $detail, $now)", {
    id: newId(), packageId: e.packageId ?? null, actor: e.actor, kind: e.kind, detail: JSON.stringify(e.detail ?? {}), now,
  });
}
