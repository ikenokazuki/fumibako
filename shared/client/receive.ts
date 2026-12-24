import { fromBase64Url, toBase64Url } from "../bytes.ts";
import type { Identity } from "../identity.ts";
import { deriveFileKey } from "../kdf.ts";
import { deriveLink, LINK_KEY_SIZE, openWithLink } from "../link.ts";
import { openManifest, type Manifest } from "../manifest.ts";
import { decryptStream } from "../stream.ts";
import { unwrapWith, type WrapPurpose } from "../wrap.ts";
import { Api, ApiError } from "./api.ts";

export interface LinkInfo {
  kind: "link" | "enroll";
  tenantId: string;
  packageId: string;
  orgName: string;
  senderName: string;
  audited: boolean;
  expiresAt: number;
  size: number;
  salt: string | null;
  /** This first-time link was used; the package now opens with the passkey. */
  enrolled: boolean;
}
export interface OpenedReply {
  packageId: string;
  manifest: string;
  wrapped: string;
  ticket: string;
}
export interface OpenedPackage {
  packageId: Uint8Array;
  packageKey: Uint8Array;
  manifest: Manifest;
  ticket: string;
}

/** Mail programs sometimes cut a link at "#" or in the middle of the key. Checked before anything is sent. */
export function parseLinkKey(hash: string): Uint8Array {
  let key: Uint8Array;
  try {
    key = fromBase64Url(hash.replace(/^#/, ""));
  } catch {
    throw new ApiError(0, "LINK_INCOMPLETE");
  }
  if (key.length !== LINK_KEY_SIZE) throw new ApiError(0, "LINK_INCOMPLETE");
  return key;
}

export function parseLink(text: string): { origin: string; kind: "l" | "e"; grantId: string; linkKey: Uint8Array } {
  const url = URL.parse(text.trim());
  const m = url && /^\/(l|e)\/([A-Za-z0-9_-]{22})$/.exec(url.pathname);
  if (!url || !m) throw new ApiError(0, "LINK_INVALID");
  return { origin: url.origin, kind: m[1] as "l" | "e", grantId: m[2]!, linkKey: parseLinkKey(url.hash) };
}

export function openReply(r: OpenedReply, packageKey: Uint8Array): OpenedPackage {
  const packageId = fromBase64Url(r.packageId);
  return { packageId, packageKey, manifest: openManifest(packageKey, packageId, fromBase64Url(r.manifest)), ticket: r.ticket };
}

export async function openLink(api: Api, grantId: string, linkKey: Uint8Array, info: LinkInfo, passphrase?: string): Promise<OpenedPackage> {
  const id = fromBase64Url(info.packageId);
  const keys = deriveLink(linkKey, id, info.salt ? { text: passphrase ?? "", salt: fromBase64Url(info.salt) } : undefined);
  const r = await api.json<OpenedReply>("POST", `/links/${grantId}/open`, { authToken: toBase64Url(keys.authToken) });
  return openReply({ ...r, packageId: info.packageId }, openWithLink(keys.wrapKey, fromBase64Url(r.wrapped), id));
}

export function openWithIdentity(r: OpenedReply, me: Identity, purpose: WrapPurpose): OpenedPackage {
  return openReply(r, unwrapWith(me.secretKey, me.publicKey, fromBase64Url(r.wrapped), { purpose, packageId: fromBase64Url(r.packageId) }));
}

/** Plaintext of one file. The stream fails, rather than ends early, if anything was changed or cut. */
export async function downloadFile(api: Api, p: OpenedPackage, index: number, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
  const file = p.manifest.files[index];
  if (!file) throw new ApiError(404, "NOT_FOUND");
  const res = await api.raw("GET", `/downloads/files/${index}`, { headers: { authorization: `Bearer ${p.ticket}` }, signal });
  let seen = 0;
  return res.body!.pipeThrough(decryptStream(deriveFileKey(p.packageKey, p.packageId, index))).pipeThrough(new TransformStream({
    transform(chunk, c) {
      seen += chunk.length;
      c.enqueue(chunk);
    },
    flush() {
      if (seen !== file.size) throw new Error("DECRYPTION_FAILED");
    },
  }));
}
