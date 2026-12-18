import type { Headers, ProviderName } from "./types.js";
import { header } from "./util.js";

/**
 * Guess which provider sent a webhook from its signature header, so one URL can
 * serve all providers. This only selects the adapter: the adapter still verifies
 * the signature, so a forged header cannot get an event accepted.
 */
export function detectProvider(headers: Headers): ProviderName | undefined {
  if (header(headers, "paystack-signature") || header(headers, "x-paystack-signature")) return "paystack";
  if (header(headers, "flutterwave-signature") || header(headers, "verif-hash")) return "flutterwave";
  if (header(headers, "x-bachs-signature-v2") || header(headers, "x-bachs-signature")) return "bachs";
  return undefined;
}
