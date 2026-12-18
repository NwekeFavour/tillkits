import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { toMinor } from "./currency.js";
import type { Headers } from "./types.js";

/** Naira -> kobo without floating point drift (e.g. 19.99 * 100 = 1998.9999...). */
export function toKobo(naira: number): number {
  return toMinor(naira, "NGN"); // also rejects more than 2 decimals instead of silently rounding
}

export function fromKobo(kobo: number): number {
  return kobo / 100;
}

export function newReference(prefix = "pay"): string {
  return `${prefix}_${randomUUID().replace(/-/g, "")}`;
}

export function hmac(algo: "sha256" | "sha512", secret: string, body: string | Buffer, enc: "hex" | "base64"): string {
  return createHmac(algo, secret).update(body).digest(enc);
}

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function header(headers: Headers, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return Array.isArray(v) ? v[0] : v;
  }
  return undefined;
}

export type KeyMode = "test" | "live" | "unknown";

/** Best-effort guess from the key's prefix, so we can warn about test keys in production (and the reverse). */
export function detectKeyMode(provider: string, key: string): KeyMode {
  if (provider === "paystack") return key.startsWith("sk_test_") ? "test" : key.startsWith("sk_live_") ? "live" : "unknown";
  if (provider === "flutterwave") return key.startsWith("FLWSECK_TEST") ? "test" : key.startsWith("FLWSECK-") ? "live" : "unknown";
  if (provider === "bachs") return key.startsWith("sk_sandbox_") ? "test" : key.startsWith("sk_live_") ? "live" : "unknown";
  return "unknown";
}
