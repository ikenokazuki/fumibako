import { join } from "node:path";
import { runAdmin } from "./admin.ts";
import { loadConfig } from "./config.ts";
import { openDatabase } from "./db/database.ts";
import { stopOnSignal } from "./instance.ts";
import { startServer } from "./server.ts";

const args = process.argv.slice(2);
if (args[0] === "health") {
  // For container health checks: the image has no shell and no curl.
  const ok = await fetch(`http://127.0.0.1:${process.env["PORT"] ?? 3000}/api/health`).then((r) => r.ok, () => false);
  process.exit(ok ? 0 : 1);
}
if (args.length > 0) {
  const config = loadConfig(process.env);
  const db = openDatabase(join(config.dataDir, "db", "fumibako.sqlite"));
  try {
    console.log(runAdmin(db, config.origin, args, Date.now()));
    process.exit(0);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
}

stopOnSignal(startServer(process.env).stop);
