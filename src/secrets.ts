import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** Encrypts a server-side secret for the database. `purpose` names the column and the organization, so values cannot be swapped. */
export function sealSecret(masterKey: Uint8Array, purpose: string, text: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", masterKey, iv).setAAD(Buffer.from(purpose));
  return Buffer.concat([iv, c.update(text, "utf8"), c.final(), c.getAuthTag()]).toString("base64");
}
export function openSecret(masterKey: Uint8Array, purpose: string, sealed: string): string {
  const b = Buffer.from(sealed, "base64");
  const d = createDecipheriv("aes-256-gcm", masterKey, b.subarray(0, 12)).setAAD(Buffer.from(purpose)).setAuthTag(b.subarray(-16));
  return Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString("utf8");
}
