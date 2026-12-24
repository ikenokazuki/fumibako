// AWS Signature Version 4, for S3 and the services that speak its language.
import { createHash, createHmac } from "node:crypto";

export interface S3Keys { accessKeyId: string; secretAccessKey: string; region: string }
const sha256 = (x: string | Uint8Array) => createHash("sha256").update(x).digest("hex");
const hmac = (key: string | Buffer, x: string) => createHmac("sha256", key).update(x).digest();
const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** Returns the headers to send, `headers` included. The path of `url` must need no escaping, as our keys do not. */
export function signS3(method: string, url: URL, body: Uint8Array, keys: S3Keys, now: Date, headers: Record<string, string> = {}): Record<string, string> {
  const time = now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const all: Record<string, string> = { ...headers, host: url.host, "x-amz-content-sha256": sha256(body), "x-amz-date": time };
  const names = Object.keys(all).sort();
  const query = [...url.searchParams].map(([k, v]) => `${encode(k)}=${encode(v)}`).sort().join("&");
  const request = [method, url.pathname, query, ...names.map((n) => `${n}:${all[n]}`), "", names.join(";"), all["x-amz-content-sha256"]].join("\n");
  const scope = `${time.slice(0, 8)}/${keys.region}/s3/aws4_request`;
  const key = [time.slice(0, 8), keys.region, "s3", "aws4_request"].reduce<string | Buffer>(hmac, `AWS4${keys.secretAccessKey}`);
  const signature = createHmac("sha256", key).update(`AWS4-HMAC-SHA256\n${time}\n${scope}\n${sha256(request)}`).digest("hex");
  const { host: _, ...send } = all;
  return { ...send, authorization: `AWS4-HMAC-SHA256 Credential=${keys.accessKeyId}/${scope},SignedHeaders=${names.join(";")},Signature=${signature}` };
}
