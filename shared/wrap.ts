// Wrapping a secret for a public key: X-Wing (X25519 + ML-KEM-768), HKDF-SHA256, XChaCha20-Poly1305.
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js";
import { concat, randomBytes, utf8 } from "./bytes.ts";
import { assertPackageId, hkdf, label } from "./kdf.ts";

export type WrapPurpose = "sender" | "recipient" | "audit";
export interface WrapContext {
  purpose: WrapPurpose;
  packageId: Uint8Array;
}

export const PUBLIC_KEY_SIZE = 1216;
const KEM_CIPHERTEXT_SIZE = 1120;
const VERSION = 1;

/** nonce(24) || ciphertext. */
export function seal(key: Uint8Array, plain: Uint8Array, aad: Uint8Array): Uint8Array<ArrayBuffer> {
  const nonce = randomBytes(24);
  return concat(nonce, xchacha20poly1305(key, nonce, aad).encrypt(plain));
}

export function open(key: Uint8Array, box: Uint8Array, aad: Uint8Array): Uint8Array {
  if (box.length < 24 + 16) throw new Error("DECRYPTION_FAILED");
  try {
    return xchacha20poly1305(key, box.subarray(0, 24), aad).decrypt(box.subarray(24));
  } catch {
    throw new Error("DECRYPTION_FAILED");
  }
}

function infoOf(ctx: WrapContext): Uint8Array {
  assertPackageId(ctx.packageId);
  return concat(label("wrap"), utf8(ctx.purpose), new Uint8Array(1), ctx.packageId);
}

export function wrapFor(publicKey: Uint8Array, secret: Uint8Array, ctx: WrapContext): Uint8Array<ArrayBuffer> {
  if (publicKey.length !== PUBLIC_KEY_SIZE) throw new Error("INVALID_PUBLIC_KEY");
  const info = infoOf(ctx);
  const { cipherText, sharedSecret } = xwing.encapsulate(publicKey);
  const key = hkdf(sharedSecret, sha256(publicKey), info);
  return concat(new Uint8Array([VERSION]), cipherText, seal(key, secret, info));
}

export function unwrapWith(secretKey: Uint8Array, publicKey: Uint8Array, wrapped: Uint8Array, ctx: WrapContext): Uint8Array {
  if (wrapped[0] !== VERSION) throw new Error("UNSUPPORTED_FORMAT");
  if (wrapped.length < 1 + KEM_CIPHERTEXT_SIZE + 40) throw new Error("DECRYPTION_FAILED");
  const info = infoOf(ctx);
  const sharedSecret = xwing.decapsulate(wrapped.subarray(1, 1 + KEM_CIPHERTEXT_SIZE), secretKey);
  return open(hkdf(sharedSecret, sha256(publicKey), info), wrapped.subarray(1 + KEM_CIPHERTEXT_SIZE), info);
}
