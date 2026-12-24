import { concat, utf8 } from "./bytes.ts";
import { deriveManifestKey, label } from "./kdf.ts";
import { open, seal } from "./wrap.ts";

export interface ManifestFile {
  name: string;
  size: number;
  type: string;
}
export interface Manifest {
  v: 1;
  message: string;
  files: ManifestFile[];
}

const aad = (packageId: Uint8Array) => concat(label("manifest"), packageId);

export function sealManifest(packageKey: Uint8Array, packageId: Uint8Array, m: Manifest): Uint8Array<ArrayBuffer> {
  return seal(deriveManifestKey(packageKey, packageId), utf8(JSON.stringify(m)), aad(packageId));
}

function isManifest(x: unknown): x is Manifest {
  const m = x as Manifest;
  return (
    typeof m === "object" && m !== null && m.v === 1 && typeof m.message === "string" && Array.isArray(m.files) &&
    m.files.every((f) => typeof f?.name === "string" && Number.isSafeInteger(f.size) && f.size >= 0 && typeof f.type === "string")
  );
}

export function openManifest(packageKey: Uint8Array, packageId: Uint8Array, box: Uint8Array): Manifest {
  const plain = open(deriveManifestKey(packageKey, packageId), box, aad(packageId));
  const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plain));
  if (!isManifest(parsed)) throw new Error("INVALID_MANIFEST");
  return parsed;
}
