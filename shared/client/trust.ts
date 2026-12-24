// Decides which stored keys a sender may use. The server is not trusted here: it could answer with its own key.
import { equalBytes, fromBase64Url, toBase64Url, utf8 } from "../bytes.ts";
import { fingerprint, verifyEnrollmentTag, type Identity } from "../identity.ts";
import { label } from "../kdf.ts";
import { deriveEnrollKey } from "../link.ts";
import { open, seal, unwrapWith } from "../wrap.ts";
import { type Api } from "./api.ts";
import type { SendContext } from "./send.ts";

export interface Pins {
  v: 1;
  /** address -> fingerprint */
  r: Record<string, string>;
  /** audit key id -> fingerprint */
  a: Record<string, string>;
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

const own = (o: Record<string, string>, k: string): string | undefined => (Object.hasOwn(o, k) ? o[k] : undefined);

/** Adds newly proven keys to `pins`; the caller saves them. */
export function judgeRecipients(emails: string[], reply: LookupReply, me: Identity, tenantId: string, pins: Pins): Trust[] {
  return emails.map((email): Trust => {
    const r = reply.recipients.find((x) => x.email === email);
    const pinned = own(pins.r, email);
    if (!r) return { email, state: pinned ? "changed" : "enroll" };
    const publicKey = fromBase64Url(r.publicKey);
    const print = toBase64Url(fingerprint(publicKey));
    if (pinned === print) return { email, state: "trusted", id: r.id, publicKey };
    if (r.proof) {
      const packageId = fromBase64Url(r.proof.packageId);
      try {
        const linkKey = unwrapWith(me.secretKey, me.publicKey, fromBase64Url(r.proof.senderWrapped), { purpose: "sender", packageId });
        if (verifyEnrollmentTag(deriveEnrollKey(linkKey, packageId), { tenantId, packageId, email, publicKey }, fromBase64Url(r.proof.tag))) {
          pins.r[email] = print;
          return { email, state: "trusted", id: r.id, publicKey };
        }
      } catch {
        // Wrapped for this member's earlier passkey: nothing can be proven with it.
        if (!pinned) return { email, state: "enroll" };
      }
      return { email, state: "changed" };
    }
    return { email, state: pinned ? "changed" : "enroll" };
  });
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
