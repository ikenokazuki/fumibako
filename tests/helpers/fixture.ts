import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toBase64Url } from "../../shared/bytes.ts";
import { Api } from "../../shared/client/api.ts";
import type { Passkeys } from "../../shared/client/enroll.ts";
import { sendPackage, type SendContext, type SendRequest, type SourceFile } from "../../shared/client/send.ts";
import { deriveEnrollBoxKey, deriveIdentity, PRF_SALT } from "../../shared/identity.ts";
import { createApp } from "../../src/api/app.ts";
import type { Deps } from "../../src/api/context.ts";
import type { Config } from "../../src/config.ts";
import { DiskBlobStore } from "../../src/blobs/disk.ts";
import { openDatabase } from "../../src/db/database.ts";
import { Mailer } from "../../src/mail/mailer.ts";
import type { MailTransport, OutgoingMail, SendOutcome } from "../../src/mail/transport.ts";
import { TestVirtualAuthenticator } from "./virtual-authenticator.ts";

export const ORIGIN = "http://localhost:3000";

export function testConfig(over: Partial<Config> = {}): Config {
  return {
    origin: ORIGIN, rpId: "localhost", secureCookies: false, host: "127.0.0.1", port: 0, dataDir: "", webDir: null, masterKey: new Uint8Array(32).fill(9),
    signup: "closed", abuseContact: null, trustedProxies: [], operatorToken: null, blob: { kind: "disk" }, ...over,
  };
}

export interface Reply<T = any> { status: number; body: T; res: Response }

export function file(name: string, data: string | Uint8Array, type = "text/plain"): SourceFile {
  const blob = new Blob([data as BlobPart]);
  return { name, type, size: blob.size, stream: () => blob.stream() as ReadableStream<Uint8Array> };
}

/** One browser: a cookie jar and one authenticator. */
export class Client {
  cookie = "";
  tenantId = "";
  auth = new TestVirtualAuthenticator();
  constructor(private readonly f: Fixture) {}

