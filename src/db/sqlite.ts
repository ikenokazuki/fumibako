// SQLite as it comes with Bun and with Node.js 22+, so that one program runs on both.
import { DatabaseSync, type StatementSync } from "node:sqlite";

export type SqlValue = string | number | null | Uint8Array;
export type Params = Record<string, SqlValue>;

class Statement {
  private readonly names: string[];
  constructor(private readonly raw: StatementSync, sql: string) {
    this.names = [...new Set([...sql.matchAll(/\$(\w+)/g)].map((m) => m[1]!))];
  }
  /** SQLite would silently take a forgotten value for NULL. Values that a statement does not use are left out. */
  private bind(p?: Params): Params {
    return Object.fromEntries(this.names.map((n) => {
      const v = p?.[n];
      if (v === undefined) throw new Error(`Missing value for $${n}`);
      return [n, v];
    }));
  }
  get(p?: Params): unknown {
    return this.raw.get(this.bind(p)) ?? null;
  }
  all(p?: Params): unknown[] {
    return this.raw.all(this.bind(p));
  }
  run(p?: Params): number {
    return Number(this.raw.run(this.bind(p)).changes);
  }
}

export class Database {
  private readonly raw: DatabaseSync;
  private readonly statements = new Map<string, Statement>();
  constructor(path: string) {
    this.raw = new DatabaseSync(path);
  }
  /** Statements are kept: the program has a fixed set of them. */
  query(sql: string): Statement {
    let s = this.statements.get(sql);
    if (!s) this.statements.set(sql, (s = new Statement(this.raw.prepare(sql), sql)));
    return s;
  }
  exec(sql: string): void {
    this.raw.exec(sql);
  }
  /** IMMEDIATE: limits are read and then written, so two processes must not interleave. An inner call joins the outer transaction. */
  transaction<T>(fn: () => T): T {
    if (this.raw.isTransaction) return fn();
    this.raw.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.raw.exec("COMMIT");
      return result;
    } catch (e) {
      if (this.raw.isTransaction) this.raw.exec("ROLLBACK");
      throw e;
    }
  }
  close(): void {
    this.statements.clear();
    this.raw.close();
  }
}
