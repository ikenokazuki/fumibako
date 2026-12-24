import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import { findSession, isRecent, SESSION_MAX, type Session } from "../auth/sessions.ts";
import type { OidcFetch } from "../auth/oidc.ts";
import type { BlobStore } from "../blobs/store.ts";
import type { Config } from "../config.ts";
import type { Database } from "../db/sqlite.ts";
import { AppError } from "../errors.ts";
import { MAX_BODY } from "../limits.ts";
import type { Mailer } from "../mail/mailer.ts";
import type { Lookup } from "../net/public-address.ts";
import { Scope } from "../tenants/scope.ts";

export interface Deps {
  db: Database;
  config: Config;
  blobs: BlobStore;
  now: () => number;
  mailer: Mailer;
  lookup: Lookup;
  oidcFetch: OidcFetch;
  /** One-time token printed at startup while no organization exists. */
  setupToken: string | null;
}
export type Env = { Variables: { session: Session; scope: Scope }; Bindings: { peerIp?: string } };
export type Ctx = Context<Env>;

const cookieName = (config: Config) => (config.secureCookies ? "__Host-fumibako" : "fumibako");

export function setSessionCookie(c: Context, config: Config, token: string | null): void {
  setCookie(c, cookieName(config), token ?? "", {
    path: "/", httpOnly: true, secure: config.secureCookies, sameSite: "Strict", maxAge: token ? SESSION_MAX / 1000 : 0,
  });
}

const tooLarge = (): never => { throw new AppError(413, "BODY_TOO_LARGE"); };
/** Routes that need no sign-in read small bodies only; otherwise a few open connections could fill the memory. */
export const smallBody = bodyLimit({ maxSize: 64 * 1024, onError: tooLarge });
/** For parts, manifests and pinned keys, after it is known who is asking. */
export const largeBody = bodyLimit({ maxSize: MAX_BODY, onError: tooLarge });

/** `owner`: owners only. `recent`: the passkey was used within 5 minutes, for changes that outlive a stolen session. */
export function requireMember(deps: Deps, need: { owner?: boolean; recent?: boolean; operator?: boolean } = {}): MiddlewareHandler<Env> {
  return async (c, next) => {
    const token = getCookie(c, cookieName(deps.config));
    const session = token ? findSession(deps.db, token, deps.now()) : null;
    if (!session) throw new AppError(401, "LOGIN_REQUIRED");
    if (session.tenant.status !== "active") throw new AppError(403, "ORG_SUSPENDED");
    if (need.owner && session.member.role !== "owner") throw new AppError(403, "OWNER_REQUIRED");
    if (need.operator && !session.member.is_operator) throw new AppError(404, "NOT_FOUND");
    if (need.recent && !isRecent(session, deps.now())) throw new AppError(403, "REAUTH_REQUIRED");
    c.set("session", session);
    c.set("scope", new Scope(deps.db, session.tenant.id));
    return largeBody(c, next);
  };
}

export function clientIp(c: Context<Env>, trustedProxies: string[]): string {
  const clean = (ip: string) => ip.trim().toLowerCase().replace(/^::ffff:/, "");
  const peer = clean(c.env?.peerIp ?? "");
  if (!trustedProxies.includes(peer)) return peer || "unknown";
  // Right to left: everything left of the first untrusted hop was written by the client.
  const hops = (c.req.header("x-forwarded-for") ?? "").split(",").map(clean).filter(Boolean);
  return hops.findLast((h) => !trustedProxies.includes(h)) ?? peer;
}

export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(private readonly max: number, private readonly windowMs: number) {}
  blocked(key: string, now: number): boolean {
    return (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs).length >= this.max;
  }
  /** Throws 429 once `max` hits fall inside the window. */
  hit(key: string, now: number): void {
    const recent = (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs);
    if (recent.length >= this.max) throw new AppError(429, "TOO_MANY_REQUESTS");
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.every((t) => t <= now - this.windowMs)) this.hits.delete(k);
  }
}

type Fields<T> = { [K in keyof T]: (value: unknown) => T[K] };
/** Reads a JSON body and checks each field; unknown fields are ignored. */
export async function body<T>(c: Context, fields: Fields<T>): Promise<T> {
  const raw = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (typeof raw !== "object" || raw === null) throw new AppError(400, "INVALID_BODY");
  const out = {} as T;
  for (const k in fields) {
    try {
      out[k] = fields[k](raw[k]);
    } catch (e) {
      throw e instanceof AppError ? e : new AppError(400, `INVALID_${k.replace(/[A-Z]/g, "_$&").toUpperCase()}`);
    }
  }
  return out;
}
const fail = (): never => { throw new Error(); };
export const str = (max: number, min = 1) => (v: unknown): string => {
  if (typeof v !== "string") return fail();
  const s = v.trim();
  return s.length >= min && s.length <= max && !/[\u0000-\u001f\u007f]/.test(s) ? s : fail();
};
export const int = (min: number, max: number) => (v: unknown): number => (Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : fail());
export const bool = (v: unknown): boolean => (typeof v === "boolean" ? v : fail());
export const obj = <T>(v: unknown): T => (typeof v === "object" && v !== null ? (v as T) : fail());
export const oneOf = <T extends string>(...xs: T[]) => (v: unknown): T => (xs.includes(v as T) ? (v as T) : fail());
export const optional = <T>(f: (v: unknown) => T) => (v: unknown): T | null => (v === undefined || v === null ? null : f(v));
export const list = <T>(f: (v: unknown) => T, max: number) => (v: unknown): T[] => (Array.isArray(v) && v.length <= max ? v.map(f) : fail());
export const bytes = (min: number, max = min) => (v: unknown): Uint8Array => {
  if (typeof v !== "string" || !/^[A-Za-z0-9_-]*$/.test(v)) return fail();
  const b = new Uint8Array(Buffer.from(v, "base64url"));
  return b.length >= min && b.length <= max ? b : fail();
};
/** ASCII addresses only: a look-alike letter must not pass for a known recipient. */
export const email = (v: unknown): string => {
  const s = str(254, 3)(v).toLowerCase();
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(s) ? s : fail();
};
