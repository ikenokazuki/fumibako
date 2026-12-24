import { readFileSync } from "node:fs";

export type SignupMode = "closed" | "invite" | "open";
export interface S3Config {
  kind: "s3";
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}
export interface Config {
  origin: string;
  rpId: string;
  secureCookies: boolean;
  host: string;
  port: number;
  dataDir: string;
  /** The built web client; null runs the API alone. */
  webDir: string | null;
  /** Encrypts the few secrets the server must keep (SMTP password, DKIM key, OIDC client secret). Never file keys. */
  masterKey: Uint8Array;
  signup: SignupMode;
  abuseContact: string | null;
  trustedProxies: string[];
  /** Lets a billing system read /api/operator/orgs without a browser session. */
  operatorToken: string | null;
  blob: { kind: "disk" } | S3Config;
}

type Env = Record<string, string | undefined>;

function required(env: Env, name: string): string {
  const v = env[name]?.trim();
  if (!v) throw new Error(`${name} is required`);
  return v;
}

function readSecret(env: Env, name: string): string {
  return readFileSync(required(env, name), "utf8").trim();
}

function loadMasterKey(path: string): Uint8Array {
  const raw = readFileSync(path);
  if (raw.length === 32) return new Uint8Array(raw);
  const text = raw.toString("utf8").trim();
  if (/^[0-9a-f]{64}$/i.test(text)) return new Uint8Array(Buffer.from(text, "hex"));
  throw new Error("MASTER_KEY_FILE must hold 32 bytes or 64 hex characters");
}

export function loadConfig(env: Env): Config {
  const url = new URL(required(env, "ORIGIN"));
  if (url.origin !== env["ORIGIN"]!.trim().replace(/\/$/, "")) throw new Error("ORIGIN must be scheme://host[:port] only");
  if (url.protocol !== "https:" && url.hostname !== "localhost") throw new Error("ORIGIN must use https (http is allowed for localhost only)");
  const signup = (env["SIGNUP"] ?? "closed") as SignupMode;
  if (!["closed", "invite", "open"].includes(signup)) throw new Error("SIGNUP must be closed, invite or open");
  const abuseContact = env["ABUSE_CONTACT"]?.trim() || null;
  if (signup === "open" && !abuseContact) throw new Error("ABUSE_CONTACT is required when SIGNUP=open");
  const port = Number(env["PORT"] ?? 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("PORT is invalid");
  const kind = env["BLOB_STORE"] ?? "disk";
  if (kind !== "disk" && kind !== "s3") throw new Error("BLOB_STORE must be disk or s3");
  return {
    origin: url.origin,
    rpId: url.hostname,
    secureCookies: url.protocol === "https:",
    host: env["HOST"] ?? "0.0.0.0",
    port,
    dataDir: env["DATA_DIR"] ?? "/data",
    webDir: env["WEB_DIR"] ?? null,
    masterKey: loadMasterKey(required(env, "MASTER_KEY_FILE")),
    signup,
    abuseContact,
    trustedProxies: (env["TRUSTED_PROXIES"] ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    operatorToken: env["OPERATOR_TOKEN_FILE"] ? readSecret(env, "OPERATOR_TOKEN_FILE") : null,
    blob: kind === "disk" ? { kind } : {
      kind,
      endpoint: required(env, "S3_ENDPOINT"),
      bucket: required(env, "S3_BUCKET"),
      region: env["S3_REGION"] ?? "auto",
      accessKeyId: required(env, "S3_ACCESS_KEY_ID"),
      secretAccessKey: readSecret(env, "S3_SECRET_ACCESS_KEY_FILE"),
    },
  };
}
