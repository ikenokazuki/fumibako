import { join } from "node:path";
import { runAdmin } from "./admin.ts";
import { loadConfig } from "./config.ts";
import { openDatabase } from "./db/database.ts";
import { startServer } from "./server.ts";

const args = process.argv.slice(2);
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

const server = startServer(process.env);
let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  void server.stop().then(() => process.exit(0));
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
