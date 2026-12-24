// One DKIM-signed message per call, through an SMTP relay.
import { createMessage, type Receipt } from "@upyo/core";
import { SmtpTransport, type SmtpConfig } from "@upyo/smtp";

export interface RelayConfig {
  host: string;
  /** 465: TLS from the start. 587: STARTTLS, required. */
  port: number;
  username: string | null;
  password: string | null;
  domain: string;
  dkim: { selector: string; privateKeyPem: string };
}
export interface OutgoingMail {
  fromName: string;
  to: string;
  subject: string;
  text: string;
}
export interface SendOutcome {
  ok: boolean;
  response: string;
}
export type MailTransport = (relay: RelayConfig, mail: OutgoingMail) => Promise<SendOutcome>;

/** Names come from users: no line breaks, and nothing that could pass for an address. */
export const cleanName = (s: string): string => s.replace(/[\u0000-\u001f\u007f<>@"\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 64);

export function smtpOptions(r: RelayConfig): SmtpConfig {
  return {
    host: r.host,
    port: r.port,
    secure: r.port === 465,
    requireTls: r.port !== 465,
    pool: false,
    connectionTimeout: 10_000,
    socketTimeout: 20_000,
    localName: r.domain,
    ...(r.username ? { auth: { user: r.username, pass: r.password ?? "" } } : {}),
    dkim: {
      signatures: [{
        signingDomain: r.domain, selector: r.dkim.selector, privateKey: r.dkim.privateKeyPem,
        headerFields: ["from", "to", "subject", "date", "message-id", "mime-version", "content-type", "auto-submitted"],
      }],
    },
  };
}

function outcomeOf(r: Receipt): SendOutcome {
  if (r.successful) return { ok: true, response: "accepted" };
  const d = (r.errors?.[0]?.providerDetails ?? {}) as { response?: unknown };
  return { ok: false, response: (typeof d.response === "string" ? d.response : r.errorMessages[0] ?? "unknown error").slice(0, 300) };
}

export async function sendWith(options: SmtpConfig, domain: string, mail: OutgoingMail): Promise<SendOutcome> {
  const transport = new SmtpTransport(options);
  try {
    return outcomeOf(await transport.send(createMessage({
      from: { name: cleanName(mail.fromName), address: `no-reply@${domain}` as `${string}@${string}` },
      to: mail.to, subject: mail.subject, content: { text: mail.text.replace(/\r?\n/g, "\r\n") }, headers: { "Auto-Submitted": "auto-generated" },
    })));
  } catch (e) {
    return { ok: false, response: (e instanceof Error ? e.message : "unknown error").slice(0, 300) };
  } finally {
    await transport.closeAllConnections().catch(() => {});
  }
}
export const smtpTransport: MailTransport = (relay, mail) => sendWith(smtpOptions(relay), relay.domain, mail);
