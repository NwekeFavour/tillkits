export class MemoryIdempotencyStore {
    seen = new Set();
    async claim(key) {
        if (this.seen.has(key))
            return false;
        this.seen.add(key);
        return true;
    }
    async release(key) {
        this.seen.delete(key);
    }
}
/** Shared by webhooks and reconciliation so a payment is fulfilled once however it is discovered. */
export const fulfilmentId = (provider, reference) => `fulfil:${provider}:${reference}`;
/**
 * Runs `handler` at most once per event id. Providers retry webhooks, so the
 * same charge can arrive several times. If the handler throws, the claim is
 * released so the provider's retry can succeed.
 */
export async function processOnce(event, store, handler) {
    if (!(await store.claim(event.id)))
        return "duplicate";
    try {
        await handler(event);
    }
    catch (err) {
        await store.release(event.id);
        throw err;
    }
    try {
        await store.complete?.(event.id);
    }
    catch {
        /* best effort: the lease still expires on its own, and the work is done */
    }
    return "processed";
}
