import type { Database } from "../db/sqlite.ts";
import type { Config } from "../config.ts";
import { AppError } from "../errors.ts";
import { newId } from "../ids.ts";
import { DAY } from "../limits.ts";
import { assertPublicHost, type Lookup } from "../net/public-address.ts";
import { countUsage } from "../packages/store.ts";
import { openSecret } from "../secrets.ts";
import type { Scope } from "../tenants/scope.ts";
import { tenantById } from "../tenants/store.ts";
import { renderMail, type MailData, type MailKind } from "./messages.ts";
import type { MailTransport, RelayConfig, SendOutcome } from "./transport.ts";

export const SERVER = "server";
const MAILS_PER_MEMBER_PER_DAY = 200;

export interface MailRow {
  tenant_id: string;
  enabled: number;
  host: string;
  port: number;
  username: string | null;
  password_enc: string | null;
  domain: string;
  dkim_selector: string;
  dkim_private_enc: string;
  dkim_public: string;
  spf_include: string | null;
  test_code_hash: string | null;
  test_expires_at: number | null;
  test_attempts: number;
  tested_at: number | null;
}
export const mailRow = (db: Database, owner: string) => db.query("SELECT * FROM mail_settings WHERE tenant_id = $owner").get({ owner }) as MailRow | null;

export class Mailer {
  private readonly pending = new Set<Promise<unknown>>();
  constructor(private readonly db: Database, private readonly config: Config, private readonly transport: MailTransport, private readonly lookup: Lookup, private readonly now: () => number) {
    // A crash leaves rows at "sending"; nobody knows whether those messages went out.
    db.query("UPDATE mail_deliveries SET status = 'unknown' WHERE status = 'sending'").run();
  }

  /** The organization's own relay, else the server's. An own relay that is off or untested does not fall back: mail would leave another way than its owners chose. */
  settingsFor(tenantId: string): MailRow | null {
    const row = mailRow(this.db, tenantId) ?? mailRow(this.db, SERVER);
    return row?.enabled ? row : null;
  }
  enabled = (tenantId: string): boolean => this.settingsFor(tenantId) !== null;

  /** Organizations on a shared server must not reach its internal network; a private server may use an internal relay. */
  async checkHost(owner: string, host: string): Promise<void> {
    if (owner !== SERVER && this.config.signup !== "closed") await assertPublicHost(host, this.lookup);
  }

  async sendVia(row: MailRow, fromName: string, to: string, content: { subject: string; text: string }): Promise<SendOutcome> {
    await this.checkHost(row.tenant_id, row.host);
    const relay: RelayConfig = {
      host: row.host, port: row.port, username: row.username, domain: row.domain,
      password: row.password_enc && openSecret(this.config.masterKey, `smtp-password|${row.tenant_id}`, row.password_enc),
      dkim: { selector: row.dkim_selector, privateKeyPem: openSecret(this.config.masterKey, `dkim-key|${row.tenant_id}`, row.dkim_private_enc) },
    };
    return this.transport(relay, { fromName, to, ...content });
  }

  /** `memberId`: whose daily allowance this uses. Throws when mail is off, a limit is reached, or the relay refuses. */
  async send<K extends MailKind>(s: Scope, memberId: string, kind: K, to: string, data: MailData[K], packageId: string | null = null): Promise<void> {
    const row = this.settingsFor(s.tenantId);
    if (!row) throw new AppError(409, "MAIL_DISABLED");
    const id = newId();
    const at = this.now();
    s.transaction(() => {
      const n = s.get<{ n: number }>("SELECT count(*) n FROM mail_deliveries WHERE tenant_id = $t AND member_id = $memberId AND created_at > $since", { memberId, since: at - DAY })!.n;
      if (n >= MAILS_PER_MEMBER_PER_DAY) throw new AppError(429, "MAIL_LIMIT");
      countUsage(s, "mails", 1, at);
      s.run("INSERT INTO mail_deliveries (id, tenant_id, member_id, package_id, kind, to_address, status, created_at) VALUES ($id, $t, $memberId, $packageId, $kind, $to, 'sending', $at)", { id, memberId, packageId, kind, to, at });
    });
    const out = await this.sendVia(row, tenantById(this.db, s.tenantId)!.name, to, renderMail(kind, data)).catch((): SendOutcome => ({ ok: false, response: "not sent" }));
    s.run("UPDATE mail_deliveries SET status = $status, response = $response WHERE id = $id AND tenant_id = $t", { id, status: out.ok ? "sent" : "failed", response: out.response });
    if (!out.ok) throw new AppError(502, "MAIL_FAILED");
  }

  /** For notices that must not delay or fail the request. The result is on the delivery record. */
  sendLater<K extends MailKind>(s: Scope, memberId: string, kind: K, to: string, data: MailData[K], packageId: string | null = null): void {
    const p: Promise<unknown> = this.send(s, memberId, kind, to, data, packageId).catch(() => {}).finally(() => this.pending.delete(p));
    this.pending.add(p);
  }
  async settled(): Promise<void> {
    await Promise.all(this.pending);
  }
}
