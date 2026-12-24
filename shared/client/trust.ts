// Decides which stored keys a sender may use. The server is not trusted here: it could answer with its own key.
import { equalBytes, fromBase64Url, toBase64Url, utf8 } from "../bytes.ts";
import { fingerprint, verifyEnrollmentTag } from "../identity.ts";
import { label } from "../kdf.ts";
import { deriveEnrollKey, openEnrollKey } from "../link.ts";
import { open, seal } from "../wrap.ts";
import { type Api } from "./api.ts";
import type { SendContext } from "./send.ts";

export interface Pins {
  v: 1;
  /** address -> fingerprint */
  r: Record<string, string>;
  /** audit key id -> fingerprint */
  a: Record<string, string>;
  /** address -> fingerprints that were replaced by a newer one. The server must not bring them back with an old proof. */
  x?: Record<string, string[]>;
}
const NO_PINS = (): Pins => ({ v: 1, r: {}, a: {} });
const AAD = label("pins-box");

export interface PinStore { pins: Pins; version: number }

export async function loadPins(api: Api, pinKey: Uint8Array): Promise<PinStore> {
  const r = await api.json<{ pins: string | null; version: number }>("GET", "/recipients/pins");
  if (r.pins === null) return { pins: NO_PINS(), version: r.version };
  return { pins: JSON.parse(new TextDecoder().decode(open(pinKey, fromBase64Url(r.pins), AAD))) as Pins, version: r.version };
}
export async function savePins(api: Api, pinKey: Uint8Array, s: PinStore): Promise<PinStore> {
  const { version } = await api.json<{ version: number }>("PUT", "/recipients/pins", { pins: toBase64Url(seal(pinKey, utf8(JSON.stringify(s.pins)), AAD)), version: s.version });
  return { pins: s.pins, version };
}

export interface LookupReply {
  mailEnabled: boolean;
  recipients: { id: string; email: string; publicKey: string; proof: { packageId: string; senderWrapped: string; tag: string } | null }[];
}
export type Trust =
  | { email: string; state: "trusted"; id: string; publicKey: Uint8Array }
  /** No key this sender can check: send a link that carries the key. */
  | { email: string; state: "enroll" }
  /** The key is not the one this sender knows. Same cure as "enroll", but the sender must be told. */
  | { email: string; state: "changed" };

const own = <T>(o: Record<string, T>, k: string): T | undefined => (Object.hasOwn(o, k) ? o[k] : undefined);

/** Adds newly proven keys to `pins`; the caller saves them. `boxKey` is the sender's `deriveEnrollBoxKey`. */
export function judgeRecipients(emails: string[], reply: LookupReply, boxKey: Uint8Array, tenantId: string, pins: Pins): Trust[] {
  return emails.map((email): Trust => {
    const r = reply.recipients.find((x) => x.email === email);
    const pinned = own(pins.r, email);
    const unproven = { email, state: pinned ? "changed" : "enroll" } as const;
    if (!r) return unproven;
    const publicKey = fromBase64Url(r.publicKey);
    const print = toBase64Url(fingerprint(publicKey));
    if (pinned === print) return { email, state: "trusted", id: r.id, publicKey };
    if (!r.proof) return unproven;
    const packageId = fromBase64Url(r.proof.packageId);
    let linkKey: Uint8Array;
    try {
      linkKey = openEnrollKey(boxKey, fromBase64Url(r.proof.senderWrapped), packageId, email);
    } catch {
      // Made with this member's earlier passkey, or forged: it proves nothing.
      return unproven;
    }
    const retired = own(pins.x ?? {}, email) ?? [];
    if (retired.includes(print) || !verifyEnrollmentTag(deriveEnrollKey(linkKey, packageId), { tenantId, packageId, email, publicKey }, fromBase64Url(r.proof.tag))) return { email, state: "changed" };
    if (pinned) (pins.x ??= {})[email] = [...retired, pinned];
    pins.r[email] = print;
    return { email, state: "trusted", id: r.id, publicKey };
  });
}
/** The sender decided to let these people register again, with whatever passkey they have now. */
export function forgetRecipients(emails: string[], pins: Pins): void {
  for (const e of emails) {
    delete pins.r[e];
    if (pins.x) delete pins.x[e];
  }
}

/** Audit keys this sender has not accepted yet. Sending waits until they are accepted. */
export function unknownAuditKeys(ctx: SendContext, pins: Pins): SendContext["auditKeys"] {
  return ctx.auditKeys.filter((k) => {
    const pinned = own(pins.a, k.id);
    return !pinned || !equalBytes(fromBase64Url(pinned), fingerprint(fromBase64Url(k.publicKey)));
  });
}
export function acceptAuditKeys(ctx: SendContext, pins: Pins): void {
  pins.a = Object.fromEntries(ctx.auditKeys.map((k) => [k.id, toBase64Url(fingerprint(fromBase64Url(k.publicKey)))]));
}
