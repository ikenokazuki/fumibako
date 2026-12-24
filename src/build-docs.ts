import { cpSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const PAGES = {
  HOW_IT_WORKS: { en: "How it works", ja: "仕組み" }, THREAT_MODEL: { en: "Threat model", ja: "安全性の考え方" },
  FORMAT: { en: "File format", ja: "ファイル形式" }, ARCHITECTURE: { en: "Architecture", ja: "プログラムの構成" },
};
const TEXT = {
  en: { skip: "Skip to content", nav: "Documentation", toc: "On this page", table: "Table", code: "Code" },
  ja: { skip: "本文へ移動", nav: "技術資料", toc: "このページの内容", table: "表", code: "コード" },
};
type Lang = keyof typeof TEXT;

function page(name: string, lang: Lang, markdown: string, css: string): string {
  const t = TEXT[lang];
  const suffix = lang === "ja" ? ".ja" : "";
  const known = name in PAGES;
  const toc: string[] = [];
  let region = 0;
  const body = Bun.markdown.html(markdown, { headings: true })
    .replace(/href="([^":#]+)\.md(#[^"]*)?"/g, 'href="$1.html$2"')
    // Bun's own ids drop everything but ASCII, which leaves nothing of a Japanese heading.
    .replace(/<h([1-6]) id="[^"]*"><a [^>]*>(.*?)<\/a><\/h\1>/g, (_, level: string, text: string) => {
      const id = text.replace(/<[^>]*>|&\w+;/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
      if (level === "2") toc.push(`<li><a href="#${id}">${text}</a></li>`);
      return `<h${level} id="${id}"><a href="#${id}">${text}</a></h${level}>`;
    })
    .replace(/ align="\w+"/g, "")
    .replace(/<tbody>[^]*?<\/tbody>/g, (rows) => rows.replace(/<tr><td>(.*?)<\/td>/g, '<tr><th scope="row">$1</th>'))
    .replace(/<th>/g, '<th scope="col">').replace(/<th scope="col"><\/th>/g, "<td></td>")
    // Wide content scrolls by itself, with the keyboard too.
    .replace(/<table>/g, () => `<div class="scroll" tabindex="0" role="region" aria-label="${t.table} ${++region}"><table>`).replace(/<\/table>/g, "</table></div>")
    .replace(/<pre>/g, () => `<pre tabindex="0" role="region" aria-label="${t.code} ${++region}">`);
  const title = /<h1[^>]*>(?:<a [^>]*>)?(.*?)<\/?(?:a|h1)>/.exec(body)?.[1];
  if (!title) throw new Error(`${name} has no title`);
  const up = "../".repeat(name.split("/").length - 1);
  const nav = Object.entries(PAGES).map(([p, titles]) => `<a href="${up}${p}${suffix}.html"${p === name ? ' aria-current="page"' : ""}>${titles[lang]}</a>`).join("\n");
  const contents = toc.length > 3 ? `<details class="toc" open><summary>${t.toc}</summary><ul>${toc.join("")}</ul></details>\n` : "";
  const ids = [...body.matchAll(/<h[1-6] id="([^"]*)"/g)].map((m) => m[1]);
  if (ids.includes("") || new Set(ids).size !== ids.length) throw new Error(`${name} (${lang}) has headings that cannot be told apart`);
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex">
<title>${title} - Fumibako</title>
<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="${css}">
</head>
<body>
<a href="#main" class="skip">${t.skip}</a>
<header>
<a class="brand" href="/"><img src="/assets/favicon.svg" alt="" width="28" height="28">Fumibako</a>
<nav aria-label="${t.nav}">
${nav}
</nav>
${known ? `<div class="who"><a href="${name}${lang === "ja" ? "" : ".ja"}.html" lang="${lang === "ja" ? "en" : "ja"}" hreflang="${lang === "ja" ? "en" : "ja"}">${lang === "ja" ? "English" : "日本語"}</a></div>` : ""}
</header>
<main id="main" class="doc" tabindex="-1">
${body.replace("</h1>\n", `</h1>\n${contents}`)}</main>
</body>
</html>
`;
}

/** Turns the design documents into pages that need no script. Stops at a link that leads nowhere. */
export async function buildDocs(from: string, to: string, css: string): Promise<void> {
  const pages = new Map<string, string>();
  const add = (name: string, lang: Lang) => pages.set(`${name}${lang === "ja" ? ".ja" : ""}.html`, page(name, lang, readFileSync(join(from, `${name}${lang === "ja" ? ".ja" : ""}.md`), "utf8"), css));
  for (const p of Object.keys(PAGES)) { add(p, "en"); add(p, "ja"); }
  for (const f of readdirSync(join(from, "decisions"))) add(`decisions/${f.replace(/\.md$/, "")}`, "en");
  const images = readdirSync(join(from, "images")).filter((f) => f.endsWith(".svg")).map((f) => `images/${f}`);
  for (const [path, html] of pages) {
    for (const [, target, id] of html.matchAll(/(?:href|src)="(?!https:|\/)([^"#]*)(?:#([^"]*))?"/g)) {
      const goal = target ? join(dirname(path), target) : path;
      const found = images.includes(goal) || (pages.has(goal) && (!id || pages.get(goal)!.includes(`id="${id}"`)));
      if (!found) throw new Error(`docs/${path}: the link to ${target}${id ? `#${id}` : ""} leads nowhere`);
    }
    await Bun.write(join(to, path), html);
  }
  mkdirSync(join(to, "images"), { recursive: true });
  for (const f of images) cpSync(join(from, f), join(to, f));
}
