import { Hono } from "hono";
import { AppError } from "../errors.ts";
import { serveWeb } from "../static.ts";
import { smallBody, type Deps, type Env } from "./context.ts";
import { auditRoutes } from "./routes/audit.ts";
import { authRoutes } from "./routes/auth.ts";
import { linkRoutes, newProofLimiter } from "./routes/links.ts";
import { memberRoutes } from "./routes/members.ts";
import { mailRoutes } from "./routes/mail.ts";
import { operatorRoutes, reportRoutes } from "./routes/operator.ts";
import { packageRoutes } from "./routes/packages.ts";
import { enrollRoutes, recipientRoutes } from "./routes/recipients.ts";
import { ssoRoutes } from "./routes/sso.ts";
import { tokenRoutes } from "./routes/tokens.ts";

const CSP = [
  "default-src 'none'", "script-src 'self'", "worker-src 'self'", "style-src 'self'", "img-src 'self' data:", "font-src 'self'",
  "connect-src 'self'", "manifest-src 'self'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join("; ");

export function createApp(deps: Deps): Hono<Env> {
  const app = new Hono<Env>();
  app.use("*", async (c, next) => {
    await next();
    c.header("Content-Security-Policy", CSP);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Cross-Origin-Opener-Policy", "same-origin");
    c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (deps.config.secureCookies) c.header("Strict-Transport-Security", "max-age=31536000");
    if (c.req.path.startsWith("/api/")) c.header("Cache-Control", "no-store");
  });
  if (deps.config.webDir) app.use("*", serveWeb(deps.config.webDir));
  // Browsers send Origin with every non-GET fetch. The command line client sends none and carries no cookie.
  app.use("/api/*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      const origin = c.req.header("origin");
      if (origin ? origin !== deps.config.origin : c.req.header("cookie") !== undefined) throw new AppError(403, "BAD_ORIGIN");
    }
    await next();
  });
  // These two check who is asking before they read anything, and need more.
  app.use("/api/*", (c, next) => (/^\/api\/(packages|recipients)\//.test(c.req.path) ? next() : smallBody(c, next)));
  app.get("/api/health", (c) => {
    deps.db.query("SELECT 1").get();
    return c.json({ ok: true });
  });
  app.route("/api/auth", authRoutes(deps));
  app.route("/api/members", memberRoutes(deps));
  const proofs = newProofLimiter();
  app.route("/api/packages", packageRoutes(deps));
  app.route("/api/recipients", recipientRoutes(deps));
  app.route("/api/enroll", enrollRoutes(deps, proofs));
  app.route("/api/audit", auditRoutes(deps));
  app.route("/api/sso", ssoRoutes(deps));
  app.route("/api/tokens", tokenRoutes(deps));
  app.route("/api/mail", mailRoutes(deps, "org"));
  app.route("/api/operator/mail", mailRoutes(deps, "server"));
  app.route("/api/operator", operatorRoutes(deps));
  app.route("/api/reports", reportRoutes(deps));
  app.route("/api", linkRoutes(deps, proofs));
  app.all("/api/*", () => {
    throw new AppError(404, "NOT_FOUND");
  });
  app.onError((e, c) => {
    if (e instanceof AppError) return c.json({ error: e.code }, e.status);
    // The message may quote a request; only its type and place are logged.
    console.error("Unhandled error:", e.name, (e.stack ?? "").split("\n").slice(1, 4).join(" "));
    return c.json({ error: "INTERNAL_ERROR" }, 500);
  });
  return app;
}
