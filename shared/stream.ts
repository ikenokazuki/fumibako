// File encryption, format v1: version byte, 16 random bytes, then chunks of up to 1 MiB plaintext.
// nonce = random(16) || chunk number (7 bytes, big endian) || 1 for the last chunk, else 0.
// The number makes reordering fail; the last-chunk mark makes truncation and appending fail.
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { randomBytes } from "./bytes.ts";

export const CHUNK_SIZE = 1024 * 1024;
export const TAG_SIZE = 16;
const VERSION = 1;
const PREFIX_SIZE = 16;
export const HEADER_SIZE = 1 + PREFIX_SIZE;

export function ciphertextLength(plaintextLength: number): number {
  return HEADER_SIZE + plaintextLength + Math.max(1, Math.ceil(plaintextLength / CHUNK_SIZE)) * TAG_SIZE;
}

/** Inverse of ciphertextLength; null when no file has this ciphertext length. */
export function plaintextLength(length: number): number | null {
  const body = length - HEADER_SIZE;
  const plain = body - Math.ceil(body / (CHUNK_SIZE + TAG_SIZE)) * TAG_SIZE;
  return plain >= 0 && ciphertextLength(plain) === length ? plain : null;
}

function nonceFor(prefix: Uint8Array, counter: number, last: boolean): Uint8Array {
  const nonce = new Uint8Array(24);
  nonce.set(prefix, 0);
  // Counter is 7 bytes; a safe integer never needs more.
  new DataView(nonce.buffer).setBigUint64(15 + 1, (BigInt(counter) << 8n) | (last ? 1n : 0n));
  return nonce;
}

/** Collects input into blocks of exactly `size`; `pending` holds the rest, always kept back until more input or the end. */
class Blocks {
  private readonly buffer: Uint8Array<ArrayBuffer>;
  private used = 0;
  constructor(private readonly size: number) {
    this.buffer = new Uint8Array(size);
  }
  /** Calls `emit` for each full block that is certainly not the last one. The block is reused: consume it at once. */
  push(input: Uint8Array, emit: (block: Uint8Array) => void): void {
    let at = 0;
    while (at < input.length) {
      if (this.used === this.size) {
        emit(this.buffer);
        this.used = 0;
      }
      const n = Math.min(this.size - this.used, input.length - at);
      this.buffer.set(input.subarray(at, at + n), this.used);
      this.used += n;
      at += n;
    }
  }
  rest(): Uint8Array {
    return this.buffer.subarray(0, this.used);
  }
}

export function encryptStream(key: Uint8Array, prefix: Uint8Array = randomBytes(PREFIX_SIZE)): TransformStream<Uint8Array, Uint8Array> {
  const blocks = new Blocks(CHUNK_SIZE);
  let counter = 0;
  const seal = (block: Uint8Array, last: boolean) => xchacha20poly1305(key, nonceFor(prefix, counter++, last)).encrypt(block);
  return new TransformStream({
    start(out) {
      const header = new Uint8Array(HEADER_SIZE);
      header[0] = VERSION;
      header.set(prefix, 1);
      out.enqueue(header);
    },
    transform(input, out) {
      blocks.push(input, (block) => out.enqueue(seal(block, false)));
    },
    flush(out) {
      out.enqueue(seal(blocks.rest(), true));
    },
  });
}

export function decryptStream(key: Uint8Array): TransformStream<Uint8Array, Uint8Array> {
  const header = new Uint8Array(HEADER_SIZE);
  let headerUsed = 0;
  const blocks = new Blocks(CHUNK_SIZE + TAG_SIZE);
  let counter = 0;
  const open = (block: Uint8Array, last: boolean): Uint8Array => {
    try {
      return xchacha20poly1305(key, nonceFor(header.subarray(1), counter++, last)).decrypt(block);
    } catch {
      throw new Error("DECRYPTION_FAILED");
    }
  };
  return new TransformStream({
    transform(input, out) {
      let body = input;
      if (headerUsed < HEADER_SIZE) {
        const n = Math.min(HEADER_SIZE - headerUsed, input.length);
        header.set(input.subarray(0, n), headerUsed);
        headerUsed += n;
        body = input.subarray(n);
        if (headerUsed > 0 && header[0] !== VERSION) throw new Error("UNSUPPORTED_FORMAT");
      }
      blocks.push(body, (block) => out.enqueue(open(block, false)));
    },
    flush(out) {
      if (headerUsed < HEADER_SIZE) throw new Error("DECRYPTION_FAILED");
      const rest = blocks.rest();
      if (rest.length < TAG_SIZE) throw new Error("DECRYPTION_FAILED");
      const plain = open(rest, true);
      // Only an empty file may end with an empty chunk; the encryptor never writes one after data.
      if (plain.length === 0 && counter > 1) throw new Error("DECRYPTION_FAILED");
      if (plain.length > 0) out.enqueue(plain);
    },
  });
}
