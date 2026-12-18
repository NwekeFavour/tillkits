/**
 * Plug in Redis/Postgres here (see RedisIdempotencyStore, PostgresIdempotencyStore).
 *
 * `claim` must be atomic: true only for the first caller. Persistent stores should treat a claim as a
 * short LEASE that `complete` turns into a long-lived "done" marker. If the process crashes mid-handler,
 * the lease expires and the provider's retry can claim the event again instead of being ignored forever.
 */
export interface IdempotencyStore {
    claim(key: string): Promise<boolean>;
    release(key: string): Promise<void>;
    /** Called after the handler succeeds. Optional: the in-memory store does not need it. */
    complete?(key: string): Promise<void>;
}
export declare class MemoryIdempotencyStore implements IdempotencyStore {
    private seen;
    claim(key: string): Promise<boolean>;
    release(key: string): Promise<void>;
}
/** Shared by webhooks and reconciliation so a payment is fulfilled once however it is discovered. */
export declare const fulfilmentId: (provider: string, reference: string) => string;
/**
 * Runs `handler` at most once per event id. Providers retry webhooks, so the
 * same charge can arrive several times. If the handler throws, the claim is
 * released so the provider's retry can succeed.
 */
export declare function processOnce<E extends {
    id: string;
}>(event: E, store: IdempotencyStore, handler: (e: E) => Promise<void>): Promise<"processed" | "duplicate">;
