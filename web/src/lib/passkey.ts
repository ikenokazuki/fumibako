// The browser's passkey prompt, with the PRF extension that yields the seed of the user's keys.
import { fromBase64Url, randomBytes, toBase64Url } from "../../../shared/bytes.ts";
import { ApiError } from "../../../shared/client/api.ts";
import type { PasskeyResult, Passkeys } from "../../../shared/client/enroll.ts";
import { PRF_SALT } from "../../../shared/identity.ts";

interface Descriptor { id: string; type: "public-key"; transports?: AuthenticatorTransport[] }
type CreateJson = Omit<PublicKeyCredentialCreationOptions, "challenge" | "user" | "excludeCredentials"> & { challenge: string; user: { id: string; name: string; displayName: string }; excludeCredentials?: Descriptor[] };
type GetJson = Omit<PublicKeyCredentialRequestOptions, "challenge" | "allowCredentials"> & { challenge: string; allowCredentials?: Descriptor[] };

const bin = (s: string) => fromBase64Url(s) as Uint8Array<ArrayBuffer>;
const text = (b: ArrayBuffer) => toBase64Url(new Uint8Array(b));
const descriptors = (list: Descriptor[] = []) => list.map((d) => ({ ...d, id: bin(d.id) }));
const extensions = { prf: { eval: { first: PRF_SALT as Uint8Array<ArrayBuffer> } } } as AuthenticationExtensionsClientInputs;

const prfOf = (c: PublicKeyCredential): Uint8Array | null => {
  const first = (c.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } }).prf?.results?.first;
  return first ? new Uint8Array(first) : null;
};
async function prompt<T>(run: () => Promise<Credential | null>): Promise<T> {
  if (!window.PublicKeyCredential) throw new ApiError(0, "PASSKEY_UNSUPPORTED");
  try {
    const c = await run();
    if (c) return c as T;
  } catch (e) {
    // The browser gives the same error for "cancelled", "timed out" and "no passkey here".
    if (!(e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "AbortError"))) throw new ApiError(0, "PASSKEY_FAILED");
  }
  throw new ApiError(0, "PASSKEY_CANCELLED");
}
/** Everything the server needs; the PRF output is left out. */
const common = (c: PublicKeyCredential) => ({ id: c.id, rawId: text(c.rawId), type: c.type, clientExtensionResults: {}, authenticatorAttachment: c.authenticatorAttachment ?? undefined });

export const browserPasskeys: Passkeys = {
  async create(input): Promise<PasskeyResult> {
    const o = input as CreateJson;
    const can = await window.PublicKeyCredential?.getClientCapabilities?.().catch(() => null);
    if ((can as Record<string, boolean> | null | undefined)?.["extension:prf"] === false) throw new ApiError(0, "PRF_UNAVAILABLE");
    const c = await prompt<PublicKeyCredential>(() => navigator.credentials.create({
      publicKey: { ...o, challenge: bin(o.challenge), user: { ...o.user, id: bin(o.user.id) }, excludeCredentials: descriptors(o.excludeCredentials), extensions },
    }));
    let prf = prfOf(c);
    try {
      if (!prf && (c.getClientExtensionResults() as { prf?: { enabled?: boolean } }).prf?.enabled !== false) {
        // Many authenticators give the output only when signing in. This local challenge is never sent anywhere.
        prf = prfOf(await prompt<PublicKeyCredential>(() => navigator.credentials.get({
          publicKey: { challenge: randomBytes(32) as Uint8Array<ArrayBuffer>, rpId: o.rp.id!, userVerification: "required", allowCredentials: [{ id: c.rawId, type: "public-key" }], extensions },
        })));
      }
      if (!prf) throw new ApiError(0, "PRF_UNAVAILABLE");
    } catch (e) {
      // The provider already keeps a passkey that nobody will use; browsers that can, remove it.
      await (PublicKeyCredential as unknown as { signalUnknownCredential?: (x: object) => Promise<void> }).signalUnknownCredential?.({ rpId: o.rp.id, credentialId: c.id }).catch(() => {});
      throw e;
    }
    const r = c.response as AuthenticatorAttestationResponse;
    return { prf, response: { ...common(c), response: { clientDataJSON: text(r.clientDataJSON), attestationObject: text(r.attestationObject), transports: r.getTransports?.() ?? [] } } };
  },
  async get(input): Promise<PasskeyResult> {
    const o = input as GetJson;
    const c = await prompt<PublicKeyCredential>(() => navigator.credentials.get({
      publicKey: { ...o, challenge: bin(o.challenge), allowCredentials: descriptors(o.allowCredentials), extensions },
    }));
    const prf = prfOf(c);
    if (!prf) throw new ApiError(0, "PRF_UNAVAILABLE");
    const r = c.response as AuthenticatorAssertionResponse;
    return { prf, response: { ...common(c), response: { clientDataJSON: text(r.clientDataJSON), authenticatorData: text(r.authenticatorData), signature: text(r.signature), userHandle: r.userHandle ? text(r.userHandle) : undefined } } };
  },
};
