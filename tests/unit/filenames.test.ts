import { expect, test } from "bun:test";
import { safeName, safeNames } from "../../shared/filenames.ts";

test("names stay in the folder and show their real type", () => {
  const cases: [string, string][] = [
    ["../a", "a"], ["..\\..\\a.txt", "a.txt"], ["/etc/passwd", "passwd"], ["..", "file"], ["", "file"], ["a\u0000b\n.txt", "ab.txt"],
    ["invoice\u202Etxt.exe", "invoicetxt.exe"], [".bashrc", "bashrc"], ["a. ", "a"], ["CON.txt", "_CON.txt"], ["a:b?.txt", "a_b_.txt"], ["請求書.pdf", "請求書.pdf"], ["か\u3099.txt", "が.txt"],
  ];
  for (const [from, to] of cases) expect([from, safeName(from)]).toEqual([from, to]);
});
test("long names keep their extension and never split a character", () => {
  const s = safeName(`${"📦".repeat(100)}.tar.gz`);
  expect(s.endsWith(".gz")).toBe(true);
  expect(new TextEncoder().encode(s).length).toBeLessThanOrEqual(200);
  expect(s).not.toContain("\ufffd");
});
test("repeated names are numbered", () => {
  expect(safeNames(["a.txt", "A.txt", "x/a.txt", "a (2).txt", "b", "b"])).toEqual(["a.txt", "A (2).txt", "a (3).txt", "a (2) (2).txt", "b", "b (2)"]);
  expect(safeNames(["a.txt"], ["A.TXT"])).toEqual(["a (2).txt"]);
  // macOS may list a name with its accents as separate characters.
  expect(safeNames(["データ.txt"], ["データ.txt".normalize("NFD")])).toEqual(["データ (2).txt"]);
});
