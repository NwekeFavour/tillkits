export declare function currencyExponent(currency: string): number;
/** Throws if `amount` is not positive or has more decimals than the currency allows (e.g. 10.555 NGN, 100.5 XOF). */
export declare function assertPrecision(amount: number, currency: string): void;
/** Major units to the currency's smallest unit (naira to kobo, etc.), without float drift. */
export declare function toMinor(amount: number, currency: string): number;
export declare function fromMinor(minor: number, currency: string): number;
/** Decimal string at the currency's precision, e.g. ("2500", "NGN") -> "2500.00", ("1500", "XOF") -> "1500". */
export declare function formatAmount(amount: number, currency: string): string;
