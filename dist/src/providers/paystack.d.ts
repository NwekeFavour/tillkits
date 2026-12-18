import { type Logger } from "../logger.js";
import type { FetchLike, Headers, InitializeParams, InitializeResult, PaymentEvent, PaymentProvider, VerifyResult } from "../types.js";
import { type KeyMode } from "../util.js";
export interface PaystackConfig {
    secretKey: string;
    /**
     * Webhook signing secret (`whsec_...`) from Developers > API configuration. When set, webhooks are verified
     * with the current `Paystack-Signature` header (timestamped). When omitted, the older `X-Paystack-Signature`
     * header (HMAC of the body with your secret key) is used. Paystack has deprecated that one.
     */
    webhookSecret?: string;
    /** What to do with currencies this library has not verified. Default "error". */
    unverifiedCurrencies?: "error" | "allow";
    /** Max clock skew for `Paystack-Signature` timestamps, in seconds. Default 300. */
    toleranceSeconds?: number;
    baseUrl?: string;
    fetch?: FetchLike;
    logger?: Logger;
    /** Injectable clock (unix seconds), for tests. */
    now?: () => number;
}
export declare class Paystack implements PaymentProvider {
    private readonly cfg;
    readonly name = "paystack";
    readonly mode: KeyMode;
    private readonly base;
    private readonly f;
    private readonly log;
    private readonly tolerance;
    private readonly now;
    constructor(cfg: PaystackConfig);
    private call;
    initialize(p: InitializeParams): Promise<InitializeResult>;
    verify(reference: string): Promise<VerifyResult>;
    /** `Paystack-Signature: t=<unix>,v1=<key id>:<hex>`; HMAC-SHA512 of `t + "." + rawBody` keyed with the whole signing secret. */
    private verifySigningSecret;
    parseWebhook(rawBody: string | Buffer, headers: Headers): PaymentEvent;
}
