// Plain text, Japanese then English. Never a file name, a message, a key, or a link that carries one.
import { cleanName } from "./transport.ts";

export interface MailData {
  code: { orgName: string; senderName: string; code: string };
  delivered: { orgName: string; senderName: string; url: string; expiresAt: number };
  received: { target: string; at: number; url: string };
  test: { code: string };
  report: { orgName: string; reason: string; url: string };
}
export type MailKind = keyof MailData;

const when = (ms: number) => ({
  ja: new Intl.DateTimeFormat("ja-JP", { dateStyle: "long", timeStyle: "short", timeZone: "Asia/Tokyo" }).format(ms) + "（日本時間）",
  en: new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC",
});

export function renderMail<K extends MailKind>(kind: K, data: MailData[K]): { subject: string; text: string } {
  const write = (subject: string, ja: string, en: string) => ({ subject, text: `${ja}\n\n----\n\n${en}\n` });
  switch (kind) {
    case "code": {
      const d = data as MailData["code"];
      const from = `${cleanName(d.senderName)}（${cleanName(d.orgName)}）`;
      return write("確認コード / Your confirmation code",
        `確認コード: ${d.code}\n\n${from}から届いたファイルを受け取る画面に入力してください。\nコードは 10 分間だけ使えます。心当たりがなければ、このメールは無視してください。`,
        `Confirmation code: ${d.code}\n\nEnter it on the page for the files sent by ${cleanName(d.senderName)} (${cleanName(d.orgName)}).\nThe code works for 10 minutes. If you did not ask for it, ignore this message.`);
    }
    case "delivered": {
      const d = data as MailData["delivered"];
      const t = when(d.expiresAt);
      return write(`${cleanName(d.senderName)} さんからファイルが届きました / Files from ${cleanName(d.senderName)}`,
        `${cleanName(d.senderName)} さん（${cleanName(d.orgName)}）からファイルが届きました。\n次のページを開き、パスキーで受け取ってください。パスワードは要りません。\n\n${d.url}\n\n期限: ${t.ja}`,
        `${cleanName(d.senderName)} (${cleanName(d.orgName)}) sent you files.\nOpen the page above and use your passkey. There is no password.\n\nAvailable until: ${t.en}`);
    }
    case "received": {
      const d = data as MailData["received"];
      const t = when(d.at);
      return write("ファイルが開かれました / Your files were opened",
        `送ったファイルが開かれました。\n\n相手: ${cleanName(d.target.replace("@", " at "))}\n時刻: ${t.ja}\n詳細: ${d.url}`,
        `Your files were opened.\n\nBy: ${cleanName(d.target.replace("@", " at "))}\nAt: ${t.en}`);
    }
    case "test": {
      const d = data as MailData["test"];
      return write("メール送信のテスト / Mail test", `確認番号: ${d.code}\n\n管理画面に入力すると、メールの送信を有効にできます。`, `Test number: ${d.code}\n\nEnter it in the settings to turn on mail.`);
    }
    default: {
      const d = data as MailData["report"];
      return write("通報が届きました / Abuse report", `組織: ${cleanName(d.orgName)}\n理由: ${d.reason}\n\n${d.url}`, `Organization: ${cleanName(d.orgName)}\nReason: ${d.reason}`);
    }
  }
}
