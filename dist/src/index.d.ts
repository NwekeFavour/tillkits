import type { PaymentProvider } from "./types.js";
import { type Logger } from "./logger.js";
export * from "./types.js";
export * from "./errors.js";
export * from "./idempotency.js";
export { toKobo, fromKobo, newReference } from "./util.js";
export { currencyExponent, toMinor, fromMinor, formatAmount, assertPrecision } from "./currency.js";
export { ipAllowed, PAYSTACK_WEBHOOK_IPS } from "./ip.js";
export { RedisIdempotencyStore, type RedisLike, type RedisStoreOptions } from "./stores/redis.js";
export { PostgresIdempotencyStore, type PgLike, type PostgresStoreOptions } from "./stores/postgres.js";
export { reconcile, startReconciler, type PendingOrder, type ReconcileOptions, type ReconcileOutcome, type ReconcileResult, type ReconcileSummary, type ReconcilerOptions, } from "./reconcile.js";
export { detectProvider } from "./detect.js";
export { isTestEvent, signWebhook, sampleEvents, TEST_PREFIX, type SignOptions } from "./testing.js";
export { runDoctor, type DoctorOptions, type CheckResult } from "./doctor.js";
export { createLogger, loggerFromEnv, noopLogger, redact, maskEmail, maskPhone, type Logger, type LogLevel, type LogFields, type LoggerOptions, } from "./logger.js";
export { handleWebhook, expressWebhook, type HandleWebhookOptions, type WebhookResult, type WebhookOutcome, type PaymentRegistry, } from "./webhook.js";
export { Paystack, type PaystackConfig } from "./providers/paystack.js";
export { Flutterwave, type FlutterwaveConfig } from "./providers/flutterwave.js";
export { Bachs, type BachsConfig } from "./providers/bachs.js";
/**
 * Registry so app code can switch providers by name/config:
 *   const pay = createPayments({ paystack: new Paystack({...}), flutterwave: new Flutterwave({...}) }, { logger });
 *   await pay.use("paystack").initialize({...});
 * Any object implementing PaymentProvider can be registered, so adding a third provider needs no changes here.
 * With a logger it also warns about test keys in production and live keys in development.
 */
export declare function createPayments(providers: Record<string, PaymentProvider>, opts?: {
    logger?: Logger;
    env?: string;
}): {
    use(name: string): PaymentProvider;
    names: () => string[];
    modes: () => {
        [k: string]: "test" | "live" | "unknown";
    };
};
