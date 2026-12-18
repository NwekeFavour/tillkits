import { randomUUID } from "node:crypto";
import { ProviderError } from "./errors.js";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** One place for timeouts, retries, timing, error mapping and logging of every provider call. Never logs headers or bodies. */
export async function providerRequest(o) {
    const method = o.method ?? "GET";
    const maxRetries = method === "GET" ? (o.retries ?? 2) : 0;
    const delay = o.retryDelayMs ?? 250;
    const log = o.logger.child({ provider: o.provider, op: o.op, callId: randomUUID().slice(0, 8) });
    for (let attempt = 0;; attempt++) {
        const t0 = performance.now();
        log.debug("provider.request", { method, path: o.path, attempt });
        let res;
        try {
            res = await o.fetch(`${o.baseUrl}${o.path}`, {
                method,
                headers: { ...o.headers },
                body: o.body === undefined ? undefined : JSON.stringify(o.body),
                signal: AbortSignal.timeout(o.timeoutMs ?? 20_000),
            });
        }
        catch (e) {
            const ms = Math.round(performance.now() - t0);
            const willRetry = attempt < maxRetries;
            const reason = e?.name === "TimeoutError" ? "timeout" : (e?.message ?? String(e));
            log.warn("provider.network_error", { method, path: o.path, ms, attempt, error: reason, willRetry });
            if (willRetry) {
                await sleep(delay * 2 ** attempt);
                continue;
            }
            throw new ProviderError(o.provider, `network error during ${o.op}: ${reason}`, undefined, undefined, { retryable: true });
        }
        const ms = Math.round(performance.now() - t0);
        const body = await res.json().catch(() => undefined);
        const requestId = res.headers.get("x-request-id") ?? res.headers.get("request-id") ?? undefined;
        const failure = !res.ok ? (body?.message ?? `HTTP ${res.status}`) : o.businessError?.(body);
        if (failure) {
            const retryable = res.status >= 500 || res.status === 429;
            const willRetry = retryable && attempt < maxRetries;
            log[res.status >= 500 ? "error" : "warn"]("provider.error", {
                method, path: o.path, status: res.status, ms, attempt, message: failure, requestId, retryable, willRetry,
            });
            if (willRetry) {
                await sleep(delay * 2 ** attempt);
                continue;
            }
            throw new ProviderError(o.provider, failure, res.status, body, { retryable, requestId });
        }
        log.info("provider.response", { method, path: o.path, status: res.status, ms, attempt, requestId });
        return body;
    }
}
