import { noopLogger } from "./logger.js";
export * from "./types.js";
export * from "./errors.js";
export * from "./idempotency.js";
export { toKobo, fromKobo, newReference } from "./util.js";
export { currencyExponent, toMinor, fromMinor, formatAmount, assertPrecision } from "./currency.js";
export { ipAllowed, PAYSTACK_WEBHOOK_IPS } from "./ip.js";
export { RedisIdempotencyStore } from "./stores/redis.js";
export { PostgresIdempotencyStore } from "./stores/postgres.js";
export { reconcile, startReconciler, } from "./reconcile.js";
export { detectProvider } from "./detect.js";
export { isTestEvent, signWebhook, sampleEvents, TEST_PREFIX } from "./testing.js";
export { runDoctor } from "./doctor.js";
export { createLogger, loggerFromEnv, noopLogger, redact, maskEmail, maskPhone, } from "./logger.js";
export { handleWebhook, expressWebhook, } from "./webhook.js";
export { Paystack } from "./providers/paystack.js";
export { Flutterwave } from "./providers/flutterwave.js";
export { Bachs } from "./providers/bachs.js";
/**
 * Registry so app code can switch providers by name/config:
 *   const pay = createPayments({ paystack: new Paystack({...}), flutterwave: new Flutterwave({...}) }, { logger });
 *   await pay.use("paystack").initialize({...});
 * Any object implementing PaymentProvider can be registered, so adding a third provider needs no changes here.
 * With a logger it also warns about test keys in production and live keys in development.
 */
export function createPayments(providers, opts = {}) {
    const log = (opts.logger ?? noopLogger).child({ component: "payments" });
    const env = opts.env ?? process.env.NODE_ENV;
    for (const [name, p] of Object.entries(providers)) {
        if (p.mode === "test" && env === "production") {
            log.error("config.test_key_in_production", { provider: name, hint: "NODE_ENV=production but a test/sandbox key is configured. Customers cannot really pay. Use the live key." });
        }
        else if (p.mode === "live" && env !== "production") {
            log.warn("config.live_key_outside_production", { provider: name, nodeEnv: env ?? "unset", hint: "A LIVE key is configured outside production. Real money moves with live keys; use test/sandbox keys while developing." });
        }
    }
    return {
        use(name) {
            const p = providers[name];
            if (!p)
                throw new Error(`Unknown payment provider "${name}". Registered: ${Object.keys(providers).join(", ")}`);
            return p;
        },
        names: () => Object.keys(providers),
        modes: () => Object.fromEntries(Object.entries(providers).map(([n, p]) => [n, p.mode ?? "unknown"])),
    };
}
