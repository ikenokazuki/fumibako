// A mail relay for the tests: TLS on port 465, any login, and an HTTP list of what it received. Runs in its own container.
import { readFileSync } from "node:fs";
import { createServer } from "node:tls";

const messages: { to: string[]; raw: string }[] = [];
createServer({ key: readFileSync("/tls/key.pem"), cert: readFileSync("/tls/cert.pem") }, (s) => {
  let buffer = "";
  let to: string[] = [];
  let data = false;
  let auth = false;
  const say = (x: string) => s.write(`${x}\r\n`);
  say("220 mail.test ESMTP");
  s.on("error", () => {});
  s.on("data", (chunk) => {
    buffer += chunk.toString("latin1");
    for (;;) {
      const end = buffer.indexOf(data ? "\r\n.\r\n" : "\r\n");
      if (end < 0) return;
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + (data ? 5 : 2));
      if (data) {
        messages.push({ to, raw: `${line}\r\n`.replace(/^\.\./gm, ".") });
        [data, to] = [false, []];
        say("250 queued");
      } else if (auth) {
        auth = false;
        say("235 ok");
      } else if (/^EHLO/i.test(line)) say("250-mail.test\r\n250-AUTH PLAIN\r\n250 8BITMIME");
      else if (/^AUTH PLAIN$/i.test(line)) { auth = true; say("334 "); }
      else if (/^AUTH/i.test(line)) say("235 ok");
      else if (/^RCPT TO:<([^>]+)>/i.test(line)) { to.push(/<([^>]+)>/.exec(line)![1]!); say("250 ok"); }
      else if (/^DATA/i.test(line)) { data = true; say("354 go"); }
      else if (/^QUIT/i.test(line)) { say("221 bye"); s.end(); }
      else say("250 ok");
    }
  });
}).listen(465);
Bun.serve({ port: 8025, hostname: "0.0.0.0", fetch: () => Response.json(messages) });
