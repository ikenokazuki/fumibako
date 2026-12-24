// OpenID Connect sign-in (authorization code with PKCE). It proves who someone is; file keys still need the passkey.
import { createHash } from "node:crypto";
import type { Config } from "../config.ts";
import { AppError } from "../errors.ts";
import { assertPublicHost, type Lookup } from "../net/public-address.ts";

export interface Discovery { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string }
export type OidcFetch = (url: string, init?: RequestInit) => Promise<Response>;
const ALGORITHMS = {
  RS256: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
  ES256: { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" },
} as const;
const SKEW = 60;

export const pkceChallenge = (verifier: string): string => createHash("sha256").update(verifier).digest("base64url");

/** Counts while reading: a small compressed answer can unpack to gigabytes. */
async function readLimited(res: Response, max: number): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > max) throw new Error("TOO_LARGE");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export class OidcClient {
  constructor(private readonly config: Config, private readonly lookup: Lookup, private readonly fetcher: OidcFetch) {}

  /** On a shared server an organization's identity provider must be on the public internet; a private server may use its own. */
  private async request<T>(url: string, init: RequestInit = {}): Promise<T> {
    const u = URL.parse(url);
    if (u?.protocol !== "https:" || u.username || u.password) throw new AppError(400, "SSO_PROVIDER_INVALID");
    if (this.config.signup !== "closed") {
      if (u.port) throw new AppError(400, "SSO_PROVIDER_INVALID");
      await assertPublicHost(u.hostname.replace(/^\[|\]$/g, ""), this.lookup);
    }
    const res = await this.fetcher(url, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (!res?.ok) throw new AppError(502, "SSO_PROVIDER_FAILED");
    try {
      return JSON.parse(await readLimited(res, 512 * 1024)) as T;
    } catch {
      throw new AppError(502, "SSO_PROVIDER_FAILED");
    }
  }

  async discover(issuer: string): Promise<Discovery> {
    const d = await this.request<Discovery>(`${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`);
    if (d.issuer !== issuer || URL.parse(d.authorization_endpoint ?? "")?.protocol !== "https:" || !d.token_endpoint || !d.jwks_uri) throw new AppError(400, "SSO_PROVIDER_INVALID");
    return d;
  }

  async exchange(d: Discovery, p: { clientId: string; clientSecret: string; code: string; redirectUri: string; verifier: string; nonce: string }, now: number): Promise<{ email: string; name: string | null }> {
    const tokens = await this.request<{ id_token?: string }>(d.token_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${Buffer.from(`${encodeURIComponent(p.clientId)}:${encodeURIComponent(p.clientSecret)}`).toString("base64")}` },
      body: new URLSearchParams({ grant_type: "authorization_code", code: p.code, redirect_uri: p.redirectUri, code_verifier: p.verifier }).toString(),
    });
    return this.verify(d, tokens.id_token ?? "", p.clientId, p.nonce, now);
  }

  private async verify(d: Discovery, idToken: string, clientId: string, nonce: string, now: number): Promise<{ email: string; name: string | null }> {
    const bad = () => new AppError(401, "SSO_TOKEN_INVALID");
    const [h, b, sig, extra] = idToken.split(".");
    if (!h || !b || !sig || extra !== undefined) throw bad();
    let header: { alg?: string; kid?: string };
    let claims: Record<string, unknown>;
    try {
      header = JSON.parse(Buffer.from(h, "base64url").toString());
      claims = JSON.parse(Buffer.from(b, "base64url").toString());
    } catch {
      throw bad();
    }
    // Only these two: "none" and the HMAC family would let anyone, or the client secret, sign.
    const alg = Object.hasOwn(ALGORITHMS, header.alg ?? "") ? ALGORITHMS[header.alg as keyof typeof ALGORITHMS] : null;
    if (!alg) throw bad();
    const { keys } = await this.request<{ keys: (JsonWebKey & { kid?: string; use?: string })[] }>(d.jwks_uri);
    const kty = header.alg === "RS256" ? "RSA" : "EC";
    const candidates = (keys ?? []).filter((k) => k.kty === kty && (k.use ?? "sig") === "sig" && (header.kid === undefined || k.kid === header.kid));
    let ok = false;
    for (const { kty: t, n, e, crv, x, y } of candidates) {
      const jwk = t === "RSA" ? { kty: t, n, e } : { kty: t, crv, x, y };
      const key = await crypto.subtle.importKey("jwk", jwk as JsonWebKey, alg, false, ["verify"]).catch(() => null);
      if (key && (await crypto.subtle.verify(alg, key, Buffer.from(sig, "base64url"), Buffer.from(`${h}.${b}`)))) ok = true;
    }
    const aud = Array.isArray(claims["aud"]) ? claims["aud"] : [claims["aud"]];
    const seconds = now / 1000;
    if (!ok || claims["iss"] !== d.issuer || !aud.includes(clientId) || (aud.length > 1 && claims["azp"] !== clientId) || claims["nonce"] !== nonce ||
      typeof claims["exp"] !== "number" || claims["exp"] < seconds - SKEW || (typeof claims["iat"] === "number" && claims["iat"] > seconds + SKEW)) throw bad();
    if (claims["email_verified"] !== true || typeof claims["email"] !== "string") throw new AppError(403, "SSO_EMAIL_UNVERIFIED");
    return { email: claims["email"].toLowerCase(), name: typeof claims["name"] === "string" ? claims["name"].slice(0, 80) : null };
  }
}
