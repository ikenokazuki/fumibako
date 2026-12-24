import { fromBase64Url, randomBytes, toBase64Url } from "../bytes.ts";
import { sha256 } from "@noble/hashes/sha2.js";
import { deriveFileKey } from "../kdf.ts";
import { deriveLink, newLinkKey, sealWithLink } from "../link.ts";
import { sealManifest } from "../manifest.ts";
import { ciphertextLength, encryptStream } from "../stream.ts";
import { wrapFor } from "../wrap.ts";
import { Api, ApiError } from "./api.ts";

export interface SourceFile {
  name: string;
  type: string;
  size: number;
  stream(): ReadableStream<Uint8Array>;
}
export interface SendContext {
  tenantId: string;
  publicKey: string;
  partSize: number;
  auditKeys: { id: string; publicKey: string; owner: string }[];
}
export interface LinkRequest {
  label?: string | null;
  passphrase?: string | null;
  maxOpens?: number | null;
}
export interface Targets {
  links: LinkRequest[];
  /** Addresses that have no trusted key yet: each gets a link that carries the key. */
  enrolls: string[];
  /** Recipients whose key this sender has checked. */
  recipients: { id: string; publicKey: Uint8Array }[];
}
export interface SentTargets {
  links: { url: string; label: string | null }[];
  enrolls: { url: string; email: string }[];
}
export interface SendRequest extends Targets {
  files: SourceFile[];
  message: string;
  expiresInDays: number;
  notify: boolean;
  /** Defaults to the key the server reports; the web client passes the one it derived from the passkey. */
  senderPublicKey?: Uint8Array;
  onProgress?: (sentBytes: number, totalBytes: number) => void;
  signal?: AbortSignal;
}

const RETRY_DELAYS = [1000, 3000, 9000];

/** Wraps the package key for every target. Shared by sending and by adding targets later. */
export function prepareTargets(origin: string, packageId: string, packageKey: Uint8Array, senderPublicKey: Uint8Array, t: Targets) {
  const id = fromBase64Url(packageId);
  const link = (passphrase?: string | null) => {
    const linkKey = newLinkKey();
    const salt = passphrase ? randomBytes(16) : null;
    const keys = deriveLink(linkKey, id, passphrase && salt ? { text: passphrase, salt } : undefined);
    return {
      linkKey,
      fields: {
        authHash: toBase64Url(sha256(keys.authToken)),
        wrapped: toBase64Url(sealWithLink(keys.wrapKey, packageKey, id)),
        senderWrapped: toBase64Url(wrapFor(senderPublicKey, linkKey, { purpose: "sender", packageId: id })),
      },
      salt: salt && toBase64Url(salt),
    };
  };
  const links = t.links.map((r) => ({ r, ...link(r.passphrase) }));
  const enrolls = t.enrolls.map((email) => ({ email, ...link() }));
  return {
    body: {
      links: links.map((l) => ({ ...l.fields, salt: l.salt, label: l.r.label || null, maxOpens: l.r.maxOpens ?? null })),
      enrolls: enrolls.map((e) => ({ ...e.fields, email: e.email })),
      recipients: t.recipients.map((r) => ({ recipientId: r.id, wrapped: toBase64Url(wrapFor(r.publicKey, packageKey, { purpose: "recipient", packageId: id })) })),
    },
    /** Builds the URLs once the server has assigned the ids. */
    urls: (ids: { links: string[]; enrolls: string[] }): SentTargets => ({
      links: links.map((l, i) => ({ url: `${origin}/l/${ids.links[i]}#${toBase64Url(l.linkKey)}`, label: l.r.label || null })),
      enrolls: enrolls.map((e, i) => ({ url: `${origin}/e/${ids.enrolls[i]}#${toBase64Url(e.linkKey)}`, email: e.email })),
    }),
  };
}

async function putPart(api: Api, path: string, data: Uint8Array<ArrayBuffer>, signal: AbortSignal | undefined, delays: number[]): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await api.raw("PUT", path, { body: data, headers: { "content-type": "application/octet-stream" }, signal });
      return;
    } catch (e) {
      const temporary = e instanceof ApiError && (e.status === 0 || e.status >= 500);
      const delay = delays[attempt];
      if (!temporary || delay === undefined) throw e;
      await new Promise((r) => setTimeout(r, delay));
      signal?.throwIfAborted();
    }
  }
}

export async function sendPackage(api: Api, ctx: SendContext, r: SendRequest, retryDelays = RETRY_DELAYS): Promise<SentTargets & { packageId: string }> {
  const senderPublicKey = r.senderPublicKey ?? fromBase64Url(ctx.publicKey);
  const sizes = r.files.map((f) => ciphertextLength(f.size));
  const total = sizes.reduce((a, b) => a + b, 0);
  const { id, partSize } = await api.json<{ id: string; partSize: number }>("POST", "/packages", { sizes, expiresInDays: r.expiresInDays, notify: r.notify }, r.signal);
  const packageId = fromBase64Url(id);
  const packageKey = randomBytes(32);
  let sent = 0;
  for (const [idx, file] of r.files.entries()) {
    const buffer = new Uint8Array(partSize);
    let used = 0;
    let part = 0;
    const flush = async () => {
      await putPart(api, `/packages/${id}/files/${idx}/parts/${part++}`, buffer.slice(0, used), r.signal, retryDelays);
      sent += used;
      used = 0;
      r.onProgress?.(sent, total);
    };
    let read = 0;
    const counted = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, c) {
        read += chunk.length;
        c.enqueue(chunk);
      },
    });
    const reader = file.stream().pipeThrough(counted).pipeThrough(encryptStream(deriveFileKey(packageKey, packageId, idx))).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (let at = 0; at < value.length; ) {
          if (used === partSize) await flush();
          const n = Math.min(partSize - used, value.length - at);
          buffer.set(value.subarray(at, at + n), used);
          used += n;
          at += n;
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    // The file changed on disk after it was chosen.
    if (read !== file.size) throw new ApiError(0, "FILE_CHANGED");
    await flush();
  }
  const manifest = sealManifest(packageKey, packageId, { v: 1, message: r.message, files: r.files.map(({ name, size, type }) => ({ name, size, type })) });
  const targets = prepareTargets(api.origin, id, packageKey, senderPublicKey, r);
  const ids = await api.json<{ links: string[]; enrolls: string[] }>("POST", `/packages/${id}/finalize`, {
    manifest: toBase64Url(manifest),
    senderWrapped: toBase64Url(wrapFor(senderPublicKey, packageKey, { purpose: "sender", packageId })),
    audit: ctx.auditKeys.map((a) => ({ keyId: a.id, wrapped: toBase64Url(wrapFor(fromBase64Url(a.publicKey), packageKey, { purpose: "audit", packageId })) })),
    ...targets.body,
  }, r.signal);
  return { packageId: id, ...targets.urls(ids) };
}
