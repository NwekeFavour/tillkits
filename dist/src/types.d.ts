export type ProviderName = "paystack" | "flutterwave" | "bachs" | (string & {});
export interface InitializeParams {
    /** Amount in naira (major units). Providers' own units are handled internally. */
    amount: number;
    email: string;
    /** Your unique reference. Generated if omitted. */
    reference?: string;
    currency?: string;
    callbackUrl?: string;
    /** Where to send the customer if they abandon checkout (Bachs). Defaults to callbackUrl. */
    cancelUrl?: string;
    customerName?: string;
    phone?: string;
    metadata?: Record<string, unknown>;
}
export interface InitializeResult {
    provider: ProviderName;
    reference: string;
    checkoutUrl: string;
}
export type PaymentStatus = "success" | "failed" | "pending" | "abandoned" | "underpaid" | "refunded";
export interface VerifyResult {
    provider: ProviderName;
    reference: string;
    status: PaymentStatus;
    /** Amount in naira (major units). */
    amount: number;
    currency: string;
    paidAt?: string;
    raw: unknown;
}
export type PaymentEventType = "payment.success" | "payment.failed" | "payment.underpaid" | "refund.processed" | "other";
export interface PaymentEvent {
    provider: ProviderName;
    type: PaymentEventType;
    /** Stable id for de-duplication: `${provider}:${providerEventId}` */
    id: string;
    reference: string;
    /** Provider-side payment/charge id, when the event carries one (Bachs: charge_id). Pass it to verify() if present. */
    providerPaymentId?: string;
    amount: number;
    currency: string;
    raw: unknown;
}
export type Headers = Record<string, string | string[] | undefined>;
export interface PaymentProvider {
    readonly name: ProviderName;
    /** Whether the configured API key looks like a test or live key (from its prefix). */
    readonly mode?: "test" | "live" | "unknown";
    initialize(params: InitializeParams): Promise<InitializeResult>;
    verify(reference: string): Promise<VerifyResult>;
    /**
     * Verifies the webhook signature against the RAW request body and returns a
     * normalized event. Throws InvalidSignatureError if the signature is bad.
     */
    parseWebhook(rawBody: string | Buffer, headers: Headers): PaymentEvent;
}
export type FetchLike = typeof fetch;
