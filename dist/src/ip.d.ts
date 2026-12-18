/**
 * Paystack's published webhook source addresses (same for test and live), per its webhook docs as of 2026-12-17.
 * Providers can change these. Re-check their docs before relying on an allow-list. Flutterwave and Bachs
 * do not publish addresses, so rely on their signatures.
 */
export declare const PAYSTACK_WEBHOOK_IPS: readonly ["52.31.139.75", "52.49.173.169", "52.214.14.220"];
export declare function normalizeIp(ip: string): string;
/** Exact match, or IPv4 CIDR ("10.0.0.0/8"). IPv6 supports exact match only. */
export declare function ipAllowed(ip: string | undefined, entries: readonly string[]): boolean;
