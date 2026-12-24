import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import initial from "./migrations/001_initial.sql" with { type: "text" };

/** In order. Embedded as text, so the compiled executable needs no files beside it. */
const MIGRATIONS: ReadonlyArray<{ version: string; sql: string }> = [{ version: "001_initial", sql: initial as unknown as string }];

export function openDatabase(path: string): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new Database(path, { strict: true, create: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA foreign_keys = ON");
  db.run("PRAGMA synchronous = FULL");
  db.run("PRAGMA busy_timeout = 5000");
  db.run("CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)");
  const applied = new Set((db.query("SELECT version FROM schema_migrations").all() as { version: string }[]).map((r) => r.version));
  const known = new Set(MIGRATIONS.map((m) => m.version));
  for (const v of applied) if (!known.has(v)) throw new Error(`The database was written by a newer version (${v})`);
  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    db.transaction(() => {
      db.run(m.sql);
      db.query("INSERT INTO schema_migrations VALUES ($version, $at)").run({ version: m.version, at: Date.now() });
    })();
  }
  return db;
}
