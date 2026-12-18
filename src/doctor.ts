import type { FetchLike } from "./types.js";
import { sampleEvents, signWebhook, type SignableProvider } from "./testing.js";

export interface DoctorOptions {
  /** Your webhook URL, e.g. https://abc.ngrok.app/webhooks */
  url: string;
  /** Signing secrets. Providers without one are skipped. Paystack: secret key. Flutterwave: secret hash. Bachs: webhook secret. */
  secrets: Partial<Record<SignableProvider, string>>;
  /** Paystack only: which scheme `secrets.paystack` belongs to. Default "legacy" (your secret key). Use "signing-secret" with the whsec_ value. */
  paystackScheme?: "legacy" | "signing-secret";
  fetch?: FetchLike;
  timeoutMs?: number;
  now?: () => number;
}

export type CheckStatus = "pass" | "warn" | "fail";
export interface CheckResult {
  provider: SignableProvider | "all";
  check: string;
  status: CheckStatus;
  detail: string;
  ms: number;
}

interface Resp { status: number; ms: number; error?: string }

const SLOW_MS = 5000;

export async function runDoctor(opts: DoctorOptions): Promise<CheckResult[]> {
  const f = opts.fetch ?? fetch;
  const nowSec = () => (opts.now ? opts.now() : Math.floor(Date.now() / 1000));
  const results: CheckResult[] = [];
  const sign = (p: SignableProvider, secret: string, body: string, t: number) =>
    signWebhook(p, secret, body, t, { paystackScheme: opts.paystackScheme });
  const uid = Math.random().toString(36).slice(2, 10);
  let slowest = 0;

  const post = async (headers: Record<string, string>, body: string): Promise<Resp> => {
    const t0 = performance.now();
    try {
      const res = await f(opts.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body,
        signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
      });
      await res.text().catch(() => "");
      const ms = Math.round(performance.now() - t0);
      slowest = Math.max(slowest, ms);
      return { status: res.status, ms };
    } catch (e: any) {
      return { status: 0, ms: Math.round(performance.now() - t0), error: e?.message ?? String(e) };
    }
  };

  const add = (provider: CheckResult["provider"], check: string, status: CheckStatus, detail: string, ms: number) =>
    results.push({ provider, check, status, detail, ms });

  /** A correctly signed test event: the server should answer 2xx. */
  const judgeAccepted = (r: Resp): [CheckStatus, string] => {
    if (r.status === 0) return ["fail", `could not reach ${opts.url}: ${r.error}`];
    if (r.status >= 200 && r.status < 300) return ["pass", `HTTP ${r.status}`];
    if (r.status === 401 || r.status === 403)
      return ["fail", `HTTP ${r.status}: a valid signature was rejected. Check the secret in your .env, and that this route gets the RAW body (express.raw), not parsed JSON`];
    if (r.status === 404) return ["fail", "HTTP 404: no route at this URL"];
    if (r.status === 400)
      return ["fail", "HTTP 400: the route did not recognise this provider's headers, or the provider is not configured on the server"];
    if (r.status >= 500)
      return ["fail", `HTTP ${r.status}: your handler crashed on a test event. Return early with isTestEvent(event) before touching your database or calling verify()`];
    return ["fail", `HTTP ${r.status}`];
  };

  const providers = (Object.keys(opts.secrets) as SignableProvider[]).filter((p) => opts.secrets[p]);
  if (providers.length === 0) {
    add("all", "configuration", "fail", "no signing secrets provided; set at least one provider's secret in your .env", 0);
    return results;
  }

  for (const provider of providers) {
    const secret = opts.secrets[provider]!;
    const events = sampleEvents(provider, uid);

    // 1. Every event type is accepted without crashing.
    for (const ev of events) {
      const r = await post(sign(provider, secret, ev.body, nowSec()), ev.body);
      const [s, d] = judgeAccepted(r);
      add(provider, `accepts ${ev.name}`, s, d, r.ms);
    }

    // 2. Duplicate deliveries are harmless.
    const first = events[0];
    const headers = sign(provider, secret, first.body, nowSec());
    const d1 = await post(headers, first.body);
    const d2 = await post(headers, first.body);
    const dupOk = d1.status >= 200 && d1.status < 300 && d2.status >= 200 && d2.status < 300;
    add(provider, "duplicate delivery", dupOk ? "pass" : "fail",
      dupOk ? "both deliveries returned 2xx" : `got HTTP ${d1.status} then ${d2.status}; providers retry, so duplicates must not error`, d1.ms + d2.ms);

    // 3. Forged signatures are rejected.
    const forged = await post(sign(provider, secret + "_wrong", first.body, nowSec()), first.body);
    if (forged.status >= 200 && forged.status < 300)
      add(provider, "rejects forged signature", "fail",
        "HTTP 2xx: your server ACCEPTED an event signed with the wrong secret. Anyone could fake a payment. Make sure parseWebhook() runs before any fulfilment", forged.ms);
    else if (forged.status >= 500 || forged.status === 0)
      add(provider, "rejects forged signature", "fail",
        `HTTP ${forged.status || "no response"}: a bad signature crashed the handler. Catch InvalidSignatureError and return 401`, forged.ms);
    else add(provider, "rejects forged signature", "pass", `HTTP ${forged.status}`, forged.ms);

    // 4. Malformed JSON (validly signed) does not crash the server.
    const junk = "{ this is not json";
    const m = await post(sign(provider, secret, junk, nowSec()), junk);
    if (m.status >= 500 || m.status === 0)
      add(provider, "malformed body", "warn",
        `HTTP ${m.status || "no response"}: returns an error that providers will retry forever. Return 400 for unparseable bodies`, m.ms);
    else add(provider, "malformed body", "pass", `HTTP ${m.status}`, m.ms);

    // 5. Replay protection (schemes that sign a timestamp: Bachs, and Paystack's signing-secret header).
    if (provider === "bachs" || (provider === "paystack" && opts.paystackScheme === "signing-secret")) {
      const stale = await post(sign(provider, secret, first.body, nowSec() - 3600), first.body);
      if (stale.status >= 200 && stale.status < 300)
        add(provider, "replay protection", "warn", "an hour-old signed event was accepted; stale timestamps should be rejected", stale.ms);
      else add(provider, "replay protection", "pass", `HTTP ${stale.status}`, stale.ms);
    }
  }

  // 6. After all of the above, the server is still alive.
  const p0 = providers[0];
  const ev0 = sampleEvents(p0, uid + "z")[0];
  const alive = await post(sign(p0, opts.secrets[p0]!, ev0.body, nowSec()), ev0.body);
  const [aliveStatus, aliveDetail] = judgeAccepted(alive);
  add("all", "still responding after all tests", aliveStatus, aliveStatus === "pass" ? "server is healthy" : aliveDetail, alive.ms);

  // 7. Response time: providers give up on slow endpoints and retry.
  add("all", "response time", slowest > SLOW_MS ? "warn" : "pass",
    slowest > SLOW_MS
      ? `slowest response ${slowest} ms. Acknowledge with 200 quickly and do heavy work after responding`
      : `slowest response ${slowest} ms`, slowest);

  return results;
}
