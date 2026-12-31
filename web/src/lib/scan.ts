import { scanFile, type Report } from "kanshiki";

declare const SCANNER: { worker: string; model: string };

/** Looks at a decrypted file inside the browser. `null`: it could not be checked, which must not keep anyone from saving it. */
export async function scan(file: Blob, name: string): Promise<Report | null> {
  // The scanner itself loads its model only for programs, so the request would tell the server what kind of file arrived.
  // Loading it for every file hides that; the scanner then gets it from the browser's cache.
  await fetch(SCANNER.model, { signal: AbortSignal.timeout(10_000) }).then((r) => r.arrayBuffer()).catch(() => {});
  return scanFile(file, { name, ...SCANNER }).catch(() => null);
}
