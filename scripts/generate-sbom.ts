// What ends up in a release, from the production dependencies and what they need:
// a CycloneDX list, and the license texts that must travel with the programs.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

interface Pkg { packageManager?: string; name: string; version: string; license?: string; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }
const root = join(import.meta.dir, "..");
const read = (dir: string) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Pkg;
const app = read(root);
const found = new Map<string, Pkg & { dir: string }>();

/** The way Node.js finds packages: the nearest node_modules first. */
function locate(name: string, from: string): string | null {
  for (let dir = from; dir.startsWith(root); dir = dirname(dir)) {
    const at = join(dir, "node_modules", name);
    if (existsSync(join(at, "package.json"))) return at;
  }
  return null;
}
function visit(pkg: Pkg, dir: string): void {
  for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
    const at = locate(name, dir);
    if (!at) {
      if (pkg.dependencies?.[name]) throw new Error(`${name} is not installed`);
      continue;
    }
    const p = read(at);
    if (found.has(`${p.name}@${p.version}`)) continue;
    found.set(`${p.name}@${p.version}`, { ...p, dir: at });
    visit(p, at);
  }
}
visit(app, root);
const license = (p: Pkg) => (!p.license ? [] : /[ (]/.test(p.license) ? [{ expression: p.license }] : [{ license: { id: p.license } }]);
const all = [...found.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1));
writeFileSync(join(root, "docs/sbom.cdx.json"), `${JSON.stringify({
  bomFormat: "CycloneDX", specVersion: "1.5", version: 1,
  metadata: { component: { type: "application", name: app.name, version: app.version, licenses: license(app) } },
  components: [
    { type: "platform", name: "bun", version: app.packageManager!.split("@")[1], licenses: [{ license: { id: "MIT" } }] },
    ...all.map((p) => ({ type: "library", name: p.name, version: p.version, purl: `pkg:npm/${p.name.replace("@", "%40")}@${p.version}`, licenses: license(p) })),
  ],
}, null, 2)}\n`);

const texts = all.map((p) => {
  const files = readdirSync(p.dir).filter((f) => /^(licen[cs]e|copying|notice)/i.test(f)).sort();
  if (!files.length) console.warn(`${p.name} ${p.version} (${p.license}) has no license file`);
  const text = files.map((f) => readFileSync(join(p.dir, f), "utf8").trim()).join("\n\n") || `License: ${p.license}. The package contains no license file.`;
  return `${"=".repeat(78)}\n${p.name} ${p.version} (${p.license})\n${"=".repeat(78)}\n\n${text}\n`;
});
writeFileSync(join(root, "THIRD_PARTY_LICENSES"), `Fumibako contains the following software. The server program also contains the
Bun runtime: https://github.com/oven-sh/bun/blob/main/LICENSE.md

${texts.join("\n")}`);
console.log(`docs/sbom.cdx.json and THIRD_PARTY_LICENSES: ${all.length} packages`);
