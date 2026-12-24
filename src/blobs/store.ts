/** Ciphertext storage. Keys look like "<organization>/<package>/<file>/<part>". */
export interface BlobStore {
  /** Fails, leaving nothing behind, unless exactly `size` bytes arrive. Overwrites. */
  put(key: string, data: ReadableStream<Uint8Array>, size: number): Promise<void>;
  get(key: string): Promise<ReadableStream<Uint8Array>>;
  deletePrefix(prefix: string): Promise<void>;
}
