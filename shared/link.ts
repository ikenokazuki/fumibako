// Link delivery: the link key travels after "#" and never reaches the server.
import { argon2id } from "@noble/hashes/argon2.js";
import { concat, randomBytes, utf8 } from "./bytes.ts";
import { assertPackageId, hkdf, label } from "./kdf.ts";
import { open, seal } from "./wrap.ts";

export const LINK_KEY_SIZE = 32;
export const PASSPHRASE_SALT_SIZE = 16;

export interface LinkKeys {
  /** Shown to the server to prove possession of the link; the server stores only its hash. */
  authToken: Uint8Array;
  wrapKey: Uint8Array;
}

export const newLinkKey = (): Uint8Array<ArrayBuffer> => randomBytes(LINK_KEY_SIZE);

export function deriveLink(linkKey: Uint8Array, packageId: Uint8Array, passphrase?: { text: string; salt: Uint8Array }): LinkKeys {
  if (linkKey.length !== LINK_KEY_SIZE) throw new Error("INVALID_LINK_KEY");
  assertPackageId(packageId);
  let secret: Uint8Array = linkKey;
  if (passphrase) {
    if (passphrase.salt.length !== PASSPHRASE_SALT_SIZE) throw new Error("INVALID_SALT");
    // NFKC, so full-width and half-width typing of the same passphrase match.
    secret = concat(linkKey, argon2id(utf8(passphrase.text.normalize("NFKC")), passphrase.salt, { t: 3, m: 65536, p: 1, dkLen: 32 }));
  }
  return {
    authToken: hkdf(secret, packageId, label("link-auth")),
    wrapKey: hkdf(secret, packageId, label("link-wrap")),
  };
}

/** Independent of the passphrase: the sender keeps only the link key and must be able to check enrollments with it. */
export function deriveEnrollKey(linkKey: Uint8Array, packageId: Uint8Array): Uint8Array {
  if (linkKey.length !== LINK_KEY_SIZE) throw new Error("INVALID_LINK_KEY");
  assertPackageId(packageId);
  return hkdf(linkKey, packageId, label("enroll"));
}

const aad = (packageId: Uint8Array) => concat(label("link-box"), packageId);
export const sealWithLink = (wrapKey: Uint8Array, secret: Uint8Array, packageId: Uint8Array) => seal(wrapKey, secret, aad(packageId));
export const openWithLink = (wrapKey: Uint8Array, box: Uint8Array, packageId: Uint8Array) => open(wrapKey, box, aad(packageId));

/** A first-time link's key, kept for the sender: to show the link again and to check who registered with it. */
const sentAad = (packageId: Uint8Array, email: string) => concat(label("sent-enroll-box"), packageId, utf8(email.toLowerCase()));
export const sealEnrollKey = (boxKey: Uint8Array, linkKey: Uint8Array, packageId: Uint8Array, email: string) => seal(boxKey, linkKey, sentAad(packageId, email));
export const openEnrollKey = (boxKey: Uint8Array, box: Uint8Array, packageId: Uint8Array, email: string) => open(boxKey, box, sentAad(packageId, email));
