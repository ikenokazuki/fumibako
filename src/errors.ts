import type { ContentfulStatusCode } from "hono/utils/http-status";

/** An error the client may see: `code` is a stable identifier the UI translates. */
export class AppError extends Error {
  constructor(public readonly status: ContentfulStatusCode, public readonly code: string) {
    super(code);
    this.name = "AppError";
  }
}
export const notFound = () => new AppError(404, "NOT_FOUND");
