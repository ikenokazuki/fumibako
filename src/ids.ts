import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** UUID version 7: starts with the time, so newer rows sort last. */
export function newId(): string {
  const b = randomBytes(16);
  b.writeUIntBE(Date.now(), 0, 6);
  b[6] = (b[6]! & 0x0f) | 0x70;
  b[8] = (b[8]! & 0x3f) | 0x80;
  return b.toString("hex").replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, "$1-$2-$3-$4-$5");
}
/** 16 random bytes: package and grant ids, unguessable and used as the HKDF salt. */
export const newPublicId = (): string => randomBytes(16).toString("base64url");
export const newToken = (): string => randomBytes(32).toString("base64url");
export const hashToken = (token: string | Uint8Array): string => createHash("sha256").update(token).digest("hex");
export function sameHash(a: string, b: string): boolean {
  return a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
