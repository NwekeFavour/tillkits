import type { IdempotencyStore } from "../idempotency.js";

/** The one call we need. Works with `pg` Pool/Client and anything shaped like them. */
export interface PgLike {
  query(text: string, params?: unknown[]): Promise<{ rowCount?: number | null }>;
}

export interface PostgresStoreOptions {
  table?: string;
  /** How long a finished event is remembered. Default 7 days. */
  ttlSeconds?: number;
  /** How long a claim holds before another delivery may take over after a crash. Default 300 seconds. */
  leaseSeconds?: number;
}

/**
 * Atomic claim with INSERT ... ON CONFLICT. A row whose `expires_at` has passed (a crashed lease, or a
 * finished event past its retention) can be claimed again. Call `init()` once at startup to create the table.
 */
export class PostgresIdempotencyStore implements IdempotencyStore {
  private readonly table: string;
  private readonly ttl: number;
  private readonly lease: number;

  constructor(private readonly db: PgLike, opts: PostgresStoreOptions = {}) {
    const table = opts.table ?? "tillkit_idempotency";
    if (!/^[a-z_][a-z0-9_]*$/i.test(table)) throw new Error(`Invalid table name "${table}"`);
    this.table = table;
    this.ttl = opts.ttlSeconds ?? 7 * 24 * 3600;
    this.lease = opts.leaseSeconds ?? 300;
  }

  async init(): Promise<void> {
    await this.db.query(
      `CREATE TABLE IF NOT EXISTS ${this.table} (
         key text PRIMARY KEY,
         status text NOT NULL,
         expires_at timestamptz NOT NULL,
         created_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    await this.db.query(`CREATE INDEX IF NOT EXISTS ${this.table}_expires_idx ON ${this.table} (expires_at)`);
  }

  async claim(key: string): Promise<boolean> {
    const r = await this.db.query(
      `INSERT INTO ${this.table} (key, status, expires_at)
       VALUES ($1, 'processing', now() + make_interval(secs => $2))
       ON CONFLICT (key) DO UPDATE
         SET status = 'processing', expires_at = EXCLUDED.expires_at
         WHERE ${this.table}.expires_at < now()`,
      [key, this.lease],
    );
    return r.rowCount === 1;
  }

  async complete(key: string): Promise<void> {
    await this.db.query(
      `UPDATE ${this.table} SET status = 'done', expires_at = now() + make_interval(secs => $2) WHERE key = $1`,
      [key, this.ttl],
    );
  }

  async release(key: string): Promise<void> {
    await this.db.query(`DELETE FROM ${this.table} WHERE key = $1`, [key]);
  }

  /** Delete rows past their expiry. Run occasionally (e.g. daily). Returns how many were removed. */
  async purgeExpired(): Promise<number> {
    const r = await this.db.query(`DELETE FROM ${this.table} WHERE expires_at < now()`);
    return r.rowCount ?? 0;
  }
}
