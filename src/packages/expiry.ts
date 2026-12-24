import type { Database } from "bun:sqlite";
import type { BlobStore } from "../blobs/store.ts";
import { DAY } from "../limits.ts";
import { blobPrefix } from "./store.ts";

const EVENT_RETENTION = 365 * DAY;

/** Runs over all organizations. Safe to repeat: storage is deleted first and marked afterwards. */
export async function sweep(db: Database, blobs: BlobStore, now: number): Promise<number> {
  db.query("UPDATE packages SET state = 'expired' WHERE (state = 'ready' AND expires_at <= $now) OR (state = 'uploading' AND created_at <= $stale)").run({ now, stale: now - DAY });
  db.query("DELETE FROM tickets WHERE expires_at <= $now").run({ now });
  db.query("DELETE FROM events WHERE at <= $old").run({ old: now - EVENT_RETENTION });
  const gone = db.query("SELECT id, tenant_id FROM packages WHERE state IN ('expired', 'revoked') AND blobs_deleted_at IS NULL").all() as { id: string; tenant_id: string }[];
  let done = 0;
  for (const p of gone) {
    try {
      await blobs.deletePrefix(blobPrefix(p.tenant_id, p.id));
    } catch (e) {
      console.error("Could not delete expired data; it will be retried:", (e as Error).name);
      continue;
    }
    db.transaction(() => {
      db.query("UPDATE packages SET blobs_deleted_at = $now, manifest = NULL WHERE id = $id").run({ now, id: p.id });
      db.query("DELETE FROM package_parts WHERE package_id = $id").run({ id: p.id });
      // sender_wrapped of a finished enrollment stays: the sender checks the recipient's key with it later.
      db.query("UPDATE grants SET wrapped = NULL, auth_hash = NULL, sender_wrapped = CASE WHEN enrollment_tag IS NULL THEN NULL ELSE sender_wrapped END WHERE package_id = $id").run({ id: p.id });
    })();
    done++;
  }
  return done;
}
