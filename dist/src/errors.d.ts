export declare class ProviderError extends Error {
    readonly provider: string;
    readonly status?: number | undefined;
    readonly body?: unknown | undefined;
    /** True when retrying the same request later may succeed (network error, 5xx, 429). */
    readonly retryable: boolean;
    /** The provider's own request id, when it sent one. Quote it when contacting provider support. */
    readonly requestId?: string;
    constructor(provider: string, message: string, status?: number | undefined, body?: unknown | undefined, meta?: {
        retryable?: boolean;
        requestId?: string;
    });
}
export declare class InvalidSignatureError extends Error {
    constructor(provider: string);
}
/** A currency this library has not yet verified against the provider's sandbox. */
export declare class UnverifiedCurrencyError extends Error {
    readonly provider: string;
    readonly currency: string;
    constructor(provider: string, currency: string);
}
