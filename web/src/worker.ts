// Encrypts and decrypts away from the page, so the page stays responsive.
import { Api, ApiError } from "../../shared/client/api.ts";
import { downloadFile, openLink, type LinkInfo, type OpenedPackage } from "../../shared/client/receive.ts";
import { prepareTargets, sendPackage, type SendContext, type SendRequest, type Targets } from "../../shared/client/send.ts";
import { TEMP } from "./lib/save.ts";

export interface Jobs {
  send: { in: { ctx: SendContext; request: Omit<SendRequest, "files" | "onProgress" | "signal"> & { files: File[] } }; out: Awaited<ReturnType<typeof sendPackage>> };
  open: { in: { grantId: string; linkKey: Uint8Array; info: LinkInfo; passphrase: string | undefined }; out: OpenedPackage };
  addTargets: { in: { packageId: string; packageKey: Uint8Array; senderPublicKey: Uint8Array; targets: Targets }; out: ReturnType<ReturnType<typeof prepareTargets>["urls"]> };
  download: { in: { pkg: OpenedPackage; index: number }; out: Blob };
}
export type Reply = { done: unknown } | { progress: [number, number] } | { error: { code: string; status: number } };

const api = new Api(self.location.origin);
const reply = (r: Reply) => self.postMessage(r);

interface SyncHandle { write(b: Uint8Array): number; flush(): void; close(): void }

/**
 * Writes to the browser's private storage first, so a large file does not have to fit in memory. The page gets the file
 * only after the last chunk was verified. In private windows without that storage, memory is used.
 */
async function download({ pkg, index }: Jobs["download"]["in"]): Promise<Blob> {
  const file = pkg.manifest.files[index]!;
  const reader = (await downloadFile(api, pkg, index)).getReader();
  const root = await navigator.storage?.getDirectory?.().catch(() => null);
  const name = `${TEMP}${crypto.randomUUID()}`;
  const handle = await root?.getFileHandle(name, { create: true }).catch(() => null);
  const out = (await (handle as unknown as { createSyncAccessHandle?: () => Promise<SyncHandle> })?.createSyncAccessHandle?.().catch(() => null)) ?? null;
  const memory: BlobPart[] = [];
  let seen = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (out) {
        for (let at = 0; at < value.length; ) at += out.write(value.subarray(at));
      } else memory.push(value as Uint8Array<ArrayBuffer>);
      seen += value.length;
      reply({ progress: [seen, file.size] });
    }
    out?.flush();
    out?.close();
    // Always a plain download type: the page must never open a received file as part of this site.
    const type = "application/octet-stream";
    return out ? (await handle!.getFile()).slice(0, seen, type) : new Blob(memory, { type });
  } catch (e) {
    await reader.cancel().catch(() => {});
    out?.close();
    if (handle) await root!.removeEntry(name).catch(() => {});
    throw (e as Error).name === "QuotaExceededError" ? new ApiError(0, "DISK_FULL") : e;
  }
}

const jobs: { [K in keyof Jobs]: (i: Jobs[K]["in"]) => Promise<Jobs[K]["out"]> } = {
  send: ({ ctx, request }) => sendPackage(api, ctx, { ...request, onProgress: (sent, total) => reply({ progress: [sent, total] }) }),
  open: (i) => openLink(api, i.grantId, i.linkKey, i.info, i.passphrase),
  addTargets: async (i) => {
    const t = prepareTargets(api.origin, i.packageId, i.packageKey, i.senderPublicKey, i.targets);
    return t.urls(await api.json("POST", `/packages/${i.packageId}/grants`, t.body));
  },
  download,
};

self.onmessage = async (e: MessageEvent<{ job: keyof Jobs; input: never }>) => {
  try {
    reply({ done: await jobs[e.data.job](e.data.input) });
  } catch (err) {
    const known = err instanceof ApiError;
    reply({ error: { code: known ? err.code : (err as Error).name === "NotReadableError" ? "FILE_CHANGED" : /^[A-Z_]+$/.test((err as Error).message) ? (err as Error).message : "UNEXPECTED", status: known ? err.status : 0 } });
  }
};
