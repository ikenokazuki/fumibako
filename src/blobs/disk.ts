import { randomBytes } from "node:crypto";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { AppError } from "../errors.ts";
import type { BlobStore } from "./store.ts";

export class DiskBlobStore implements BlobStore {
  constructor(private readonly root: string) {}

  private path(key: string): string {
    if (!/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/.test(key)) throw new Error("INVALID_BLOB_KEY");
    return join(this.root, key);
  }

  async put(key: string, data: ReadableStream<Uint8Array>, size: number): Promise<void> {
    const target = this.path(key);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    const temp = `${target}.${randomBytes(6).toString("hex")}.tmp`;
    const file = await open(temp, "wx", 0o600);
    try {
      let written = 0;
      for await (const chunk of data) {
        written += chunk.length;
        if (written > size) throw new AppError(400, "WRONG_SIZE");
        await file.writeFile(chunk);
      }
      if (written !== size) throw new AppError(400, "WRONG_SIZE");
      await file.sync();
      await file.close();
      await rename(temp, target);
    } catch (e) {
      await file.close().catch(() => {});
      await rm(temp, { force: true });
      throw e;
    }
  }

  async get(key: string): Promise<ReadableStream<Uint8Array>> {
    const file = await open(this.path(key)).catch(() => { throw new Error("BLOB_MISSING"); });
    return Readable.toWeb(file.createReadStream({ highWaterMark: 256 * 1024 })) as unknown as ReadableStream<Uint8Array>;
  }

  async deletePrefix(prefix: string): Promise<void> {
    await rm(this.path(prefix), { recursive: true, force: true });
  }
}
