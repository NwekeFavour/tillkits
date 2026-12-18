import type { Logger } from "./logger.js";
import type { FetchLike } from "./types.js";
export interface ProviderRequest {
    provider: string;
    /** Short operation name used in logs, e.g. "transaction.verify". */
    op: string;
    baseUrl: string;
    path: string;
    method?: "GET" | "POST";
    body?: unknown;
    headers: Record<string, string>;
    fetch: FetchLike;
    logger: Logger;
    timeoutMs?: number;
    /** Retries apply to GET only. POST is never retried automatically (a retry could create a second payment). */
    retries?: number;
    retryDelayMs?: number;
    /** Some providers return HTTP 200 with an error body. Return the message if so. */
    businessError?: (body: any) => string | undefined;
}
/** One place for timeouts, retries, timing, error mapping and logging of every provider call. Never logs headers or bodies. */
export declare function providerRequest<T>(o: ProviderRequest): Promise<T>;
