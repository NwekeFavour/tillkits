export class ProviderError extends Error {
    provider;
    status;
    body;
    /** True when retrying the same request later may succeed (network error, 5xx, 429). */
    retryable;
    /** The provider's own request id, when it sent one. Quote it when contacting provider support. */
    requestId;
    constructor(provider, message, status, body, meta = {}) {
        super(`[${provider}] ${message}`);
        this.provider = provider;
        this.status = status;
        this.body = body;
        this.name = "ProviderError";
        this.retryable = meta.retryable ?? false;
        this.requestId = meta.requestId;
    }
}
export class InvalidSignatureError extends Error {
    constructor(provider) {
        super(`[${provider}] invalid webhook signature`);
        this.name = "InvalidSignatureError";
    }
}
/** A currency this library has not yet verified against the provider's sandbox. */
export class UnverifiedCurrencyError extends Error {
    provider;
    currency;
    constructor(provider, currency) {
        super(`[${provider}] currency ${currency} has not been verified for ${provider} in tillkits. ` +
            `Test it in the provider's sandbox, then pass unverifiedCurrencies: "allow" to use it with standard ISO 4217 precision.`);
        this.provider = provider;
        this.currency = currency;
        this.name = "UnverifiedCurrencyError";
    }
}
