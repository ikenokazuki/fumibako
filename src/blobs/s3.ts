import { S3Client } from "bun";
import type { S3Config } from "../config.ts";
import { AppError } from "../errors.ts";
import type { BlobStore } from "./store.ts";

export class S3BlobStore implements BlobStore {
  private readonly client: S3Client;
  constructor(c: S3Config) {
    this.client = new S3Client({ endpoint: c.endpoint, bucket: c.bucket, region: c.region, accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey });
  }
  /** One part is at most 8 MiB, so it is held in memory and stored only when complete. */
  async put(key: string, data: ReadableStream<Uint8Array>, size: number): Promise<void> {
    const buffer = new Uint8Array(size);
    let at = 0;
    for await (const chunk of data) {
      if (at + chunk.length > size) throw new AppError(400, "WRONG_SIZE");
      buffer.set(chunk, at);
      at += chunk.length;
    }
    if (at !== size) throw new AppError(400, "WRONG_SIZE");
    await this.client.write(key, buffer);
  }
  async get(key: string): Promise<ReadableStream<Uint8Array>> {
    return this.client.file(key).stream();
  }
  async deletePrefix(prefix: string): Promise<void> {
    for (;;) {
      const page = await this.client.list({ prefix: `${prefix}/`, maxKeys: 1000 });
      const keys = (page.contents ?? []).map((o) => o.key);
      if (keys.length === 0) return;
      await Promise.all(keys.map((k) => this.client.delete(k)));
    }
  }
}
