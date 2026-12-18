// ISO 4217 minor-unit exponents. Anything not listed has 2 decimals (NGN, GHS, KES, ZAR, USD, EUR, GBP, EGP, TZS, ...).
const ZERO = new Set(["BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "UYI", "VND", "VUV", "XAF", "XOF", "XPF"]);
const THREE = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);

export function currencyExponent(currency: string): number {
  const c = currency.toUpperCase();
  return ZERO.has(c) ? 0 : THREE.has(c) ? 3 : 2;
}

/** Throws if `amount` is not positive or has more decimals than the currency allows (e.g. 10.555 NGN, 100.5 XOF). */
export function assertPrecision(amount: number, currency: string): void {
  if (!Number.isFinite(amount) || amount <= 0) throw new RangeError("amount must be a positive number");
  const e = currencyExponent(currency);
  const scaled = amount * 10 ** e;
  if (Math.abs(scaled - Math.round(scaled)) > 1e-6) {
    throw new RangeError(`${currency.toUpperCase()} allows at most ${e} decimal place${e === 1 ? "" : "s"}; got ${amount}`);
  }
}

/** Major units to the currency's smallest unit (naira to kobo, etc.), without float drift. */
export function toMinor(amount: number, currency: string): number {
  assertPrecision(amount, currency);
  return Math.round(amount * 10 ** currencyExponent(currency));
}

export function fromMinor(minor: number, currency: string): number {
  return minor / 10 ** currencyExponent(currency);
}

/** Decimal string at the currency's precision, e.g. ("2500", "NGN") -> "2500.00", ("1500", "XOF") -> "1500". */
export function formatAmount(amount: number, currency: string): string {
  assertPrecision(amount, currency);
  return amount.toFixed(currencyExponent(currency));
}
