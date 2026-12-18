import { type Logger } from "../logger.js";
import type { FetchLike, Headers, InitializeParams, InitializeResult, PaymentEvent, PaymentProvider, VerifyResult } from "../types.js";
import { type KeyMode } from "../util.js";
export interface FlutterwaveConfig {
    secretKey: string;
    /** The "secret hash" you set in the Flutterwave dashboard under Webhooks. */
    secretHash: string;
    baseUrl?: string;
    fetch?: FetchLike;
    logger?: Logger;
}
/** Flutterwave v3 API. Note: amounts are in naira (major units), not kobo. */
export declare class Flutterwave implements PaymentProvider {
    private readonly cfg;
    readonly name = "flutterwave";
    readonly mode: KeyMode;
    private readonly base;
    private readonly f;
    private readonly log;
    constructor(cfg: FlutterwaveConfig);
    private call;
    initialize(p: InitializeParams): Promise<InitializeResult>;
    verify(reference: string): Promise<VerifyResult>;
    parseWebhook(rawBody: string | Buffer, headers: Headers): PaymentEvent;
}
