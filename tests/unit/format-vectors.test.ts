import { expect, test } from "bun:test";
import v from "../fixtures/format-v1.json" with { type: "json" };
import { deriveFileKey } from "../../shared/kdf.ts";
import { deriveIdentity, enrollmentTag } from "../../shared/identity.ts";
import { deriveEnrollKey, deriveLink, openWithLink } from "../../shared/link.ts";
import { openManifest } from "../../shared/manifest.ts";
import { decryptStream } from "../../shared/stream.ts";
import { unwrapWith } from "../../shared/wrap.ts";

const b = (hex: string) => new Uint8Array(Buffer.from(hex, "hex"));
const hex = (x: Uint8Array) => Buffer.from(x).toString("hex");

test("format v1 opens the fixed vectors", async () => {
  const pk = b(v.packageKey), id = b(v.packageId), lk = b(v.linkKey);
  const plain = await new Response(new Blob([b(v.file.ciphertext)]).stream().pipeThrough(decryptStream(deriveFileKey(pk, id, 0)))).arrayBuffer();
  expect(hex(new Uint8Array(plain))).toBe(v.file.plaintext);
  expect(openManifest(pk, id, b(v.manifest.box))).toEqual(v.manifest.json as never);
  const me = deriveIdentity(b(v.prf), "recipient", v.tenantId);
  expect(hex(me.publicKey)).toBe(v.identity.publicKey);
  expect(hex(unwrapWith(me.secretKey, me.publicKey, b(v.identity.wrapped), { purpose: "recipient", packageId: id }))).toBe(v.packageKey);
  const link = deriveLink(lk, id);
  expect(hex(link.authToken)).toBe(v.link.authToken);
  expect(hex(openWithLink(link.wrapKey, b(v.link.box), id))).toBe(v.packageKey);
  expect(hex(deriveLink(lk, id, { text: v.passphrase, salt: b(v.salt) }).authToken)).toBe(v.link.authTokenWithPassphrase);
  expect(hex(enrollmentTag(deriveEnrollKey(lk, id), { tenantId: v.tenantId, packageId: id, email: v.email, publicKey: me.publicKey }))).toBe(v.enrollmentTag);
});
