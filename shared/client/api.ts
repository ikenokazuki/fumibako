export class ApiError extends Error {
  constructor(public readonly status: number, public readonly code: string) {
    super(code);
    this.name = "ApiError";
  }
}
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export class Api {
  constructor(public readonly origin: string, private readonly fetcher: Fetch = (u, i) => fetch(u, i), private readonly headers: Record<string, string> = {}) {}

  async raw(method: string, path: string, init: { body?: BodyInit; headers?: Record<string, string>; signal?: AbortSignal | undefined } = {}): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetcher(`${this.origin}/api${path}`, {
        method, headers: { ...this.headers, ...init.headers }, ...(init.body === undefined ? {} : { body: init.body }), ...(init.signal ? { signal: init.signal } : {}),
      });
    } catch (e) {
      if (init.signal?.aborted) throw e;
      throw new ApiError(0, "NETWORK_ERROR");
    }
    if (!res.ok) {
      const code = ((await res.json().catch(() => null)) as { error?: string } | null)?.error;
      throw new ApiError(res.status, code ?? "SERVER_ERROR");
    }
    return res;
  }
  async json<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const init = body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } };
    return (await this.raw(method, path, { ...init, signal })).json() as Promise<T>;
  }
}
