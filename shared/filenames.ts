// File names come from the sender. They must not leave the chosen folder, hide their type or break a file system.
const MAX_BYTES = 200;
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;
const size = (s: string) => new TextEncoder().encode(s).length;

export function safeName(name: string): string {
  let s = name.normalize("NFC").split(/[/\\]/).pop()!
    // Control characters, and the invisible ones that can make "exe" look like "txt".
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
    .replace(/[<>:"|?*]/g, "_")
    .replace(/^[\s.]+|[\s.]+$/g, "");
  if (!s) s = "file";
  if (RESERVED.test(s)) s = `_${s}`;
  const dot = s.lastIndexOf(".");
  const ext = dot > 0 && size(s.slice(dot)) <= 20 ? s.slice(dot) : "";
  const base = [...(ext ? s.slice(0, dot) : s)];
  while (size(base.join("")) + size(ext) > MAX_BYTES) base.pop();
  return base.join("") + ext;
}

/** Windows and macOS take these for the same name. */
const same = (n: string) => n.normalize("NFC").toLowerCase();

/** One safe name per file; repeated names get " (2)", " (3)" and so on. */
export function safeNames(names: string[], taken: string[] = []): string[] {
  const used = new Set(taken.map(same));
  return names.map((name) => {
    const s = safeName(name);
    const dot = s.lastIndexOf(".");
    const [base, ext] = dot > 0 ? [s.slice(0, dot), s.slice(dot)] : [s, ""];
    let out = s;
    for (let n = 2; used.has(same(out)); n++) out = `${base} (${n})${ext}`;
    used.add(same(out));
    return out;
  });
}
