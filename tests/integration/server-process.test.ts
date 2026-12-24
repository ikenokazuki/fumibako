import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("the server starts, prints the setup link, and ends cleanly on SIGTERM", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fumibako-proc-"));
  try {
    writeFileSync(join(dir, "key"), new Uint8Array(32).fill(1));
    const p = Bun.spawn([process.execPath, "run", join(import.meta.dir, "../../src/main.ts")], {
      env: { ...process.env, ORIGIN: "http://localhost:3999", HOST: "127.0.0.1", PORT: "0", DATA_DIR: dir, MASTER_KEY_FILE: join(dir, "key") }, stdout: "pipe", stderr: "pipe",
    });
    let out = "";
    for await (const chunk of p.stdout) {
      out += new TextDecoder().decode(chunk);
      if (out.includes("/setup#")) break;
    }
    const port = /port (\d+)/.exec(out)![1];
    expect((await fetch(`http://127.0.0.1:${port}/api/health`)).status).toBe(200);
    p.kill("SIGTERM");
    expect(await p.exited).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
