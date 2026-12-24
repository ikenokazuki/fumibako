import { join } from "node:path";
import { createApp } from "./api/app.ts";
import type { Deps } from "./api/context.ts";
import { DiskBlobStore } from "./blobs/disk.ts";
import { S3BlobStore } from "./blobs/s3.ts";
import type { BlobStore } from "./blobs/store.ts";
import { loadConfig, type Config } from "./config.ts";
import { openDatabase } from "./db/database.ts";
import { newToken } from "./ids.ts";
import { PART_SIZE } from "./limits.ts";
import { Mailer } from "./mail/mailer.ts";
import { smtpTransport } from "./mail/transport.ts";
import { systemLookup } from "./net/public-address.ts";
import { sweep } from "./packages/expiry.ts";
import { anyTenant } from "./tenants/store.ts";

const SWEEP_INTERVAL = 10 * 60_000;
const DRAIN_TIMEOUT = 8_000;

function blobStore(config: Config): BlobStore {
  return config.blob.kind === "s3" ? new S3BlobStore(config.blob) : new DiskBlobStore(join(config.dataDir, "blobs"));
}

export function startServer(env: Record<string, string | undefined>): { url: string; stop: () => Promise<void> } {
  const config = loadConfig(env);
  const db = openDatabase(join(config.dataDir, "db", "fumibako.sqlite"));
  const blobs = blobStore(config);
  const setupToken = anyTenant(db) ? null : newToken();
  const mailer = new Mailer(db, config, smtpTransport, systemLookup, Date.now);
  const deps: Deps = { db, config, blobs, mailer, lookup: systemLookup, oidcFetch: (u, i) => fetch(u, i), now: Date.now, setupToken };
  const app = createApp(deps);
  const server = Bun.serve({
    hostname: config.host,
    port: config.port,
    maxRequestBodySize: PART_SIZE + 1024,
    idleTimeout: 120,
    fetch: (req, srv) => app.fetch(req, { peerIp: srv.requestIP(req)?.address ?? "" }),
  });
  let sweeping: Promise<unknown> = Promise.resolve();
  const runSweep = () => {
    sweeping = sweep(db, blobs, Date.now()).catch((e: Error) => console.error("Cleanup failed:", e.name));
  };
  runSweep();
  const timer = setInterval(runSweep, SWEEP_INTERVAL);
  console.log(`Fumibako is listening on port ${server.port} for ${config.origin}`);
  if (setupToken) console.log(`Set up the first organization: ${config.origin}/setup#${setupToken}`);
  return {
    url: `http://127.0.0.1:${server.port}`,
    async stop() {
      clearInterval(timer);
      // Lets running transfers finish, but not for longer than a container runtime waits before killing.
      await Promise.race([server.stop(), Bun.sleep(DRAIN_TIMEOUT)]);
      await server.stop(true);
      await sweeping;
      await Promise.race([mailer.settled(), Bun.sleep(1000)]);
      db.close();
    },
  };
}
