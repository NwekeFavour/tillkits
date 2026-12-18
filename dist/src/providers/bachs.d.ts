import { type Logger } from "../logger.js";
import type { FetchLike, Headers, InitializeParams, InitializeResult, PaymentEvent, PaymentProvider, VerifyResult } from "../types.js";
import { type KeyMode } from "../util.js";
export interface BachsConfig {
    /** `sk_sandbox_...` or `sk_live_...`. The environment is inferred from the prefix. */
    secretKey: string;
    /** Per-endpoint signing secret from Developer Portal > Webhooks. */
    webhookSecret: string;
    /** Max clock skew for webhook timestamps, in seconds. Default 300. */
    toleranceSeconds?: number;
    baseUrl?: string;
    fetch?: FetchLike;
    logger?: Logger;
    /** Injectable clock (unix seconds), for tests. */
    now?: () => number;
}
/**
 * Bachs (bachs.io). Differences from the other providers:
 * - amounts are decimal strings in major units ("2500.00")
 * - payments are looked up by charge id (`ch_...`), which arrives in webhooks as
 *   `data.charge_id`; use `event.providerPaymentId` when calling verify()
 * - webhooks sign `"{timestamp}.{rawBody}"` with HMAC-SHA256 (hex)
 */
export declare class Bachs implements PaymentProvider {
    private readonly cfg;
    readonly name = "bachs";
    readonly mode: KeyMode;
    private readonly base;
    private readonly f;
    private readonly log;
    private readonly tolerance;
    private readonly now;
    constructor(cfg: BachsConfig);
    private call;
    initialize(p: InitializeParams): Promise<InitializeResult>;
    /** `paymentId` is the charge id (`ch_...`), i.e. `PaymentEvent.providerPaymentId`. */
    verify(paymentId: string): Promise<VerifyResult>;
    parseWebhook(rawBody: string | Buffer, headers: Headers): PaymentEvent;
}
