import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DiskBlobStore } from "../../src/blobs/disk.ts";
import { S3BlobStore } from "../../src/blobs/s3.ts";
import type { BlobStore } from "../../src/blobs/store.ts";

/** Just enough of S3 for one bucket: PUT, GET, DELETE and ListObjectsV2 in pages of two. */
function fakeS3() {
  const objects = new Map<string, Uint8Array>();
  const server = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const key = decodeURIComponent(url.pathname).replace(/^\/bucket\/?/, "");
      if (!req.headers.get("authorization")?.startsWith("AWS4-HMAC-SHA256")) return new Response(null, { status: 403 });
      if (req.method === "PUT") { objects.set(key, new Uint8Array(await req.arrayBuffer())); return new Response(null, { headers: { etag: '"x"' } }); }
      if (req.method === "DELETE") { objects.delete(key); return new Response(null, { status: 204 }); }
      if (key) { const o = objects.get(key); return o ? new Response(o as Uint8Array<ArrayBuffer>) : new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 }); }
      const all = [...objects.keys()].filter((k) => k.startsWith(url.searchParams.get("prefix") ?? "")).sort();
      return new Response(`<?xml version="1.0"?><ListBucketResult><IsTruncated>${all.length > 2}</IsTruncated>${all.slice(0, 2).map((k) => `<Contents><Key>${k}</Key><Size>1</Size></Contents>`).join("")}</ListBucketResult>`, { headers: { "content-type": "application/xml" } });
    },
  });
  return { objects, server };
}
let dir: string;
let s3: ReturnType<typeof fakeS3>;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "fumibako-blobs-")); s3 = fakeS3(); });
afterAll(async () => { rmSync(dir, { recursive: true }); await s3.server.stop(true); });

const stores: [string, () => BlobStore][] = [
  ["disk", () => new DiskBlobStore(dir)],
  ["S3", () => new S3BlobStore({ kind: "s3", endpoint: `http://127.0.0.1:${s3.server.port}`, bucket: "bucket", region: "auto", accessKeyId: "a", secretAccessKey: "s" })],
];
const stream = (...chunks: Uint8Array[]) => new ReadableStream<Uint8Array>({ start(c) { for (const x of chunks) c.enqueue(x); c.close(); } });
const read = async (s: ReadableStream<Uint8Array>) => new Uint8Array(await new Response(s).arrayBuffer());

describe.each(stores)("%s", (_, make) => {
  test("keeps what was written, replaces it, and refuses a wrong size", async () => {
    const b = make();
    await b.put("t/p/0/0", stream(new Uint8Array([1, 2]), new Uint8Array([3])), 3);
    expect([...await read(await b.get("t/p/0/0"))]).toEqual([1, 2, 3]);
    await b.put("t/p/0/0", stream(new Uint8Array([9])), 1);
    expect([...await read(await b.get("t/p/0/0"))]).toEqual([9]);
    for (const n of [1, 3]) await expect(b.put("t/p/0/1", stream(new Uint8Array(2)), n)).rejects.toThrow("WRONG_SIZE");
    await expect(Promise.resolve().then(async () => read(await b.get("t/p/0/1")))).rejects.toThrow();
  });
  test("deletes one package and not its neighbour", async () => {
    const b = make();
    for (const k of ["t/ab/0/0", "t/ab/0/1", "t/ab/1/0", "t/abc/0/0"]) await b.put(k, stream(new Uint8Array(1)), 1);
    await b.deletePrefix("t/ab");
    await expect(Promise.resolve().then(async () => read(await b.get("t/ab/0/0")))).rejects.toThrow();
    expect((await read(await b.get("t/abc/0/0"))).length).toBe(1);
    await b.deletePrefix("t/none");
  });
});
