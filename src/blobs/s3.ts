import type { S3Config } from "../config.ts";
import { AppError } from "../errors.ts";
import { signS3 } from "./sigv4.ts";
import type { BlobStore } from "./store.ts";

const NOTHING = new Uint8Array();

export class S3BlobStore implements BlobStore {
  constructor(private readonly c: S3Config) {}

  private async request(method: string, key: string, body: Uint8Array = NOTHING, query: Record<string, string> = {}): Promise<Response> {
    const url = new URL(`${this.c.endpoint.replace(/\/$/, "")}/${this.c.bucket}${key && `/${key}`}?${new URLSearchParams(query)}`);
    for (let attempt = 1; ; attempt++) {
      const r = await fetch(url, { method, headers: signS3(method, url, body, this.c, new Date()), ...(method === "PUT" ? { body: body as BodyInit } : {}) });
      if (r.ok) return r;
      await r.body?.cancel();
      // S3 asks clients to repeat a request it was too busy for.
      if (r.status < 500 || attempt === 3) throw new Error(r.status === 404 ? "BLOB_MISSING" : `S3_${r.status}`);
      await new Promise((ok) => setTimeout(ok, attempt * 200));
    }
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
    await this.request("PUT", key, buffer);
  }
  async get(key: string): Promise<ReadableStream<Uint8Array>> {
    return (await this.request("GET", key)).body!;
  }
  async deletePrefix(prefix: string): Promise<void> {
    for (;;) {
      const xml = await (await this.request("GET", "", NOTHING, { "list-type": "2", "max-keys": "1000", prefix: `${prefix}/` })).text();
      // Our keys contain nothing that XML would escape.
      const keys = [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]!);
      if (keys.length === 0) return;
      for (let i = 0; i < keys.length; i += 20) await Promise.all(keys.slice(i, i + 20).map((k) => this.request("DELETE", k)));
    }
  }
}
