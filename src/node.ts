// Runs the server on Node.js 22+, and on Bun without the container image.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { serve, type HttpBindings } from "@hono/node-server";
import { runAdmin } from "./admin.ts";
import { loadConfig } from "./config.ts";
import { openDatabase } from "./db/database.ts";
import { announce, createInstance, DRAIN_TIMEOUT, stopOnSignal, wait, type Instance } from "./instance.ts";

export type Settings = Record<string, string | undefined>;

/** The variables of docs/OPERATIONS.md. Those that are missing get values that work on one's own computer. */
export function withDefaults(given: Settings, webDir: string): Settings {
  const env = { ...given };
  env["HOST"] ??= "127.0.0.1";
  env["PORT"] ??= "3000";
  env["ORIGIN"] ??= `http://localhost:${env["PORT"]}`;
  env["DATA_DIR"] ??= "fumibako-data";
  env["WEB_DIR"] ??= webDir;
  if (!env["MASTER_KEY_FILE"]) {
    const file = (env["MASTER_KEY_FILE"] = join(env["DATA_DIR"], "master-key"));
    if (!existsSync(file)) {
      mkdirSync(env["DATA_DIR"], { recursive: true, mode: 0o700 });
      writeFileSync(file, randomBytes(32), { flag: "wx", mode: 0o600 });
    }
  }
  return env;
}

export const createFumibako = (settings: Settings, webDir: string): Instance => createInstance(loadConfig(withDefaults(settings, webDir)));

export async function serveOnNode(settings: Settings, webDir: string): Promise<{ port: number; stop: () => Promise<void> }> {
  const config = loadConfig(withDefaults(settings, webDir));
  const instance = createInstance(config);
  const server = serve({ hostname: config.host, port: config.port, fetch: (req, env) => instance.fetch(req, (env as HttpBindings).incoming.socket.remoteAddress ?? "") });
  await new Promise<void>((ok, fail) => { server.once("listening", ok); server.once("error", fail); });
  const port = (server.address() as { port: number }).port;
  announce(config, instance, port);
  const stop = async () => {
    const closed = new Promise<void>((ok) => { server.close(() => ok()); });
    if ("closeIdleConnections" in server) server.closeIdleConnections();
    await Promise.race([closed, wait(DRAIN_TIMEOUT)]);
    if ("closeAllConnections" in server) server.closeAllConnections();
    await instance.close();
  };
  stopOnSignal(stop);
  return { port, stop };
}

export function admin(settings: Settings, webDir: string, args: string[]): string {
  const config = loadConfig(withDefaults(settings, webDir));
  const db = openDatabase(join(config.dataDir, "db", "fumibako.sqlite"));
  try {
    return runAdmin(db, config.origin, args, Date.now());
  } finally {
    db.close();
  }
}
