import type { IdempotencyStore } from "../idempotency.js";
/** The one call we need. Works with `pg` Pool/Client and anything shaped like them. */
export interface PgLike {
    query(text: string, params?: unknown[]): Promise<{
        rowCount?: number | null;
    }>;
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
export declare class PostgresIdempotencyStore implements IdempotencyStore {
    private readonly db;
    private readonly table;
    private readonly ttl;
    private readonly lease;
    constructor(db: PgLike, opts?: PostgresStoreOptions);
    init(): Promise<void>;
    claim(key: string): Promise<boolean>;
    complete(key: string): Promise<void>;
    release(key: string): Promise<void>;
    /** Delete rows past their expiry. Run occasionally (e.g. daily). Returns how many were removed. */
    purgeExpired(): Promise<number>;
}
