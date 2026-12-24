// Writes tests/fixtures/format-v1.json: fixed inputs that any implementation of docs/FORMAT.md must open.
// Run once per format version. Regenerating it for an existing version would hide an incompatible change.
import { existsSync, writeFileSync } from "node:fs";
import { utf8 } from "../shared/bytes.ts";
import { deriveFileKey } from "../shared/kdf.ts";
import { deriveIdentity, enrollmentTag } from "../shared/identity.ts";
import { deriveEnrollKey, deriveLink, sealWithLink } from "../shared/link.ts";
import { sealManifest } from "../shared/manifest.ts";
import { encryptStream } from "../shared/stream.ts";
import { wrapFor } from "../shared/wrap.ts";

const out = "tests/fixtures/format-v1.json";
if (existsSync(out)) throw new Error(`${out} already exists`);
const fill = (n: number, v: number) => new Uint8Array(n).fill(v);
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const packageKey = fill(32, 1), packageId = fill(16, 2), prf = fill(32, 3), linkKey = fill(32, 4), salt = fill(16, 5);
const id = deriveIdentity(prf, "recipient", "tenant-1");
const plain = utf8("fumibako 文箱\n");
const ct = new Uint8Array(await new Response(new Blob([plain]).stream().pipeThrough(encryptStream(deriveFileKey(packageKey, packageId, 0), fill(16, 6)))).arrayBuffer());
const link = deriveLink(linkKey, packageId), linkPass = deriveLink(linkKey, packageId, { text: "合言葉", salt });
writeFileSync(out, JSON.stringify({
  packageKey: hex(packageKey), packageId: hex(packageId), prf: hex(prf), linkKey: hex(linkKey), salt: hex(salt),
  tenantId: "tenant-1", email: "b@example.com", passphrase: "合言葉",
  file: { plaintext: hex(plain), ciphertext: hex(ct) },
  manifest: { json: { v: 1, message: "hello", files: [{ name: "a.txt", size: plain.length, type: "text/plain" }] },
    box: hex(sealManifest(packageKey, packageId, { v: 1, message: "hello", files: [{ name: "a.txt", size: plain.length, type: "text/plain" }] })) },
  identity: { publicKey: hex(id.publicKey), wrapped: hex(wrapFor(id.publicKey, packageKey, { purpose: "recipient", packageId })) },
  link: { authToken: hex(link.authToken), box: hex(sealWithLink(link.wrapKey, packageKey, packageId)), authTokenWithPassphrase: hex(linkPass.authToken) },
  enrollmentTag: hex(enrollmentTag(deriveEnrollKey(linkKey, packageId), { tenantId: "tenant-1", packageId, email: "b@example.com", publicKey: id.publicKey })),
}, null, 2) + "\n");
