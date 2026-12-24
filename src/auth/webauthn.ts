import type { Database } from "../db/sqlite.ts";
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type { Config } from "../config.ts";
import { AppError } from "../errors.ts";
import { newId } from "../ids.ts";

const CHALLENGE_TTL = 5 * 60_000;

export interface StoredPasskey {
  credential_id: string;
  public_key: Uint8Array;
  counter: number;
  transports: string;
}

/** The PRF output is the seed of the user's keys: refuse it even if a client sends it by mistake. */
function refusePrfOutput(response: { clientExtensionResults?: unknown }): void {
  const ext = response.clientExtensionResults as { prf?: { enabled?: boolean; results?: unknown } } | undefined;
  if (ext?.prf?.results !== undefined) throw new AppError(400, "PRF_OUTPUT_SENT");
  if (ext?.prf?.enabled === false) throw new AppError(400, "PRF_UNAVAILABLE");
}

function saveChallenge(db: Database, c: { tenantId: string; flow: string; challenge: string; data: unknown }, now: number): string {
  const id = newId();
  db.query("DELETE FROM challenges WHERE expires_at < $now").run({ now });
  db.query("INSERT INTO challenges VALUES ($id, $tenantId, $flow, $challenge, $data, $expires)").run({
    id, tenantId: c.tenantId, flow: c.flow, challenge: c.challenge, data: JSON.stringify(c.data), expires: now + CHALLENGE_TTL,
  });
  return id;
}

/** Single use: the row is deleted before anything is checked. */
export function takeChallenge<T>(db: Database, id: string, flow: string, now: number): { tenantId: string; challenge: string; data: T } {
  const row = db.query("DELETE FROM challenges WHERE id = $id AND flow = $flow RETURNING *").get({ id, flow }) as
    { tenant_id: string; challenge: string; data: string; expires_at: number } | null;
  if (!row || row.expires_at < now) throw new AppError(400, "CHALLENGE_EXPIRED");
  return { tenantId: row.tenant_id, challenge: row.challenge, data: JSON.parse(row.data) as T };
}

export async function registrationOptions(
  db: Database, config: Config, now: number,
  r: { tenantId: string; flow: string; data: unknown; userName: string; orgName: string },
) {
  const options = await generateRegistrationOptions({
    rpName: "Fumibako",
    rpID: config.rpId,
    // Shown in the passkey list, where one person may have entries for several organizations.
    userName: `${r.userName} (${r.orgName})`,
    userDisplayName: r.userName,
    attestationType: "none",
    authenticatorSelection: { userVerification: "required", residentKey: "required" },
  });
  return { challengeId: saveChallenge(db, { ...r, challenge: options.challenge }, now), tenantId: r.tenantId, options };
}

/** The addresses a passkey is registered for, in any organization. */
export const passkeyAddresses = (db: Database, credentialId: string): string[] =>
  (db.query("SELECT coalesce(r.email, m.email) AS email FROM passkeys p LEFT JOIN recipients r ON r.id = p.recipient_id LEFT JOIN members m ON m.id = p.member_id WHERE p.credential_id = $credentialId").all({ credentialId }) as { email: string }[]).map((r) => r.email);

export async function verifyRegistration(db: Database, config: Config, challenge: string, response: RegistrationResponseJSON): Promise<StoredPasskey> {
  refusePrfOutput(response);
  const v = await verifyRegistrationResponse({
    response, expectedChallenge: challenge, expectedOrigin: config.origin, expectedRPID: config.rpId, requireUserVerification: true,
  }).catch(() => null);
  if (!v?.verified) throw new AppError(400, "PASSKEY_INVALID");
  const c = v.registrationInfo.credential;
  // A new passkey has a new id. One that is known would let two people answer to the same passkey.
  if (passkeyAddresses(db, c.id).length) throw new AppError(400, "PASSKEY_INVALID");
  return { credential_id: c.id, public_key: c.publicKey, counter: c.counter, transports: JSON.stringify(c.transports ?? []) };
}

/** No allowCredentials: the browser offers its own passkeys, and the server does not reveal which ones it knows. */
export async function authenticationOptions(db: Database, config: Config, now: number, r: { tenantId: string; flow: string; data?: unknown }) {
  const options = await generateAuthenticationOptions({ rpID: config.rpId, userVerification: "required" });
  return { challengeId: saveChallenge(db, { ...r, data: r.data ?? {}, challenge: options.challenge }, now), tenantId: r.tenantId, options };
}

/** Returns the new signature counter. */
export async function verifyAuthentication(config: Config, challenge: string, response: AuthenticationResponseJSON, passkey: StoredPasskey): Promise<number> {
  refusePrfOutput(response);
  const v = await verifyAuthenticationResponse({
    response, expectedChallenge: challenge, expectedOrigin: config.origin, expectedRPID: config.rpId, requireUserVerification: true,
    credential: { id: passkey.credential_id, publicKey: new Uint8Array(passkey.public_key), counter: passkey.counter },
  }).catch(() => null);
  if (!v?.verified) throw new AppError(401, "PASSKEY_INVALID");
  return v.authenticationInfo.newCounter;
}
