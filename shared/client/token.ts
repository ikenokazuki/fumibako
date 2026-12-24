import { fromBase64Url, toBase64Url } from "../bytes.ts";
import { fingerprint } from "../identity.ts";
import { ApiError } from "./api.ts";
import type { SendContext } from "./send.ts";

/** What the web client shows for copying: the server's token plus the fingerprint of the member's own key, which the server never adds. */
export const cliToken = (token: string, publicKey: Uint8Array): string => `${token}.${toBase64Url(fingerprint(publicKey))}`;

export function parseCliToken(text: string): { token: string; fingerprint: string } {
  const m = /^(fbk_[\w-]{43})\.([\w-]{43})$/.exec(text.trim());
  if (!m) throw new ApiError(0, "TOKEN_INVALID");
  return { token: m[1]!, fingerprint: m[2]! };
}
/** The sender's key from the server's answer, accepted only if it is the one the token was made with. */
export function checkedSenderKey(ctx: SendContext, expected: string): Uint8Array {
  const key = fromBase64Url(ctx.publicKey);
  if (toBase64Url(fingerprint(key)) !== expected) throw new ApiError(0, "SENDER_KEY_CHANGED");
  return key;
}
