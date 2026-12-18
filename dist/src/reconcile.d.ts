import { type IdempotencyStore } from "./idempotency.js";
import { type Logger } from "./logger.js";
import type { PaymentEvent, PaymentProvider, VerifyResult } from "./types.js";
import type { PaymentRegistry } from "./webhook.js";
/** An order you created that has not been marked paid yet. You query these from your own database. */
export interface PendingOrder {
    reference: string;
    provider: string;
    /** Bachs needs the charge id (ch_...) to verify; store event.providerPaymentId when you get it. */
    providerPaymentId?: string;
    createdAt?: Date | number;
    /** If given, the verified amount and currency must match or the order is NOT fulfilled. */
    amount?: number;
    currency?: string;
}
export type ReconcileOutcome = "fulfilled" | "already_fulfilled" | "still_pending" | "failed" | "amount_mismatch" | "skipped" | "error" | "too_new";
export interface ReconcileResult {
    reference: string;
    provider: string;
    outcome: ReconcileOutcome;
    detail?: string;
}
export interface ReconcileSummary {
    checked: number;
    counts: Record<ReconcileOutcome, number>;
    results: ReconcileResult[];
    ms: number;
}
export interface ReconcileOptions {
    pay: PaymentRegistry;
    /** Same store the webhook handler uses, so webhooks and reconciliation never both fulfil one payment. */
    store: IdempotencyStore;
    orders: PendingOrder[];
    /** Same contract as handleWebhook's onPayment. Throw for transient failures; it will be retried next run. */
    onPayment: (event: PaymentEvent, ctx: {
        verified: VerifyResult;
        provider: PaymentProvider;
    }) => Promise<void>;
    /** Called when the provider says the payment failed or was abandoned, so you can cancel the order. */
    onFailed?: (order: PendingOrder, verified: VerifyResult) => Promise<void>;
    logger?: Logger;
    /** Skip orders younger than this: give the webhook time to arrive first. Default 5 minutes. */
    minAgeMs?: number;
    /** Warn about orders still pending after this long. Default 24 hours. */
    staleAfterMs?: number;
    /** Parallel provider calls. Default 3 (be gentle with provider rate limits). */
    concurrency?: number;
    /** Max orders checked per run. Default 200. */
    limit?: number;
    now?: () => number;
}
/**
 * Asks each provider about orders that are still pending and fulfils the ones that were in fact paid
 * (webhook missed, delayed, or your server was down). Safe to run repeatedly and alongside webhooks.
 */
export declare function reconcile(o: ReconcileOptions): Promise<ReconcileSummary>;
export interface ReconcilerOptions extends Omit<ReconcileOptions, "orders"> {
    /** Query your database for orders still pending. Called every run. */
    getPending: () => Promise<PendingOrder[]>;
    /** Default 60 seconds. */
    intervalMs?: number;
    /** Run once right away instead of waiting a full interval. Default false. */
    runImmediately?: boolean;
}
/** Runs `reconcile` on a timer. Runs never overlap. Call `stop()` on shutdown. */
export declare function startReconciler(o: ReconcilerOptions): {
    stop: () => void;
    runNow: () => Promise<ReconcileSummary | undefined>;
};
