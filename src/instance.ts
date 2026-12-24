import { join } from "node:path";
import { createApp } from "./api/app.ts";
import { DiskBlobStore } from "./blobs/disk.ts";
import { S3BlobStore } from "./blobs/s3.ts";
import type { Config } from "./config.ts";
import { openDatabase } from "./db/database.ts";
import { newToken } from "./ids.ts";
import { Mailer } from "./mail/mailer.ts";
import { smtpTransport } from "./mail/transport.ts";
import { systemLookup } from "./net/public-address.ts";
import { sweep } from "./packages/expiry.ts";
import { anyTenant } from "./tenants/store.ts";

const SWEEP_INTERVAL = 10 * 60_000;
export const wait = (ms: number) => new Promise<void>((ok) => { setTimeout(ok, ms).unref(); });

/** Everything but the network listener. */
export function createInstance(config: Config) {
  const db = openDatabase(join(config.dataDir, "db", "fumibako.sqlite"));
  const blobs = config.blob.kind === "s3" ? new S3BlobStore(config.blob) : new DiskBlobStore(join(config.dataDir, "blobs"));
  const setupToken = anyTenant(db) ? null : newToken();
  const mailer = new Mailer(db, config, smtpTransport, systemLookup, Date.now);
  const app = createApp({ db, config, blobs, mailer, lookup: systemLookup, oidcFetch: (u, i) => fetch(u, i), now: Date.now, setupToken });
  let sweeping: Promise<unknown> = Promise.resolve();
  const runSweep = () => {
    sweeping = sweep(db, blobs, Date.now()).catch((e: Error) => console.error("Cleanup failed:", e.name));
  };
  runSweep();
  const timer = setInterval(runSweep, SWEEP_INTERVAL);
  return {
    /** `peerIp` is the address of the connection; behind TRUSTED_PROXIES the client's address comes from X-Forwarded-For. */
    fetch: (req: Request, peerIp: string): Response | Promise<Response> => app.fetch(req, { peerIp }),
    /** While no organization exists: the link that creates the first one. */
    setupUrl: setupToken && `${config.origin}/setup#${setupToken}`,
    async close(): Promise<void> {
      clearInterval(timer);
      await sweeping;
      await Promise.race([mailer.settled(), wait(1000)]);
      db.close();
    },
  };
}
export type Instance = ReturnType<typeof createInstance>;

/** Lets running transfers finish, but not for longer than a container runtime waits before killing. */
export const DRAIN_TIMEOUT = 8_000;
export function announce(config: Config, i: Instance, port: number): void {
  console.log(`Fumibako is listening on port ${port} for ${config.origin}`);
  if (i.setupUrl) console.log(`Set up the first organization: ${i.setupUrl}`);
}
export function stopOnSignal(stop: () => Promise<void>): void {
  let stopping = false;
  const run = () => {
    if (stopping) return;
    stopping = true;
    void stop().then(() => process.exit(0));
  };
  process.on("SIGTERM", run);
  process.on("SIGINT", run);
}
