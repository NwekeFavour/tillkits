import { type IdempotencyStore } from "./idempotency.js";
import { type Logger } from "./logger.js";
import type { Headers, PaymentEvent, PaymentProvider, VerifyResult } from "./types.js";
export interface PaymentRegistry {
    use(name: string): PaymentProvider;
    names(): string[];
}
export type WebhookOutcome = "processed" | "duplicate" | "ignored" | "test" | "unknown_provider" | "unconfigured_provider" | "forbidden_ip" | "bad_signature" | "malformed" | "not_raw_body" | "failed";
export interface WebhookResult {
    /** HTTP status to send back to the provider. */
    status: number;
    outcome: WebhookOutcome;
    provider?: string;
    eventId?: string;
}
export interface HandleWebhookOptions {
    pay: PaymentRegistry;
    /** The RAW request body. A parsed-then-restringified body will fail signature checks. */
    rawBody: unknown;
    headers: Headers;
    store: IdempotencyStore;
    logger?: Logger;
    /** The caller's address. Logged always; checked only if `allowedIps` is set. Must come from a trusted source (see expressWebhook). */
    sourceIp?: string;
    /**
     * Optional extra layer on top of signatures: only accept a provider's webhooks from these addresses
     * (exact IPs or IPv4 CIDR). Example: `{ paystack: PAYSTACK_WEBHOOK_IPS }`. Providers can change their addresses.
     */
    allowedIps?: Record<string, readonly string[]>;
    /**
     * Called once per verified, de-duplicated successful payment, after the provider has confirmed it.
     * Throw to make the provider retry later (transient failures). Return normally to acknowledge,
     * including for permanent problems you have logged (unknown order, amount mismatch).
     */
    onPayment: (event: PaymentEvent, ctx: {
        verified: VerifyResult;
        provider: PaymentProvider;
    }) => Promise<void>;
    /** Optional: failed, underpaid and refund events. Without it these are acknowledged and logged only. */
    onEvent?: (event: PaymentEvent) => Promise<void>;
    /** Ask the provider to confirm before calling onPayment. Default true. Leave on. */
    verifyWithProvider?: boolean;
}
/**
 * The whole webhook pipeline in one call: detect provider, check source address (optional), verify signature,
 * drop test events, de-duplicate, confirm with the provider, run your handler, and log every step with a
 * delivery id. Never throws; always returns the status to respond with.
 */
export declare function handleWebhook(o: HandleWebhookOptions): Promise<WebhookResult>;
/**
 * Express/Connect-style adapter. Mount with express.raw() so req.body is a Buffer.
 * The source address is `req.ip`, which Express derives according to your `trust proxy` setting, so a client
 * cannot spoof it with an X-Forwarded-For header unless you have told Express to trust that proxy.
 */
export declare function expressWebhook(opts: Omit<HandleWebhookOptions, "rawBody" | "headers" | "sourceIp">): (req: any, res: any) => Promise<void>;
