#!/usr/bin/env node
// The command of the npm package: client and server. Runs with Bun 1.5+ or Node.js 22+.
import { createHash } from "node:crypto";
import { openAsBlob } from "node:fs";
import { mkdir, open, readdir, readFile, rename, stat, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { createInterface, type Interface } from "node:readline/promises";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { fromBase64Url } from "../shared/bytes.ts";
import { Api, ApiError } from "../shared/client/api.ts";
import { downloadFile, openLink, parseLink, type LinkInfo } from "../shared/client/receive.ts";
import { sendPackage, type SendContext, type SourceFile } from "../shared/client/send.ts";
import { checkedSenderKey, parseCliToken } from "../shared/client/token.ts";
import { safeNames } from "../shared/filenames.ts";
import { confirmationNumber } from "../shared/identity.ts";

const USAGE = `Usage:
  fumibako serve
      Runs a server. Settings come from the environment: ORIGIN, DATA_DIR, MASTER_KEY_FILE, HOST, PORT and others.
      Without them it listens on http://localhost:3000 and keeps its data in ./fumibako-data.
  fumibako owner-invite <organization> <address>
  fumibako disable-sso <organization>
      For the person who runs the server, with the same settings: a new way in for a locked-out owner.
  fumibako receive [link] [--dir <folder>]
      Saves the files of a link. Without an argument the link is read from standard input,
      which keeps the key out of the shell history.
  fumibako send <file...> --server <https://...> [--days 7] [--message <text>] [--max-opens <n>] [--audit <number>]
      Encrypts and uploads files, then prints the link.
  fumibako verify-assets <https://...> --checksums <file or URL>
      Compares the web client a server delivers with the checksums of a release.

Environment:
  FUMIBAKO_TOKEN        API token for "send", made in the web client
  FUMIBAKO_PASSPHRASE   passphrase for the link, if it has one`;

const TEXT: Record<string, string> = {
  LINK_INCOMPLETE: "The link is cut off. Copy the whole link, including everything after \"#\".",
  LINK_INVALID: "This is not a Fumibako link.",
  LINK_KEY_WRONG: "Could not open. Check the passphrase, or copy the whole link again.",
  LINK_USED_UP: "This link has been opened as many times as allowed.",
  EXPIRED: "The files have expired.",
  REVOKED: "The sender revoked these files.",
  TOO_MANY_REQUESTS: "Too many tries. Wait about 15 minutes.",
  DECRYPTION_FAILED: "The file is damaged or was changed. It was not saved.",
  TOKEN_INVALID: "FUMIBAKO_TOKEN is missing, incomplete or was removed.",
  SENDER_KEY_CHANGED: "The server reports a different key for you than the one this token was made with. If you replaced your passkey, make a new token. Otherwise do not send.",
  NETWORK_ERROR: "Cannot reach the server.",
  PACKAGE_TOO_LARGE: "The files are larger than 1 GB in total.",
};
/** In the npm package the web client lies beside the program. */
const webDir = fileURLToPath(new URL("public", import.meta.url));
class Stop extends Error {}
const say = (s: string) => process.stderr.write(`${s}\n`);

let piped: Interface | undefined;
let lines: AsyncIterator<string> | undefined;
/** One reader for all questions: a second one would miss what the first already took from a pipe. */
async function ask(question: string, hidden = false): Promise<string> {
  if (!process.stdin.isTTY) {
    piped ??= createInterface({ input: process.stdin, terminal: false });
    lines ??= piped[Symbol.asyncIterator]();
    const r = await lines.next();
    return r.done ? "" : r.value.trim();
  }
  process.stderr.write(question);
  const rl = createInterface({ input: process.stdin, output: hidden ? new Writable({ write: (_c, _e, done) => done() }) : process.stderr, terminal: true });
  const answer = await rl.question("");
  rl.close();
  if (hidden) say("");
  return answer.trim();
}
function whole(name: string, value: string, max: number): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || n < 1 || n > max) throw new Stop(`${name} must be a whole number from 1 to ${max}`);
  return n;
}

async function receive(link: string | undefined, dir: string): Promise<void> {
  const l = parseLink(link ?? (await ask("Link: ")));
  if (l.kind === "e") throw new Stop("This link registers a passkey, so it has to be opened in a browser.");
  const api = new Api(l.origin);
  const info = await api.json<LinkInfo>("GET", `/links/${l.grantId}`);
  say(`From ${info.senderName} (${info.orgName})`);
  const passphrase = info.salt ? (process.env["FUMIBAKO_PASSPHRASE"] ?? (await ask("Passphrase: ", true))) : undefined;
  const p = await openLink(api, l.grantId, l.linkKey, info, passphrase);
  if (p.manifest.message) say(`\n${p.manifest.message.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, "")}\n`);
  await mkdir(dir, { recursive: true });
  const names = safeNames(p.manifest.files.map((f) => f.name), await readdir(dir));
  for (const [i, name] of names.entries()) {
    const part = join(dir, `${name}.part-${process.pid}`);
    const out = await open(part, "wx", 0o600);
    try {
      for await (const chunk of await downloadFile(api, p, i)) await out.writeFile(chunk);
      await out.sync();
      await out.close();
      // Only a file that was verified to the end gets its real name.
      await rename(part, join(dir, name));
    } catch (e) {
      await out.close().catch(() => {});
      await unlink(part).catch(() => {});
      throw e;
    }
    console.log(join(dir, name));
  }
}

