import { ApiError } from "../../../shared/client/api.ts";
import type { Jobs, Reply } from "../worker.ts";

declare const WORKER_URL: string;

/** One worker per job; stopping the job is stopping the worker. */
export function run<K extends keyof Jobs>(job: K, input: Jobs[K]["in"], o: { onProgress?: (done: number, total: number) => void; signal?: AbortSignal } = {}): Promise<Jobs[K]["out"]> {
  return new Promise((resolve, reject) => {
    const w = new Worker(WORKER_URL, { type: "module" });
    const end = () => {
      w.terminate();
      o.signal?.removeEventListener("abort", stop);
    };
    const stop = () => {
      end();
      reject(new ApiError(0, "CANCELLED"));
    };
    o.signal?.addEventListener("abort", stop);
    w.onmessage = (e: MessageEvent<Reply>) => {
      const m = e.data;
      if ("progress" in m) return o.onProgress?.(...m.progress);
      end();
      if ("error" in m) reject(new ApiError(m.error.status, m.error.code));
      else resolve(m.done as Jobs[K]["out"]);
    };
    w.onerror = () => {
      end();
      reject(new ApiError(0, "UNEXPECTED"));
    };
    w.postMessage({ job, input });
  });
}
