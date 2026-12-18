import type { Headers } from "./types.js";
/** Naira -> kobo without floating point drift (e.g. 19.99 * 100 = 1998.9999...). */
export declare function toKobo(naira: number): number;
export declare function fromKobo(kobo: number): number;
export declare function newReference(prefix?: string): string;
export declare function hmac(algo: "sha256" | "sha512", secret: string, body: string | Buffer, enc: "hex" | "base64"): string;
/** Constant-time string comparison. */
export declare function safeEqual(a: string, b: string): boolean;
export declare function header(headers: Headers, name: string): string | undefined;
export type KeyMode = "test" | "live" | "unknown";
/** Best-effort guess from the key's prefix, so we can warn about test keys in production (and the reverse). */
export declare function detectKeyMode(provider: string, key: string): KeyMode;
