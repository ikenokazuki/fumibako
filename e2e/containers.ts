// Needed by the certificate library before it loads.
import "reflect-metadata";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as x509 from "@peculiar/x509";

// The app under test runs in the image built from this repository, restricted as in production.
const CLI = process.env["E2E_CONTAINER_CLI"] ?? "docker";
const IMAGE = process.env["E2E_IMAGE"] ?? "fumibako:e2e";
const BUN_IMAGE = "docker.io/oven/bun:1.5.0";
const APP = "fumibako-e2e";
const MAIL = "fumibako-e2e-mail";
const PORT = Number(process.env["E2E_PORT"] ?? 3097);
export const MAIL_PORT = PORT + 1;
export const BASE_URL = `http://localhost:${PORT}`;
const here = fileURLToPath(new URL(".", import.meta.url));

export function run(args: string[], allowFail = false): string {
  const r = spawnSync(CLI, args, { encoding: "utf8", timeout: 60_000, maxBuffer: 1 << 28 });
  if (!allowFail && r.status !== 0) throw new Error(`${CLI} ${args.join(" ")}: ${r.stderr || r.error?.message}`);
  return `${r.stdout ?? ""}${r.stderr ?? ""}`;
}
export const appLogs = (): string => run(["logs", APP], true);
export const stopApp = (): string => {
  run(["stop", "-t", "10", APP]);
  return run(["inspect", "-f", "{{.State.ExitCode}}", APP]).trim();
};
export const copyData = (to: string): string => run(["cp", `${APP}:/data`, to]);

async function certificates(dir: string): Promise<void> {
  const alg = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
  const dates = { notBefore: new Date(Date.now() - 86_400_000), notAfter: new Date(Date.now() + 86_400_000) };
  const [ca, server] = await Promise.all([1, 2].map(() => crypto.subtle.generateKey(alg, true, ["sign", "verify"]))) as [CryptoKeyPair, CryptoKeyPair];
  const root = await x509.X509CertificateGenerator.createSelfSigned({ serialNumber: "01", name: "CN=E2E CA", ...dates, signingAlgorithm: alg, keys: ca, extensions: [new x509.BasicConstraintsExtension(true, 1, true)] });
  const leaf = await x509.X509CertificateGenerator.create({ serialNumber: "02", subject: "CN=mail.test", issuer: root.subject, ...dates, signingAlgorithm: alg, publicKey: server.publicKey, signingKey: ca.privateKey, extensions: [new x509.SubjectAlternativeNameExtension([{ type: "dns", value: "mail.test" }])] });
  const key = Buffer.from(await crypto.subtle.exportKey("pkcs8", server.privateKey)).toString("base64").replace(/(.{64})/g, "$1\n");
  writeFileSync(join(dir, "ca.pem"), root.toString("pem"));
  writeFileSync(join(dir, "cert.pem"), leaf.toString("pem"));
  writeFileSync(join(dir, "key.pem"), `-----BEGIN PRIVATE KEY-----\n${key}\n-----END PRIVATE KEY-----\n`, { mode: 0o444 });
}

export function removeAll(): void {
  run(["rm", "-f", "-v", APP, MAIL], true);
  run(["network", "rm", APP], true);
  if (process.env["E2E_DIR"]) rmSync(process.env["E2E_DIR"], { recursive: true, force: true });
}

async function waitFor(url: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await fetch(url).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`${url} did not answer: ${appLogs()}`);
}

export async function start(): Promise<void> {
  removeAll();
  const dir = (process.env["E2E_DIR"] = mkdtempSync(join(tmpdir(), "fumibako-e2e-")));
  mkdirSync(join(dir, "tls"));
  await certificates(join(dir, "tls"));
  writeFileSync(join(dir, "master-key"), randomBytes(32).toString("hex"), { mode: 0o444 });
  run(["network", "create", APP]);
  run(["run", "-d", "--name", MAIL, "--network", APP, "--network-alias", "mail.test", "-p", `127.0.0.1:${MAIL_PORT}:8025`, "-v", `${join(dir, "tls")}:/tls:ro`, "-v", `${here}smtp-server.ts:/smtp.ts:ro`, "--user", "0:0", BUN_IMAGE, "bun", "/smtp.ts"]);
  run([
    "run", "-d", "--name", APP, "--network", APP, "-p", `127.0.0.1:${PORT}:3000`,
    "--read-only", "--cap-drop=ALL", "--security-opt", "no-new-privileges", "--pids-limit=128", "--memory=512m",
    "-v", `${join(dir, "master-key")}:/run/secrets/master-key:ro`, "-v", `${join(dir, "tls/ca.pem")}:/ca.pem:ro`,
    "-e", `ORIGIN=${BASE_URL}`, "-e", "NODE_EXTRA_CA_CERTS=/ca.pem", IMAGE,
  ]);
  await Promise.all([waitFor(`${BASE_URL}/api/health`), waitFor(`http://127.0.0.1:${MAIL_PORT}/`)]);
}
