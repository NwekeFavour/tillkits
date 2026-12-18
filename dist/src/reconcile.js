import { fulfilmentId, processOnce } from "./idempotency.js";
import { noopLogger } from "./logger.js";
const emptyCounts = () => ({
    fulfilled: 0, already_fulfilled: 0, still_pending: 0, failed: 0, amount_mismatch: 0, skipped: 0, error: 0, too_new: 0,
});
/**
 * Asks each provider about orders that are still pending and fulfils the ones that were in fact paid
 * (webhook missed, delayed, or your server was down). Safe to run repeatedly and alongside webhooks.
 */
export async function reconcile(o) {
    const t0 = performance.now();
    const now = o.now ? o.now() : Date.now();
    const minAge = o.minAgeMs ?? 5 * 60_000;
    const staleAfter = o.staleAfterMs ?? 24 * 3600_000;
    const log = (o.logger ?? noopLogger).child({ component: "reconcile" });
    const counts = emptyCounts();
    const results = [];
    const record = (order, outcome, detail) => {
        counts[outcome]++;
        results.push({ reference: order.reference, provider: order.provider, outcome, detail });
    };
    const ageOf = (order) => (order.createdAt === undefined ? Infinity : now - new Date(order.createdAt).getTime());
    const eligible = [];
    for (const order of o.orders) {
        if (ageOf(order) < minAge)
            counts.too_new++;
        else
            eligible.push(order);
    }
    const batch = eligible.slice(0, o.limit ?? 200);
    log.info("reconcile.started", { pending: o.orders.length, checking: batch.length, tooNew: counts.too_new, deferred: eligible.length - batch.length });
    const checkOne = async (order) => {
        const ctx = log.child({ reference: order.reference, provider: order.provider });
        const ageMinutes = Math.round(ageOf(order) / 60_000);
        if (!o.pay.names().includes(order.provider)) {
            ctx.warn("reconcile.skipped", { reason: "provider not configured" });
            return record(order, "skipped", "provider not configured");
        }
        const provider = o.pay.use(order.provider);
        if (provider.name === "bachs" && !order.providerPaymentId) {
            ctx.warn("reconcile.skipped", { reason: "Bachs needs the charge id (ch_...)", hint: "Store event.providerPaymentId when the webhook arrives; until then only webhooks can complete this order." });
            return record(order, "skipped", "needs charge id");
        }
        let verified;
        try {
            verified = await provider.verify(order.providerPaymentId ?? order.reference);
        }
        catch (err) {
            ctx.error("reconcile.error", { stage: "verify", error: err, retryable: err?.retryable });
            return record(order, "error", "verify failed");
        }
        if (verified.status === "success") {
            if ((order.amount !== undefined && verified.amount < order.amount) ||
                (order.currency !== undefined && verified.currency.toUpperCase() !== order.currency.toUpperCase())) {
                ctx.error("reconcile.amount_mismatch", {
                    expected: `${order.amount ?? "?"} ${order.currency ?? "?"}`, received: `${verified.amount} ${verified.currency}`,
                    hint: "Paid, but not what the order expected. Not fulfilled. Needs a human decision.",
                });
                return record(order, "amount_mismatch");
            }
            const event = {
                provider: provider.name, type: "payment.success", id: fulfilmentId(provider.name, order.reference),
                reference: order.reference, providerPaymentId: order.providerPaymentId,
                amount: verified.amount, currency: verified.currency, raw: verified.raw,
            };
            try {
                const r = await processOnce(event, o.store, (e) => o.onPayment(e, { verified, provider }));
                if (r === "duplicate") {
                    ctx.info("reconcile.already_fulfilled", { note: "a webhook (or an earlier run) got there first" });
                    return record(order, "already_fulfilled");
                }
                ctx.warn("reconcile.recovered_payment", {
                    amount: verified.amount, currency: verified.currency, ageMinutes,
                    hint: "This payment succeeded but its webhook never completed. Check your webhook URL, uptime and the provider's webhook logs.",
                });
                return record(order, "fulfilled");
            }
            catch (err) {
                ctx.error("reconcile.error", { stage: "onPayment", error: err, note: "will be retried on the next run" });
                return record(order, "error", "onPayment threw");
            }
        }
        if (verified.status === "failed" || verified.status === "abandoned" || verified.status === "refunded") {
            ctx.info("reconcile.failed_payment", { providerStatus: verified.status, ageMinutes });
            try {
                await o.onFailed?.(order, verified);
            }
            catch (err) {
                ctx.error("reconcile.error", { stage: "onFailed", error: err });
                return record(order, "error", "onFailed threw");
            }
            return record(order, "failed", verified.status);
        }
        if (verified.status === "underpaid") {
            ctx.error("reconcile.amount_mismatch", { providerStatus: "underpaid", received: `${verified.amount} ${verified.currency}`, hint: "Customer paid less than required. Not fulfilled." });
            return record(order, "amount_mismatch", "underpaid");
        }
        // pending
        if (ageOf(order) > staleAfter)
            ctx.warn("reconcile.stale_pending", { ageMinutes, hint: "Still unpaid after a long time. Consider expiring the order." });
        else
            ctx.debug("reconcile.still_pending", { ageMinutes });
        return record(order, "still_pending");
    };
    let next = 0;
    const workers = Array.from({ length: Math.max(1, Math.min(o.concurrency ?? 3, batch.length || 1)) }, async () => {
        while (next < batch.length)
            await checkOne(batch[next++]);
    });
    await Promise.all(workers);
    const summary = { checked: batch.length, counts, results, ms: Math.round(performance.now() - t0) };
    log.info("reconcile.finished", { checked: summary.checked, ...counts, ms: summary.ms });
    return summary;
}
/** Runs `reconcile` on a timer. Runs never overlap. Call `stop()` on shutdown. */
export function startReconciler(o) {
    const log = (o.logger ?? noopLogger).child({ component: "reconcile" });
    let running = false;
    const runNow = async () => {
        if (running) {
            log.warn("reconcile.skipped_overlap", { hint: "The previous run is still going; consider a longer interval or a smaller limit." });
            return undefined;
        }
        running = true;
        try {
            let orders;
            try {
                orders = await o.getPending();
            }
            catch (err) {
                log.error("reconcile.query_failed", { error: err });
                return undefined;
            }
            return await reconcile({ ...o, orders });
        }
        finally {
            running = false;
        }
    };
    const timer = setInterval(() => void runNow(), o.intervalMs ?? 60_000);
    timer.unref?.();
    log.info("reconcile.scheduled", { intervalMs: o.intervalMs ?? 60_000, minAgeMs: o.minAgeMs ?? 5 * 60_000 });
    if (o.runImmediately)
        void runNow();
    return { stop: () => clearInterval(timer), runNow };
}
