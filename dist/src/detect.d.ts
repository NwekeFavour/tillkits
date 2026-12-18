import type { Headers, ProviderName } from "./types.js";
/**
 * Guess which provider sent a webhook from its signature header, so one URL can
 * serve all providers. This only selects the adapter: the adapter still verifies
 * the signature, so a forged header cannot get an event accepted.
 */
export declare function detectProvider(headers: Headers): ProviderName | undefined;
