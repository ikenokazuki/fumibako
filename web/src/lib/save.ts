export const TEMP = "received-";

const KEEP = 60 * 60_000;

export function saveBlob(blob: Blob, name: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  // The browser does not say when it has finished copying; the temporary file itself goes at a later visit.
  setTimeout(() => URL.revokeObjectURL(a.href), KEEP);
}

/** Removes decrypted copies that earlier downloads left in the browser's private storage. */
export async function removeOldCopies(): Promise<void> {
  try {
    const root = await navigator.storage.getDirectory();
    for await (const [name, h] of (root as unknown as { entries(): AsyncIterable<[string, FileSystemFileHandle]> }).entries()) {
      if (name.startsWith(TEMP) && Date.now() - (await h.getFile()).lastModified > KEEP) await root.removeEntry(name).catch(() => {});
    }
  } catch {
    // No private storage in this browser: nothing was left there either.
  }
}
