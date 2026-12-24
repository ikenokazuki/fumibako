import type { Database, SQLQueryBindings } from "bun:sqlite";

type Params = Record<string, string | number | null | Uint8Array>;

/**
 * Database access for one organization. Every statement must use $t, which is bound here and nowhere else,
 * so a query that forgets the organization fails at once instead of reading another one's rows.
 */
export class Scope {
  constructor(public readonly db: Database, public readonly tenantId: string) {}

  private bind(sql: string, params: Params): SQLQueryBindings {
    if (!/\btenant_id\b/.test(sql) || !/\$t\b/.test(sql)) throw new Error(`Query without an organization: ${sql}`);
    if ("t" in params) throw new Error("$t is bound by Scope");
    return { ...params, t: this.tenantId } as SQLQueryBindings;
  }
  get<T>(sql: string, params: Params = {}): T | null {
    return this.db.query(sql).get(this.bind(sql, params)) as T | null;
  }
  all<T>(sql: string, params: Params = {}): T[] {
    return this.db.query(sql).all(this.bind(sql, params)) as T[];
  }
  run(sql: string, params: Params = {}): number {
    return this.db.query(sql).run(this.bind(sql, params)).changes;
  }
  /** IMMEDIATE: limits are read and then written, so two requests must not interleave. */
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn).immediate();
  }
}
