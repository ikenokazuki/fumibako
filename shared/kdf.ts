import { hkdf as nobleHkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concat, u32be, utf8 } from "./bytes.ts";

/** Every derivation label starts with the format version, so v1 keys never collide with a later format. */
export const label = (name: string): Uint8Array<ArrayBuffer> => utf8(`fumibako/v1/${name}`);

export function hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length = 32): Uint8Array {
  return nobleHkdf(sha256, ikm, salt, info, length);
}

export function assertPackageId(id: Uint8Array): void {
  if (id.length !== 16) throw new Error("INVALID_PACKAGE_ID");
}

export function deriveFileKey(packageKey: Uint8Array, packageId: Uint8Array, index: number): Uint8Array {
  assertPackageId(packageId);
  return hkdf(packageKey, packageId, concat(label("file"), u32be(index)));
}

export function deriveManifestKey(packageKey: Uint8Array, packageId: Uint8Array): Uint8Array {
  assertPackageId(packageId);
  return hkdf(packageKey, packageId, label("manifest"));
}