async function source(path: string): Promise<SourceFile> {
  const s = await stat(path).catch(() => null);
  if (!s?.isFile()) throw new Stop(`Not a file: ${path}`);
  const blob = await openAsBlob(path);
  return { name: basename(path), type: "application/octet-stream", size: blob.size, stream: () => blob.stream() as ReadableStream<Uint8Array> };
}

async function send(paths: string[], o: { server?: string; days: string; message: string; maxOpens?: string; audit: string[] }): Promise<void> {
  const url = URL.parse(o.server ?? "");
  if (!url || paths.length === 0) throw new Stop(USAGE);
  if (url.protocol !== "https:" && url.hostname !== "localhost") throw new Stop("--server must start with https://");
  const expiresInDays = whole("--days", o.days, 30);
  const maxOpens = o.maxOpens === undefined ? null : whole("--max-opens", o.maxOpens, 1000);
  const t = parseCliToken(process.env["FUMIBAKO_TOKEN"] ?? "");
  const files = await Promise.all(paths.map(source));
  const api = new Api(url.origin, undefined, { authorization: `Bearer ${t.token}` });
  const ctx = await api.json<SendContext>("GET", "/packages/context");
  const senderPublicKey = checkedSenderKey(ctx, t.fingerprint);
  // The server could add a key of its own, so the caller names each audit key it expects.
  const accepted = o.audit.map((a) => a.replace(/\s/g, ""));
  const unknown = ctx.auditKeys.map((k) => ({ owner: k.owner, number: confirmationNumber(fromBase64Url(k.publicKey)) })).filter((k) => !accepted.includes(k.number.replace(/\s/g, "")));
  if (unknown.length) throw new Stop(`This organization uses audit keys. Check these numbers with the auditors, then repeat with:\n${unknown.map((k) => `  --audit "${k.number}"   (${k.owner})`).join("\n")}`);
  const r = await sendPackage(api, ctx, {
    files, message: o.message, expiresInDays, notify: false, senderPublicKey, enrolls: [], recipients: [],
    links: [{ passphrase: process.env["FUMIBAKO_PASSPHRASE"] || null, maxOpens }],
  });
  console.log(r.links[0]!.url);
}

async function verifyAssets(origin: string, checksums: string): Promise<void> {
  const base = URL.parse(origin)?.origin;
  if (!base || !checksums) throw new Stop(USAGE);
  const get = async (url: string) => {
    const r = await fetch(url);
    if (!r.ok) throw new Stop(`${url} answered ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  };
  const list = /^https:/.test(checksums) ? new TextDecoder().decode(await get(checksums)) : await readFile(checksums, "utf8");
  const lines = [...list.matchAll(/^([0-9a-f]{64}) [ *](\S+)$/gm)];
  if (!lines.some((m) => m[2] === "index.html")) throw new Stop("The checksum file is empty or damaged.");
  let bad = 0;
  for (const [, want, path] of lines) {
    const ok = createHash("sha256").update(await get(`${base}/${path === "index.html" ? "" : path}`)).digest("hex") === want;
    if (!ok) bad++;
    console.log(`${ok ? "ok       " : "DIFFERENT"} ${path}`);
  }
  if (bad) throw new Stop(`${bad} file(s) differ from the release.`);
}

try {
  const { values: v, positionals: [command, ...rest] } = parseArgs({
    allowPositionals: true,
    options: {
      dir: { type: "string", default: "." }, server: { type: "string" }, days: { type: "string", default: "7" }, message: { type: "string", default: "" }, "max-opens": { type: "string" },
      audit: { type: "string", multiple: true, default: [] }, checksums: { type: "string", default: "" }, help: { type: "boolean", short: "h" },
    },
  });
  if (v.help) console.log(USAGE);
  else if (command === "serve" && rest.length === 0) await (await import("../src/node.ts")).serveOnNode(process.env, webDir);
  else if (command === "owner-invite" || command === "disable-sso") console.log((await import("../src/node.ts")).admin(process.env, webDir, [command, ...rest]));
  else if (command === "receive" && rest.length <= 1) await receive(rest[0], v.dir);
  else if (command === "send") await send(rest, { ...(v.server ? { server: v.server } : {}), days: v.days, message: v.message, ...(v["max-opens"] !== undefined ? { maxOpens: v["max-opens"] } : {}), audit: v.audit });
  else if (command === "verify-assets" && rest.length === 1) await verifyAssets(rest[0]!, v.checksums);
  else throw new Stop(USAGE);
} catch (e) {
  const code = e instanceof ApiError ? e.code : (e as Error).message;
  say(e instanceof Stop ? e.message : (TEXT[code] ?? `Failed: ${code}`));
  process.exitCode = 1;
} finally {
  piped?.close();
}
