import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { appLogs, BASE_URL, copyData, MAIL_PORT, stopApp } from "./containers.ts";

test.describe.configure({ mode: "serial" });

const problems: string[] = [];
const traffic: Buffer[] = [];
const secrets = new Set<string>();
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** A separate person: own browser profile and own authenticator, which supports the PRF extension. */
async function person(browser: Browser, name: string): Promise<Page> {
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
  await page.exposeFunction("keepSecret", (hex: string) => secrets.add(hex));
  await page.addInitScript(() => {
    // Not there on about:blank, which is no secure context.
    if (!window.PublicKeyCredential) return;
    const own = PublicKeyCredential.prototype.getClientExtensionResults;
    PublicKeyCredential.prototype.getClientExtensionResults = function () {
      const r = own.call(this) as { prf?: { results?: { first?: ArrayBuffer } } };
      if (r.prf?.results?.first) (window as unknown as { keepSecret(s: string): void }).keepSecret([...new Uint8Array(r.prf.results.first)].map((x) => x.toString(16).padStart(2, "0")).join(""));
      return r as AuthenticationExtensionsClientOutputs;
    };
  });
  page.on("pageerror", (e) => problems.push(`${name}: ${e.message}`));
  // A refused request is part of some tests; anything else on the console is not.
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) problems.push(`${name}: ${m.text()}`); });
  context.on("request", (r) => { traffic.push(Buffer.from(`${r.url()}\n${JSON.stringify(r.headers())}\n`), r.postDataBuffer() ?? Buffer.alloc(0)); });
  context.on("response", (r) => { if (r.url().includes("/api/") && !r.url().includes("/downloads/")) r.body().then((b) => traffic.push(b), () => {}); });
  return page;
}
const button = (p: Page, name: string | RegExp) => p.getByRole("button", { name, exact: typeof name === "string" });
const keep = (url: string) => { secrets.add(Buffer.from(url.split("#")[1]!, "base64url").toString("hex")); return url; };
async function saved(p: Page, name: string): Promise<Buffer> {
  const [d] = await Promise.all([p.waitForEvent("download"), button(p, `${name} を保存`).click()]);
  expect(d.suggestedFilename()).toBe(name);
  return readFileSync((await d.path())!);
}
interface Mail { to: string[]; raw: string }
async function mailTo(address: string, count = 1): Promise<string> {
  let found: Mail[] = [];
  await expect.poll(async () => (found = ((await (await fetch(`http://127.0.0.1:${MAIL_PORT}/`)).json()) as Mail[]).filter((m) => m.to.includes(address))).length).toBeGreaterThanOrEqual(count);
  const raw = found.at(-1)!.raw;
  const [head, ...rest] = raw.split("\r\n\r\n");
  const text = rest.join("\r\n\r\n");
  if (/transfer-encoding: *base64/i.test(head!)) return Buffer.from(text, "base64").toString("utf8");
  return Buffer.from(text.replace(/=\r\n/g, "").replace(/=([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1").toString("utf8");
}
const files = [
  { name: "見積書 📦.pdf", mimeType: "application/pdf", buffer: randomBytes(9 * 1024 * 1024 + 7) },
  { name: "空.txt", mimeType: "text/plain", buffer: Buffer.alloc(0) },
];
const CHOOSE = "ファイルを選ぶ";
const LINK = /^受け取り用のリンク/;
/** What a button would put into the sender's own mail. The tests never open the real services. */
const draft = async (scope: Page | Locator, service: "Gmail" | "Outlook") => new URL((await scope.getByRole("link", { name: `${service} で開く` }).getAttribute("href"))!).searchParams;

let owner: Page;
let guest: Page;

test("set up, send with a link, open in another browser, revoke", async ({ browser }) => {
  owner = await person(browser, "owner");
  await owner.goto(/http\S+\/setup#\S+/.exec(appLogs())![0]);
  await owner.getByLabel("組織の名前").fill("Acme");
  await owner.getByLabel("組織ID").fill("acme");
  await owner.getByLabel("名前", { exact: true }).fill("佐藤");
  await owner.getByLabel("メールアドレス").fill("owner@acme.example");
  await button(owner, "パスキーを作って始める").click();
  await expect(owner.getByRole("heading", { name: "ファイルを送る" })).toBeVisible();

  // One file through the picker, the other dropped on a part of the page that is no drop area.
  await owner.getByLabel(CHOOSE).setInputFiles(files[0]!);
  await owner.getByRole("banner").evaluate((el, name) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([], name, { type: "text/plain" }));
    for (const type of ["dragenter", "dragover", "drop"]) el.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
  }, files[1]!.name);
  await expect(owner.getByRole("list", { name: "選んだファイル" }).getByRole("listitem")).toHaveCount(2);
  await owner.getByText("そのほかの設定").click();
  await owner.getByLabel("メッセージ（任意）").fill("ご確認ください");
  await owner.getByLabel("合言葉でも守る").check();
  await owner.getByLabel("合言葉", { exact: true }).fill("ひみつの合言葉");
  await button(owner, "暗号化して送る").click();
  const url = keep(await owner.getByLabel(LINK).inputValue());
  const mail = await draft(owner, "Gmail");
  expect(mail.get("to")).toBeNull();
  expect(mail.get("body")).toContain(`\n${url}\n`);
  expect(mail.get("body")).toContain("合言葉は別の方法で");
  expect(mail.get("body")).not.toContain("ひみつの合言葉");

  guest = await person(browser, "guest");
  await guest.goto(url);
  await expect(guest.getByText("佐藤 さん（Acme）")).toBeVisible();
  await guest.getByLabel("合言葉").fill("ちがう");
  await button(guest, "開く").click();
  await expect(guest.getByRole("alert").filter({ hasText: "合言葉" })).toBeVisible();
  await guest.getByLabel("合言葉").fill("ひみつの合言葉");
  await button(guest, "開く").click();
  await expect(guest.getByText("ご確認ください")).toBeVisible();
  for (const f of files) expect(sha(await saved(guest, f.name))).toBe(sha(f.buffer));

  await owner.getByRole("link", { name: "送ったものの詳細" }).click();
  await button(owner, "ファイル名とリンクを表示").click();
  await expect(owner.getByText("見積書 📦.pdf")).toBeVisible();
  expect(await owner.getByLabel(LINK).inputValue()).toBe(url);
  await button(owner, "すべて取り消す").click();
  await owner.getByRole("dialog").getByRole("button", { name: "すべて取り消す" }).click();
  await expect(owner.getByRole("heading", { name: "送ったもの" })).toBeVisible();
  await button(guest, `${files[1]!.name} を保存`).click();
  await expect(guest.getByRole("alert").filter({ hasText: /./ }).first()).toBeVisible();
  await guest.reload();
  await expect(guest.getByText("送った人が取り消しました。")).toBeVisible();
  await guest.goto(`${BASE_URL}/l/AAAAAAAAAAAAAAAAAAAAAA#cut`);
  await expect(guest.getByText("リンクが途中で切れています", { exact: false })).toBeVisible();
});

test("turn on mail, deliver to a person, then again with the passkey alone", async () => {
  await owner.getByRole("link", { name: "サーバー運営" }).click();
  await owner.getByLabel("中継サーバー（SMTP）").fill("mail.test");
  await owner.getByLabel("ポート").selectOption("465");
  await owner.getByLabel("ユーザー名").fill("u");
  await owner.getByLabel("パスワード").fill("relay-password-in-test");
  await owner.getByLabel("送信元のドメイン").fill("send.acme.example");
  await owner.locator("form", { has: owner.getByLabel("ポート") }).getByRole("button", { name: "設定を保存" }).click();
  await button(owner, "自分にテストを送る").click();
  await expect(owner.getByText("送りました。届いたメールの番号")).toBeVisible();
  await owner.getByLabel("テストの番号").fill(/\d{6}/.exec(await mailTo("owner@acme.example"))![0]);
  await owner.getByLabel("中継サーバーに、送り先の").check();
  await button(owner, "送信を始める").click();
  await expect(owner.getByText("送信中です。")).toBeVisible();

  const deliver = async (file: { name: string; mimeType: string; buffer: Buffer }) => {
    await owner.getByRole("link", { name: "送る", exact: true }).click();
    await owner.getByLabel(CHOOSE).setInputFiles([file]);
    await owner.getByLabel("相手を指定して届ける").check();
    await owner.getByLabel("相手のメールアドレス").fill("tanaka@guest.example");
    await button(owner, "暗号化して送る").click();
  };
  await deliver(files[0]!);
  const url = keep(await owner.getByLabel("tanaka@guest.example に送るリンク").inputValue());

  // The link is not sent yet; the list says so until the sender opens a mail with it, and then until the recipient registers.
  await owner.getByRole("link", { name: "送ったもの", exact: true }).click();
  await owner.getByRole("link", { name: "リンク未送信 1人" }).click();
  await expect(owner.getByText("リンク未送信")).toBeVisible();
  await button(owner, "ファイル名とリンクを表示").click();
  const gmail = owner.getByRole("link", { name: "Gmail で開く" });
  for (const service of ["Gmail", "Outlook"] as const) expect((await draft(owner, service)).get("body")).toContain(`\n${url}\n`);
  // Only the click counts here; the test must not reach the real service.
  await gmail.evaluate((a) => a.addEventListener("click", (e) => e.preventDefault()));
  await gmail.click();
  await expect(owner.getByText("リンク未送信")).toBeHidden();
  await owner.getByRole("link", { name: "送ったもの", exact: true }).click();
  await expect(owner.getByText("登録待ち 1人")).toBeVisible();
  await guest.goto(url);
  await button(guest, "確認コードをメールで受け取る").click();
  await guest.getByLabel("確認コード（6桁）").fill(/\d{6}/.exec(await mailTo("tanaka@guest.example"))![0]);
  await button(guest, "パスキーを作って開く").click();
  expect(sha(await saved(guest, files[0]!.name))).toBe(sha(files[0]!.buffer));

  await owner.reload();
  await expect(owner.getByRole("heading", { name: "送ったもの" })).toBeVisible();
  await expect(owner.getByRole("table")).toBeVisible();
  await expect(owner.getByText("登録待ち")).toBeHidden();

  // The first link keeps working, now with the passkey.
  await guest.goto("about:blank");
  await guest.goto(url);
  await button(guest, "パスキーで開く").click();
  await expect(guest.getByText(files[0]!.name)).toBeVisible();

  const second = { name: "二通目.txt", mimeType: "text/plain", buffer: Buffer.from("second") };
  await owner.reload();
  await deliver(second);
  await expect(owner.getByText("1人にお知らせのメールを送りました。")).toBeVisible();
  const notice = /http\S+\/r\/\S+/.exec(await mailTo("tanaka@guest.example", 2))![0];
  expect(notice).not.toContain("#");
  // The sender can also tell them from their own mail, here and later; that link carries no key either.
  const own = owner.getByRole("group").filter({ hasText: "自分のメールでも知らせる" });
  for (const place of ["sent", "details"]) {
    if (place === "details") await owner.getByRole("link", { name: "送ったものの詳細" }).click();
    await expect(owner.getByRole("link", { name: "Gmail で開く" })).toBeHidden();
    await owner.getByText("自分のメールでも知らせる").click();
    const again = await draft(own, "Outlook");
    expect(again.get("to")).toBe("tanaka@guest.example");
    expect(again.get("body")).toContain(`\n${notice}\n`);
    expect(again.get("body")).not.toContain("#");
  }
  await guest.goto(notice);
  await button(guest, "パスキーで開く").click();
  expect((await saved(guest, second.name)).toString()).toBe("second");
});

test("an audit key is shown to senders and receivers, and opens later deliveries", async () => {
  await owner.getByRole("link", { name: "監査" }).click();
  await button(owner, "自分の監査鍵を作る").click();
  await owner.getByRole("dialog").getByRole("button", { name: "自分の監査鍵を作る" }).click();
  const number = await owner.locator("code").first().innerText();
  await owner.getByRole("link", { name: "送る", exact: true }).click();
  await owner.getByLabel(CHOOSE).setInputFiles([files[1]!]);
  await button(owner, "暗号化して送る").click();
  await expect(owner.getByRole("dialog")).toContainText(number);
  await button(owner, "確かめたので送る").click();
  await guest.goto(keep(await owner.getByLabel(LINK).inputValue()));
  await expect(guest.getByText("監査の担当者も、このファイルを開けます")).toBeVisible();
  await owner.getByRole("link", { name: "監査" }).click();
  await button(owner, "監査で開く").first().click();
  await expect(owner.getByText("空.txt")).toBeVisible();
});

test("a file that looks dangerous is saved only after asking, and the server cannot tell which one it was", async () => {
  // Harmless text: only the names are suspicious.
  const odd = ["請求書.pdf.exe", "手順.js", "メモ.txt"].map((name) => ({ name, mimeType: "text/plain", buffer: Buffer.from(`echo ${name}`) }));
  await owner.getByRole("link", { name: "送る", exact: true }).click();
  await owner.getByLabel(CHOOSE).setInputFiles(odd);
  await button(owner, "暗号化して送る").click();
  await guest.goto(keep(await owner.getByLabel(LINK).inputValue()));
  await button(guest, "開く").click();

  const downloads: string[] = [];
  const models: string[] = [];
  guest.on("download", (d) => downloads.push(d.suggestedFilename()));
  guest.on("request", (r) => { if (r.url().includes("/scanner-model-")) models.push(r.url()); });
  const row = (name: string) => guest.getByRole("listitem").filter({ has: button(guest, new RegExp(`^${name} を保存$`)) });
  expect((await saved(guest, odd[2]!.name)).equals(odd[2]!.buffer)).toBe(true);
  await expect(row(odd[2]!.name).getByRole("status")).toContainText("中身が安全かどうかは分かりません");
  expect(models).toHaveLength(1);

  await button(guest, "すべて保存").click();
  await expect(row(odd[0]!.name).getByRole("alert")).toContainText("まだ保存していません");
  await expect(row(odd[1]!.name).getByRole("status")).toContainText("スクリプト");
  await expect.poll(() => downloads).toEqual([odd[2]!.name, odd[1]!.name, odd[2]!.name]);
  expect(models).toHaveLength(4);

  const [d] = await Promise.all([guest.waitForEvent("download"), button(guest, `それでも ${odd[0]!.name} を保存する`).click()]);
  expect(readFileSync((await d.path())!).equals(odd[0]!.buffer)).toBe(true);
  await expect(row(odd[0]!.name).getByRole("alert")).toContainText("開かないでください");
  await expect(guest.getByText("まだ保存していません")).toBeHidden();
});

test("signing out and in again, in both languages, on a small screen", async () => {
  await button(owner, "ログアウト").click();
  await button(owner, "English").click();
  await owner.setViewportSize({ width: 360, height: 740 });
  await button(owner, "Sign in with a passkey").click();
  await expect(owner.getByRole("heading", { name: "Send files" })).toBeVisible();
  for (const [link, title] of [["Sent", "Sent"], ["Members", "Members"], ["Audit", "Audit"], ["Mail", "Mail"], ["Single sign-on", "Single sign-on"], ["API tokens", "API tokens"], ["Server", "Server"], ["Send", "Send files"]] as const) {
    await owner.getByRole("navigation").getByRole("link", { name: link, exact: true }).click();
    await expect(owner.getByRole("heading", { level: 1, name: title })).toBeVisible();
    expect(await owner.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${title} fits`).toBeLessThanOrEqual(0);
  }
});

test("nothing secret left the browsers, and the server stops cleanly", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fumibako-e2e-data-"));
  try {
    const logs = appLogs();
    expect(stopApp()).toBe("0");
    copyData(dir);
    const stored = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => readFileSync(join(e.parentPath, e.name)));
    const mails = Buffer.from(await (await fetch(`http://127.0.0.1:${MAIL_PORT}/`)).text());
    const all = Buffer.concat([...traffic, ...stored, mails, Buffer.from(logs)]);
    expect(stored.length).toBeGreaterThan(2);
    expect(secrets.size).toBeGreaterThanOrEqual(5);
    for (const hex of secrets) {
      const raw = Buffer.from(hex, "hex");
      for (const form of [raw, hex, raw.toString("base64").replace(/=+$/, ""), raw.toString("base64url")]) expect(all.includes(form)).toBe(false);
    }
    for (const word of ["ひみつの合言葉", "見積書", "ご確認ください"]) expect([word, all.includes(word)]).toEqual([word, false]);
    expect(Buffer.concat(stored).includes("relay-password-in-test")).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  expect(problems).toEqual([]);
});
