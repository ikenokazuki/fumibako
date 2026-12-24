// Builds dist/npm, the package for the npm registry. Everything is bundled, so installing it installs nothing else.
import { chmodSync, cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const out = join(root, "dist/npm");
rmSync(out, { recursive: true, force: true });
const r = await Bun.build({
  entrypoints: [join(root, "npm/index.ts"), join(root, "cli/main.ts")], outdir: out, target: "node", splitting: true, minify: { syntax: true },
  naming: { entry: "[name].mjs", chunk: "chunk-[hash].mjs" },
});
if (!r.success) throw new AggregateError(r.logs, "Building the package failed");
chmodSync(join(out, "main.mjs"), 0o755);
cpSync(join(root, "dist/public"), join(out, "public"), { recursive: true });
for (const f of ["README.md", "README.ja.md", "LICENSE", "NOTICE", "THIRD_PARTY_LICENSES"]) cpSync(join(root, f), join(out, f));
cpSync(join(root, "npm/index.d.ts"), join(out, "index.d.ts"));
const { version, description, license } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const repo = "https://github.com/ikenokazuki/fumibako";
writeFileSync(join(out, "package.json"), `${JSON.stringify({
  name: "fumibako", version, description, license, type: "module",
  keywords: ["file-sharing", "file-transfer", "end-to-end-encryption", "e2ee", "passkeys", "webauthn", "post-quantum", "self-hosted"],
  repository: { type: "git", url: `git+${repo}.git` }, homepage: `${repo}#readme`, bugs: `${repo}/issues`,
  bin: { fumibako: "main.mjs" }, exports: { ".": { types: "./index.d.ts", default: "./index.mjs" } }, engines: { node: ">=22.13", bun: ">=1.5" },
}, null, 2)}\n`);
