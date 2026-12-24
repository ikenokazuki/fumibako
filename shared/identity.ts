// Keys that come from a passkey. The PRF output and every secret key stay in the client.
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js";
import { concat, equalBytes, utf8 } from "./bytes.ts";
import { assertPackageId, hkdf, label } from "./kdf.ts";
import { PUBLIC_KEY_SIZE } from "./wrap.ts";

/** Input of the WebAuthn PRF extension. Fixed: changing it changes every key. */
export const PRF_SALT: Uint8Array = sha256(utf8("fumibako/prf/v1"));

export type IdentityPurpose = "member" | "recipient" | "audit";
export interface Identity {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

const NO_SALT = new Uint8Array(0);

/** The organization id is part of the key, so organizations cannot match the same person by public key. */
export function deriveIdentity(prfOutput: Uint8Array, purpose: IdentityPurpose, tenantId: string): Identity {
  if (prfOutput.length !== 32) throw new Error("INVALID_PRF_OUTPUT");
  const seed = hkdf(prfOutput, NO_SALT, concat(label("user-key"), utf8(purpose), new Uint8Array(1), utf8(tenantId)));
  const { publicKey, secretKey } = xwing.keygen(seed);
  return { publicKey, secretKey };
}

/** Encrypts the sender's list of recipient key fingerprints. */
export function derivePinKey(prfOutput: Uint8Array, tenantId: string): Uint8Array {
  if (prfOutput.length !== 32) throw new Error("INVALID_PRF_OUTPUT");
  return hkdf(prfOutput, NO_SALT, concat(label("pins"), utf8(tenantId)));
}

/**
 * Encrypts the keys of first-time links for the sender. A key that only the sender's client has, not the sender's public
 * key: anyone could encrypt to that, and then prove any recipient key with a link key of their own.
 */
export function deriveEnrollBoxKey(prfOutput: Uint8Array, tenantId: string): Uint8Array {
  if (prfOutput.length !== 32) throw new Error("INVALID_PRF_OUTPUT");
  return hkdf(prfOutput, NO_SALT, concat(label("sent-enroll"), utf8(tenantId)));
}

export interface EnrollmentClaim {
  tenantId: string;
  packageId: Uint8Array;
  email: string;
  publicKey: Uint8Array;
}

/** Proves that the holder of the link key registered this public key. The server cannot make it. */
export function enrollmentTag(enrollKey: Uint8Array, c: EnrollmentClaim): Uint8Array {
  assertPackageId(c.packageId);
  if (c.publicKey.length !== PUBLIC_KEY_SIZE) throw new Error("INVALID_PUBLIC_KEY");
  if (c.tenantId.includes("\0") || c.email.includes("\0")) throw new Error("INVALID_CLAIM");
  const zero = new Uint8Array(1);
  return hmac(sha256, enrollKey, concat(label("enrollment"), utf8(c.tenantId), zero, c.packageId, utf8(c.email.toLowerCase()), zero, c.publicKey));
}

export function verifyEnrollmentTag(enrollKey: Uint8Array, c: EnrollmentClaim, tag: Uint8Array): boolean {
  return equalBytes(enrollmentTag(enrollKey, c), tag);
}

export const fingerprint = (publicKey: Uint8Array): Uint8Array => sha256(publicKey);

/** 30 decimal digits in groups of 5, for two people to compare. Long enough that nobody can search for a second key with the same number. */
export function confirmationNumber(publicKey: Uint8Array): string {
  const h = sha256(concat(label("confirm"), publicKey));
  const view = new DataView(h.buffer, h.byteOffset);
  const n = ((view.getBigUint64(0) << 64n) | view.getBigUint64(8)) % 10n ** 30n;
  return n.toString().padStart(30, "0").replace(/(\d{5})(?=\d)/g, "$1 ");
}
