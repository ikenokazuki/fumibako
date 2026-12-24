import { describe, expect, test } from "bun:test";
import { concat, randomBytes } from "../../shared/bytes.ts";
import { deriveFileKey } from "../../shared/kdf.ts";
import { CHUNK_SIZE, ciphertextLength, decryptStream, encryptStream, HEADER_SIZE, TAG_SIZE } from "../../shared/stream.ts";

const key = randomBytes(32);

function sample(n: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = (i * 31 + (i >> 10)) & 0xff;
  return out;
}
async function run(data: Uint8Array, t: TransformStream<Uint8Array, Uint8Array>, cut = data.length || 1): Promise<Uint8Array<ArrayBuffer>> {
  const source = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < data.length; i += cut) c.enqueue(data.slice(i, i + cut));
      c.close();
    },
  });
  const parts: Uint8Array[] = [];
  for await (const p of source.pipeThrough(t)) parts.push(p.slice());
  return concat(...parts);
}
const enc = (d: Uint8Array, cut?: number) => run(d, encryptStream(key), cut);
const dec = (d: Uint8Array, cut?: number) => run(d, decryptStream(key), cut);
const FULL = CHUNK_SIZE + TAG_SIZE;

describe("chunked file encryption", () => {
  for (const n of [0, 1, CHUNK_SIZE - 1, CHUNK_SIZE, CHUNK_SIZE + 1, 3 * CHUNK_SIZE]) {
    test(`${n} bytes round-trip and have the predicted length`, async () => {
      const plain = sample(n);
      const ct = await enc(plain);
      expect(ct.length).toBe(ciphertextLength(n));
      expect(Buffer.compare(await dec(ct), plain)).toBe(0);
    });
  }
  for (const cut of [1, 7, 70_000]) {
    test(`input cut every ${cut} bytes gives the same result`, async () => {
      const plain = sample(cut === 1 ? 3000 : CHUNK_SIZE + 5);
      expect(Buffer.compare(await dec(await enc(plain, cut), cut), plain)).toBe(0);
    });
  }
  test("any changed byte is refused", async () => {
    const ct = await enc(sample(CHUNK_SIZE + 100));
    for (const at of [1, HEADER_SIZE, FULL, ct.length - 1]) {
      const bad = ct.slice();
      bad[at]! ^= 1;
      await expect(dec(bad)).rejects.toThrow("DECRYPTION_FAILED");
    }
  });
  test("swapped, dropped and appended chunks are refused", async () => {
    const ct = await enc(sample(2 * CHUNK_SIZE + 10));
    const h = ct.slice(0, HEADER_SIZE);
    const a = ct.slice(HEADER_SIZE, HEADER_SIZE + FULL);
    const b = ct.slice(HEADER_SIZE + FULL, HEADER_SIZE + 2 * FULL);
    const last = ct.slice(HEADER_SIZE + 2 * FULL);
    for (const bad of [concat(h, b, a, last), concat(h, a, b), concat(h, a, last), concat(ct, last), concat(ct, new Uint8Array(1)), h, h.slice(0, 5), new Uint8Array(0)]) {
      await expect(dec(bad)).rejects.toThrow("DECRYPTION_FAILED");
    }
  });
  test("another version is refused", async () => {
    const ct = await enc(sample(10));
    ct[0] = 2;
    await expect(dec(ct)).rejects.toThrow("UNSUPPORTED_FORMAT");
  });
  test("files of one package have different keys", () => {
    const id = randomBytes(16);
    expect(deriveFileKey(key, id, 0)).not.toEqual(deriveFileKey(key, id, 1));
    expect(deriveFileKey(key, id, 0)).not.toEqual(deriveFileKey(key, randomBytes(16), 0));
  });
});
