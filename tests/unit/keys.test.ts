import { describe, expect, test } from "bun:test";
import { fromBase64Url, randomBytes, toBase64Url } from "../../shared/bytes.ts";
import { confirmationNumber, deriveIdentity, derivePinKey, enrollmentTag, verifyEnrollmentTag } from "../../shared/identity.ts";
import { deriveEnrollKey, deriveLink, newLinkKey, openWithLink, sealWithLink } from "../../shared/link.ts";
import { openManifest, sealManifest, type Manifest } from "../../shared/manifest.ts";
import { PUBLIC_KEY_SIZE, unwrapWith, wrapFor } from "../../shared/wrap.ts";

const id = randomBytes(16);
const prf = randomBytes(32);

describe("wrapping for a public key", () => {
  const me = deriveIdentity(prf, "recipient", "t1");
  const secret = randomBytes(32);
  const ctx = { purpose: "recipient", packageId: id } as const;
  const wrapped = wrapFor(me.publicKey, secret, ctx);
  test("round-trips", () => {
    expect(me.publicKey.length).toBe(PUBLIC_KEY_SIZE);
    expect(unwrapWith(me.secretKey, me.publicKey, wrapped, ctx)).toEqual(secret);
  });
  test("is bound to purpose, package and key", () => {
    const other = deriveIdentity(prf, "recipient", "t2");
    expect(() => unwrapWith(me.secretKey, me.publicKey, wrapped, { ...ctx, purpose: "audit" })).toThrow("DECRYPTION_FAILED");
    expect(() => unwrapWith(me.secretKey, me.publicKey, wrapped, { ...ctx, packageId: randomBytes(16) })).toThrow("DECRYPTION_FAILED");
    expect(() => unwrapWith(other.secretKey, other.publicKey, wrapped, ctx)).toThrow("DECRYPTION_FAILED");
  });
  test("changed bytes, short input and other versions are refused", () => {
    for (const at of [1, 1121, wrapped.length - 1]) {
      const bad = wrapped.slice();
      bad[at]! ^= 1;
      expect(() => unwrapWith(me.secretKey, me.publicKey, bad, ctx)).toThrow("DECRYPTION_FAILED");
    }
    expect(() => unwrapWith(me.secretKey, me.publicKey, wrapped.slice(0, 100), ctx)).toThrow("DECRYPTION_FAILED");
    expect(() => unwrapWith(me.secretKey, me.publicKey, new Uint8Array([2]), ctx)).toThrow("UNSUPPORTED_FORMAT");
    expect(() => wrapFor(new Uint8Array(10), secret, ctx)).toThrow("INVALID_PUBLIC_KEY");
  });
});

describe("links", () => {
  const lk = newLinkKey();
  const salt = randomBytes(16);
  test("round-trip, bound to the package", () => {
    const k = deriveLink(lk, id);
    const box = sealWithLink(k.wrapKey, prf, id);
    expect(openWithLink(k.wrapKey, box, id)).toEqual(prf);
    expect(() => openWithLink(deriveLink(lk, randomBytes(16)).wrapKey, box, id)).toThrow("DECRYPTION_FAILED");
    expect(k.authToken).not.toEqual(k.wrapKey);
  });
  test("a passphrase changes both keys, and full-width typing matches", () => {
    const a = deriveLink(lk, id, { text: "abc123", salt });
    expect(a).toEqual(deriveLink(lk, id, { text: "ａｂｃ１２３", salt }));
    expect(a.authToken).not.toEqual(deriveLink(lk, id).authToken);
    expect(a.authToken).not.toEqual(deriveLink(lk, id, { text: "abc124", salt }).authToken);
  });
  test("a cut link key is refused", () => {
    expect(() => deriveLink(lk.slice(0, 31), id)).toThrow("INVALID_LINK_KEY");
  });
});

describe("manifest", () => {
  const m: Manifest = { v: 1, message: "よろしく 📦", files: [{ name: "見積書.pdf", size: 0, type: "application/pdf" }] };
  test("round-trips and is bound to the package", () => {
    const box = sealManifest(prf, id, m);
    expect(openManifest(prf, id, box)).toEqual(m);
    expect(() => openManifest(prf, randomBytes(16), box)).toThrow("DECRYPTION_FAILED");
  });
  test("a wrong shape is refused", () => {
    const box = sealManifest(prf, id, { v: 1, message: "", files: [{ name: "a", size: -1, type: "" }] });
    expect(() => openManifest(prf, id, box)).toThrow("INVALID_MANIFEST");
  });
});

describe("identities", () => {
  test("same passkey, same key; other purpose or organization, other key", () => {
    const a = deriveIdentity(prf, "member", "t1");
    expect(deriveIdentity(prf, "member", "t1").publicKey).toEqual(a.publicKey);
    expect(deriveIdentity(prf, "audit", "t1").publicKey).not.toEqual(a.publicKey);
    expect(deriveIdentity(prf, "member", "t2").publicKey).not.toEqual(a.publicKey);
    expect(derivePinKey(prf, "t1")).not.toEqual(derivePinKey(prf, "t2"));
  });
  test("the enrollment tag covers organization, package, address and key", () => {
    const key = deriveEnrollKey(newLinkKey(), id);
    const claim = { tenantId: "t1", packageId: id, email: "A@example.com", publicKey: deriveIdentity(prf, "recipient", "t1").publicKey };
    const tag = enrollmentTag(key, claim);
    expect(verifyEnrollmentTag(key, { ...claim, email: "a@example.com" }, tag)).toBe(true);
    expect(verifyEnrollmentTag(key, { ...claim, email: "b@example.com" }, tag)).toBe(false);
    expect(verifyEnrollmentTag(key, { ...claim, tenantId: "t2" }, tag)).toBe(false);
    expect(verifyEnrollmentTag(key, { ...claim, packageId: randomBytes(16) }, tag)).toBe(false);
    expect(verifyEnrollmentTag(key, { ...claim, publicKey: deriveIdentity(prf, "recipient", "t2").publicKey }, tag)).toBe(false);
    expect(verifyEnrollmentTag(deriveEnrollKey(newLinkKey(), id), claim, tag)).toBe(false);
  });
  test("the confirmation number is 12 digits in groups of 4", () => {
    expect(confirmationNumber(deriveIdentity(prf, "audit", "t1").publicKey)).toMatch(/^\d{4} \d{4} \d{4}$/);
  });
});

test("base64url is strict", () => {
  expect(fromBase64Url(toBase64Url(id))).toEqual(id);
  for (const bad of ["a", "ab=", "a+b/", "AB CD", "AAB"]) expect(() => fromBase64Url(bad)).toThrow("INVALID_BASE64URL");
});
