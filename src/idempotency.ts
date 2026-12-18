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

export class MemoryIdempotencyStore implements IdempotencyStore {
  private seen = new Set<string>();
  async claim(key: string) {
    if (this.seen.has(key)) return false;
    this.seen.add(key);
    return true;
  }
  async release(key: string) {
    this.seen.delete(key);
  }
}

/** Shared by webhooks and reconciliation so a payment is fulfilled once however it is discovered. */
export const fulfilmentId = (provider: string, reference: string) => `fulfil:${provider}:${reference}`;

/**
 * Runs `handler` at most once per event id. Providers retry webhooks, so the
 * same charge can arrive several times. If the handler throws, the claim is
 * released so the provider's retry can succeed.
 */
export async function processOnce<E extends { id: string }>(
  event: E,
  store: IdempotencyStore,
  handler: (e: E) => Promise<void>,
): Promise<"processed" | "duplicate"> {
  if (!(await store.claim(event.id))) return "duplicate";
  try {
    await handler(event);
  } catch (err) {
    await store.release(event.id);
    throw err;
  }
  try {
    await store.complete?.(event.id);
  } catch {
    /* best effort: the lease still expires on its own, and the work is done */
  }
  return "processed";
}
