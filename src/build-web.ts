import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDocs } from "./build-docs.ts";

const root = join(import.meta.dir, "..");
const out = join(root, "dist/public");
const assets = join(out, "assets");
rmSync(out, { recursive: true, force: true });
mkdirSync(assets, { recursive: true });

async function build(entry: string, define: Record<string, string> = {}): Promise<string> {
  const r = await Bun.build({
    entrypoints: [join(root, "web/src", entry)], outdir: assets, target: "browser", minify: true, naming: "[name]-[hash].[ext]", define: { "process.env.NODE_ENV": '"production"', ...define },
  });
  if (!r.success) throw new AggregateError(r.logs, `Building ${entry} failed`);
  return `/assets/${r.outputs[0]!.path.split("/").pop()}`;
}
/** The scanner comes ready to serve; only its name needs a hash. */
function copy(from: string, name: string, ext: string): string {
  const data = readFileSync(fileURLToPath(import.meta.resolve(from)));
  const file = `${name}-${createHash("sha256").update(data).digest("hex").slice(0, 8)}.${ext}`;
  writeFileSync(join(assets, file), data);
  return `/assets/${file}`;
}
const worker = await build("worker.ts");
const scanner = { worker: copy("kanshiki/worker", "scanner", "js"), model: copy("kanshiki/model.bin", "scanner-model", "bin") };
const main = await build("main.tsx", { WORKER_URL: JSON.stringify(worker), SCANNER: JSON.stringify(scanner) });
const css = await build("styles/app.css");
await Bun.write(join(assets, "favicon.svg"), Bun.file(join(root, "web/src/favicon.svg")));
await Bun.write(join(out, "index.html"), `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex">
<title>Fumibako</title>
<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="${css}">
</head>
<body>
<div id="root"><noscript>Fumibako decrypts files in your browser, so it needs JavaScript. / ファイルの復号をブラウザで行うため、JavaScript が必要です。</noscript></div>
<script type="module" src="${main}"></script>
</body>
</html>
`);
await buildDocs(join(root, "docs"), join(out, "docs"), css);
const files = (readdirSync(out, { recursive: true }) as string[]).filter((f) => /\.\w+$/.test(f)).sort();
for (const f of files) console.log(f, Bun.file(join(out, f)).size);
// Published with each release, so anyone can compare what a server delivers.
await Bun.write(join(root, "dist/web-assets.sha256"), files.map((f) => `${createHash("sha256").update(readFileSync(join(out, f))).digest("hex")}  ${f}\n`).join(""));
