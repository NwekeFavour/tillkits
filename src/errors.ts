export class ProviderError extends Error {
  /** True when retrying the same request later may succeed (network error, 5xx, 429). */
  readonly retryable: boolean;
  /** The provider's own request id, when it sent one. Quote it when contacting provider support. */
  readonly requestId?: string;

  constructor(
    public readonly provider: string,
    message: string,
    public readonly status?: number,
    public readonly body?: unknown,
    meta: { retryable?: boolean; requestId?: string } = {},
  ) {
    super(`[${provider}] ${message}`);
    this.name = "ProviderError";
    this.retryable = meta.retryable ?? false;
    this.requestId = meta.requestId;
  }
}

export class InvalidSignatureError extends Error {
  constructor(provider: string) {
    super(`[${provider}] invalid webhook signature`);
    this.name = "InvalidSignatureError";
  }
}

/** A currency this library has not yet verified against the provider's sandbox. */
export class UnverifiedCurrencyError extends Error {
  constructor(public readonly provider: string, public readonly currency: string) {
    super(
      `[${provider}] currency ${currency} has not been verified for ${provider} in tillkits. ` +
        `Test it in the provider's sandbox, then pass unverifiedCurrencies: "allow" to use it with standard ISO 4217 precision.`,
    );
    this.name = "UnverifiedCurrencyError";
  }
}
