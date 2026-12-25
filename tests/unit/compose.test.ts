import { expect, test } from "bun:test";
import { composeUrls } from "../../web/src/lib/compose.ts";
import { waitingFor } from "../../web/src/lib/handed.ts";

test("every way to write the mail keeps the address, the line breaks and the link's key", () => {
  const link = "https://files.example/e/abc#k-_9";
  const body = `ファイル & 100%\n\n${link}\n\nA + B`;
  const u = composeUrls("a+b@example.net", "件名 & more", body);
  const gmail = new URL(u.gmail);
  expect(gmail.origin + gmail.pathname).toBe("https://mail.google.com/mail/");
  expect([gmail.searchParams.get("view"), gmail.searchParams.get("to"), gmail.searchParams.get("su"), gmail.searchParams.get("body")]).toEqual(["cm", "a+b@example.net", "件名 & more", body]);
  const outlook = new URL(u.outlook);
  expect(outlook.origin + outlook.pathname).toBe("https://outlook.office.com/mail/deeplink/compose");
  expect([outlook.searchParams.get("to"), outlook.searchParams.get("subject"), outlook.searchParams.get("body")]).toEqual(["a+b@example.net", "件名 & more", body]);
  const app = new URL(u.app);
  expect([app.protocol, decodeURIComponent(app.pathname), app.searchParams.get("body")]).toEqual(["mailto:", "a+b@example.net", body]);
  // Mail services show a "+" in place of a space, and an unescaped "#" would cut off the key.
  for (const url of Object.values(u)) expect(url).not.toMatch(/[+#]/);
});

test("without an address the mail opens with nobody in it", () => {
  const u = composeUrls("", "s", "b");
  expect(u.app).toBe("mailto:?subject=s&body=b");
  for (const url of [u.gmail, u.outlook]) expect([...new URL(url).searchParams.keys()]).not.toContain("to");
});

test("a first-time link counts as unsent until this browser has handed it over", () => {
  const row = { state: "ready", mine: 1, waiting: "g1\ng2\ng3" };
  expect(waitingFor(row, new Set())).toEqual({ unsent: 3, waiting: 0 });
  expect(waitingFor(row, new Set(["g2", "other"]))).toEqual({ unsent: 2, waiting: 1 });
  // Whether a colleague has sent a link is not known here.
  expect(waitingFor({ ...row, mine: 0 }, new Set())).toEqual({ unsent: 0, waiting: 3 });
  expect(waitingFor({ ...row, state: "expired" }, new Set())).toEqual({ unsent: 0, waiting: 0 });
  expect(waitingFor({ ...row, waiting: null }, new Set())).toEqual({ unsent: 0, waiting: 0 });
});
