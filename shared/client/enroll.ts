import { fromBase64Url, toBase64Url } from "../bytes.ts";
import { deriveIdentity, enrollmentTag } from "../identity.ts";
import { deriveEnrollKey, deriveLink, openWithLink } from "../link.ts";
import { wrapFor } from "../wrap.ts";
import type { Api } from "./api.ts";
import { openReply, openWithIdentity, type LinkInfo, type OpenedPackage, type OpenedReply } from "./receive.ts";

export interface PasskeyResult { response: unknown; prf: Uint8Array }
/** Shows the browser's passkey prompt; tests use a virtual authenticator. */
export interface Passkeys {
  create(options: unknown): Promise<PasskeyResult>;
  get(options: unknown): Promise<PasskeyResult>;
}
/** `replace`: the person lost the passkey this address was registered with; earlier deliveries can no longer be opened. */
export type PasskeyChoice = "new" | "existing" | "replace";
interface OptionsReply { challengeId: string; tenantId: string; options: unknown; email: string; wrapped: string }

const proofOf = (linkKey: Uint8Array, info: LinkInfo) => deriveLink(linkKey, fromBase64Url(info.packageId));

export function requestCode(api: Api, grantId: string, linkKey: Uint8Array, info: LinkInfo): Promise<{ email: string }> {
  return api.json("POST", `/enroll/${grantId}/code`, { authToken: toBase64Url(proofOf(linkKey, info).authToken) });
}

/** Registers this person's key, vouched for with the link key, and opens the package. */
export async function enroll(api: Api, passkeys: Passkeys, e: { grantId: string; linkKey: Uint8Array; info: LinkInfo; code: string; passkey: PasskeyChoice }): Promise<OpenedPackage> {
  const id = fromBase64Url(e.info.packageId);
  const link = proofOf(e.linkKey, e.info);
  const o = await api.json<OptionsReply>("POST", `/enroll/${e.grantId}/options`, { authToken: toBase64Url(link.authToken), code: e.code, passkey: e.passkey });
  const packageKey = openWithLink(link.wrapKey, fromBase64Url(o.wrapped), id);
  const { response, prf } = await (e.passkey === "existing" ? passkeys.get(o.options) : passkeys.create(o.options));
  const me = deriveIdentity(prf, "recipient", e.info.tenantId);
  const tag = enrollmentTag(deriveEnrollKey(e.linkKey, id), { tenantId: e.info.tenantId, packageId: id, email: o.email, publicKey: me.publicKey });
  const r = await api.json<OpenedReply>("POST", "/enroll/verify", {
    challengeId: o.challengeId, response, publicKey: toBase64Url(me.publicKey), tag: toBase64Url(tag), wrapped: toBase64Url(wrapFor(me.publicKey, packageKey, { purpose: "recipient", packageId: id })),
  });
  return openReply({ ...r, packageId: e.info.packageId }, packageKey);
}

export interface ReceiveInfo { challengeId: string; tenantId: string; options: unknown; orgName: string; audited: boolean; expiresAt: number }
export const receiveOptions = (api: Api, packageId: string): Promise<ReceiveInfo> => api.json("POST", `/receive/${packageId}/options`, {});
export async function receive(api: Api, passkeys: Passkeys, o: ReceiveInfo): Promise<OpenedPackage> {
  const { response, prf } = await passkeys.get(o.options);
  const r = await api.json<OpenedReply>("POST", "/receive/verify", { challengeId: o.challengeId, response });
  return openWithIdentity(r, deriveIdentity(prf, "recipient", o.tenantId), "recipient");
}
