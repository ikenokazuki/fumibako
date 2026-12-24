import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const newId = (): string => Bun.randomUUIDv7();
/** 16 random bytes: package and grant ids, unguessable and used as the HKDF salt. */
export const newPublicId = (): string => randomBytes(16).toString("base64url");
export const newToken = (): string => randomBytes(32).toString("base64url");
export const hashToken = (token: string | Uint8Array): string => createHash("sha256").update(token).digest("hex");
export function sameHash(a: string, b: string): boolean {
  return a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