  async call<T = any>(method: string, path: string, json?: unknown, headers: Record<string, string> = {}): Promise<Reply<T>> {
    const res = await this.f.app.request(`${ORIGIN}${path}`, {
      method,
      headers: { ...(method === "GET" ? {} : { origin: ORIGIN }), ...(json === undefined ? {} : { "content-type": "application/json" }), ...(this.cookie ? { cookie: this.cookie } : {}), ...headers },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    });
    this.keepCookies(res);
    const body = res.headers.get("content-type")?.includes("json") ? await res.clone().json() : null;
    return { status: res.status, body, res };
  }
  /** Cookies by name, the way a browser keeps them. */
  private keepCookies(res: Response): void {
    const jar = new Map(this.cookie.split("; ").filter(Boolean).map((x) => x.split(/=(.*)/s, 2) as [string, string]));
    for (const c of res.headers.getSetCookie()) {
      const [name, value] = c.split(";")[0]!.split(/=(.*)/s, 2) as [string, string];
      jar.set(name, value);
    }
    this.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  /** What the browser's passkey prompt would return. */
  passkeys: Passkeys = {
    create: async (o) => {
      await this.auth.init();
      return { response: await this.auth.register((o as { challenge: string }).challenge, ORIGIN, "localhost"), prf: this.prf() };
    },
    get: async (o) => ({ response: await this.auth.authenticate((o as { challenge: string }).challenge, ORIGIN, "localhost"), prf: this.prf() }),
  };
  prf = () => this.auth.prf(PRF_SALT);
  identity = (purpose: "member" | "recipient" | "audit" = "member") => deriveIdentity(this.prf(), purpose, this.tenantId);

  /** The real client, talking to the app with this browser's cookies. */
  api = (headers: Record<string, string> = {}) => new Api(ORIGIN, async (url, init) => this.f.app.request(url, {
    ...init, headers: { ...(init.headers as Record<string, string>), ...(this.cookie ? { cookie: this.cookie } : {}), ...(init.method === "GET" ? {} : { origin: ORIGIN }) },
  }), headers);
  async send(r: Partial<SendRequest> = {}) {
    const api = this.api();
    return sendPackage(api, await api.json<SendContext>("GET", "/packages/context"), {
      files: [file("a.txt", "hello")], message: "", expiresInDays: 7, notify: false, links: [], enrolls: [], recipients: [], senderPublicKey: this.identity().publicKey, enrollBoxKey: deriveEnrollBoxKey(this.prf(), this.tenantId), ...r,
    }, []);
  }

  async register(optionsPath: string, input: unknown): Promise<Reply> {
    await this.auth.init();
    const o = await this.call("POST", optionsPath, input);
    if (o.status !== 200) return o;
    this.tenantId = o.body.tenantId;
    return this.call("POST", "/api/auth/register/verify", {
      challengeId: o.body.challengeId, response: await this.auth.register(o.body.options.challenge, ORIGIN, "localhost"), publicKey: toBase64Url(this.identity().publicKey),
    });
  }
  async login(slug: string): Promise<Reply> {
    const o = await this.call("POST", "/api/auth/login/options", { slug });
    if (o.status !== 200) return o;
    return this.call("POST", "/api/auth/login/verify", { challengeId: o.body.challengeId, response: await this.auth.authenticate(o.body.options.challenge, ORIGIN, "localhost") });
  }
}

export class Fixture {
  readonly dir = mkdtempSync(join(tmpdir(), "fumibako-test-"));
  readonly db = openDatabase(join(this.dir, "db.sqlite"));
  /** Tests move the clock instead of waiting. */
  clock = Date.UTC(2027, 0, 5);
  readonly deps: Deps;
  readonly mails: (OutgoingMail & { relay: string })[] = [];
  relayReply: SendOutcome = { ok: true, response: "accepted" };
  readonly app;
  constructor(config: Partial<Config> = {}, over: Partial<Deps> = {}) {
    const cfg = testConfig({ dataDir: this.dir, ...config });
    const lookup = over.lookup ?? (async () => ["93.184.216.34"]);
    const transport: MailTransport = async (relay, mail) => {
      this.mails.push({ ...mail, relay: relay.host });
      return this.relayReply;
    };
    this.deps = { db: this.db, config: cfg, lookup, oidcFetch: async () => new Response(null, { status: 500 }), mailer: new Mailer(this.db, cfg, transport, lookup, () => this.clock), blobs: new DiskBlobStore(join(this.dir, "blobs")), now: () => this.clock, setupToken: "setup-token", ...over };
    this.app = createApp(this.deps);
  }
  client = () => new Client(this);
  async owner(slug = "acme"): Promise<Client> {
    const c = this.client();
    const r = await c.register("/api/auth/setup/options", { token: "setup-token", orgName: "Acme", slug, email: "owner@example.com", name: "Owner" });
    if (r.status !== 200) throw new Error(JSON.stringify(r.body));
    return c;
  }
  async join(owner: Client, email: string, role: "owner" | "member" = "member"): Promise<Client> {
    const inv = await owner.call("POST", "/api/members/invites", { email, role });
    const c = this.client();
    const r = await c.register("/api/auth/invite/options", { token: inv.body.url.split("#")[1], name: email });
    if (r.status !== 200) throw new Error(JSON.stringify(r.body));
    return c;
  }
  /** Turns on the server-wide relay the way an operator would. */
  async enableMail(operator: Client, base = "/api/operator/mail", host = "relay.example"): Promise<void> {
    await operator.call("PUT", base, { host, port: 587, username: "u", password: "relay-password", domain: "send.example.jp", spfInclude: null });
    await operator.call("POST", `${base}/test`);
    const code = /\d{6}/.exec(this.mails.pop()!.text)![0];
    const r = await operator.call("POST", `${base}/enable`, { enabled: true, code, consent: "yes" });
    if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  }
  close(): void {
    this.db.close();
    rmSync(this.dir, { recursive: true, force: true });
  }
}
