import { randomUUID } from "node:crypto";
import { detectProvider } from "./detect.js";
import { InvalidSignatureError } from "./errors.js";
import { fulfilmentId, processOnce, type IdempotencyStore } from "./idempotency.js";
import { ipAllowed } from "./ip.js";
import { noopLogger, type Logger } from "./logger.js";
import { isTestEvent } from "./testing.js";
import type { Headers, PaymentEvent, PaymentProvider, VerifyResult } from "./types.js";

export interface PaymentRegistry {
  use(name: string): PaymentProvider;
  names(): string[];
}

export type WebhookOutcome =
  | "processed" | "duplicate" | "ignored" | "test"
  | "unknown_provider" | "unconfigured_provider" | "forbidden_ip" | "bad_signature" | "malformed" | "not_raw_body" | "failed";

export interface WebhookResult {
  /** HTTP status to send back to the provider. */
  status: number;
  outcome: WebhookOutcome;
  provider?: string;
  eventId?: string;
}

export interface HandleWebhookOptions {
  pay: PaymentRegistry;
  /** The RAW request body. A parsed-then-restringified body will fail signature checks. */
  rawBody: unknown;
  headers: Headers;
  store: IdempotencyStore;
  logger?: Logger;
  /** The caller's address. Logged always; checked only if `allowedIps` is set. Must come from a trusted source (see expressWebhook). */
  sourceIp?: string;
  /**
   * Optional extra layer on top of signatures: only accept a provider's webhooks from these addresses
   * (exact IPs or IPv4 CIDR). Example: `{ paystack: PAYSTACK_WEBHOOK_IPS }`. Providers can change their addresses.
   */
  allowedIps?: Record<string, readonly string[]>;
  /**
   * Called once per verified, de-duplicated successful payment, after the provider has confirmed it.
   * Throw to make the provider retry later (transient failures). Return normally to acknowledge,
   * including for permanent problems you have logged (unknown order, amount mismatch).
   */
  onPayment: (event: PaymentEvent, ctx: { verified: VerifyResult; provider: PaymentProvider }) => Promise<void>;
  /** Optional: failed, underpaid and refund events. Without it these are acknowledged and logged only. */
  onEvent?: (event: PaymentEvent) => Promise<void>;
  /** Ask the provider to confirm before calling onPayment. Default true. Leave on. */
  verifyWithProvider?: boolean;
}

const ms = (t0: number) => Math.round(performance.now() - t0);

/**
 * The whole webhook pipeline in one call: detect provider, check source address (optional), verify signature,
 * drop test events, de-duplicate, confirm with the provider, run your handler, and log every step with a
 * delivery id. Never throws; always returns the status to respond with.
 */
export async function handleWebhook(o: HandleWebhookOptions): Promise<WebhookResult> {
  const t0 = performance.now();
  const base = (o.logger ?? noopLogger).child({ deliveryId: randomUUID().slice(0, 8) });

  if (!Buffer.isBuffer(o.rawBody) && typeof o.rawBody !== "string") {
    base.error("webhook.body_not_raw", {
      sourceIp: o.sourceIp,
      receivedType: typeof o.rawBody,
      hint: "Register express.raw({ type: '*/*' }) on the webhook route, before any express.json() or body parser.",
    });
    return { status: 500, outcome: "not_raw_body" };
  }
  const raw = o.rawBody;
  const name = detectProvider(o.headers);
  base.info("webhook.received", { provider: name ?? "unknown", bytes: Buffer.byteLength(raw), sourceIp: o.sourceIp });

  if (!name) {
    base.warn("webhook.unknown_provider", {
      sourceIp: o.sourceIp,
      headerNames: Object.keys(o.headers).filter((h) => /signature|verif|bachs|paystack|flutterwave/i.test(h)),
      hint: "No known provider signature header. If this is a real provider, tell the library maintainers which header it sends.",
    });
    return { status: 400, outcome: "unknown_provider" };
  }
  if (!o.pay.names().includes(name)) {
    base.warn("webhook.provider_not_configured", {
      provider: name, sourceIp: o.sourceIp,
      hint: `Received a ${name} webhook but ${name} is not registered. Add its credentials, or remove this webhook URL from the provider dashboard.`,
    });
    return { status: 400, outcome: "unconfigured_provider", provider: name };
  }

  const allow = o.allowedIps?.[name];
  if (allow && !ipAllowed(o.sourceIp, allow)) {
    base.warn("webhook.source_ip_rejected", {
      provider: name, sourceIp: o.sourceIp ?? "unknown",
      hint: "Not in the allow-list. If this is a genuine delivery: the provider changed its addresses, or your proxy hides the client IP (set Express 'trust proxy' correctly).",
    });
    return { status: 403, outcome: "forbidden_ip", provider: name };
  }

  const provider = o.pay.use(name);
  let event: PaymentEvent;
  try {
    event = provider.parseWebhook(raw, o.headers);
  } catch (err) {
    if (err instanceof InvalidSignatureError) {
      base.warn("webhook.signature_invalid", {
        provider: name, sourceIp: o.sourceIp,
        hint: "Wrong webhook secret/hash in your config, a forged request, or the body was altered before verification.",
      });
      return { status: 401, outcome: "bad_signature", provider: name };
    }
    if (err instanceof SyntaxError) {
      base.warn("webhook.malformed_body", { provider: name, sourceIp: o.sourceIp, error: err.message });
      return { status: 400, outcome: "malformed", provider: name };
    }
    base.error("webhook.parse_failed", { provider: name, error: err });
    return { status: 500, outcome: "failed", provider: name };
  }

  const log = base.child({ provider: name, eventId: event.id, eventType: event.type, reference: event.reference });
  const done = (status: number, outcome: WebhookOutcome): WebhookResult => ({ status, outcome, provider: name, eventId: event.id });

  if (isTestEvent(event)) {
    log.info("webhook.test_event", { note: "synthetic event from `tillkits doctor`; acknowledged, nothing fulfilled" });
    return done(200, "test");
  }
  log.info("webhook.verified", { amount: event.amount, currency: event.currency });

  try {
    if (event.type !== "payment.success") {
      if (!o.onEvent) {
        log.info("webhook.ignored", { amount: event.amount, currency: event.currency, ms: ms(t0) });
        return done(200, "ignored");
      }
      const r = await processOnce(event, o.store, o.onEvent);
      log.info(r === "duplicate" ? "webhook.duplicate" : "webhook.processed", { ms: ms(t0) });
      return done(200, r);
    }

    let alreadyFulfilled = false;
    const r = await processOnce(event, o.store, async (e) => {
      let verified: VerifyResult;
      if (o.verifyWithProvider === false) {
        verified = { provider: e.provider, reference: e.reference, status: "success", amount: e.amount, currency: e.currency, raw: e.raw };
      } else {
        verified = await provider.verify(e.providerPaymentId ?? e.reference);
        log.info("payment.verified", { providerStatus: verified.status, amount: verified.amount, currency: verified.currency });
        if (verified.status !== "success") {
          throw new Error(`provider reports status "${verified.status}", not success yet`);
        }
      }
      const fulfil = () => o.onPayment(e, { verified, provider });
      if (!e.reference) {
        log.warn("webhook.missing_reference", { note: "no reference on a successful payment; cannot guard against double fulfilment" });
        return fulfil();
      }
      // Same claim the reconciler uses: a payment is fulfilled once, however it is discovered.
      const inner = await processOnce({ id: fulfilmentId(e.provider, e.reference) }, o.store, fulfil);
      alreadyFulfilled = inner === "duplicate";
    });

    if (r === "duplicate" || alreadyFulfilled) {
      log.info("webhook.duplicate", {
        note: alreadyFulfilled ? "payment already fulfilled (e.g. by reconciliation); acknowledged" : "already processed; acknowledged without running your handler",
        ms: ms(t0),
      });
      return done(200, "duplicate");
    }
    log.info("webhook.processed", { amount: event.amount, currency: event.currency, ms: ms(t0) });
    return done(200, "processed");
  } catch (err) {
    log.error("webhook.failed", {
      error: err, ms: ms(t0),
      outcome: "responding 500 so the provider retries; the event can be processed again",
    });
    return done(500, "failed");
  }
}

/**
 * Express/Connect-style adapter. Mount with express.raw() so req.body is a Buffer.
 * The source address is `req.ip`, which Express derives according to your `trust proxy` setting, so a client
 * cannot spoof it with an X-Forwarded-For header unless you have told Express to trust that proxy.
 */
export function expressWebhook(opts: Omit<HandleWebhookOptions, "rawBody" | "headers" | "sourceIp">) {
  return async (req: any, res: any): Promise<void> => {
    const sourceIp: string | undefined = req.ip ?? req.socket?.remoteAddress;
    const result = await handleWebhook({ ...opts, rawBody: req.body, headers: req.headers, sourceIp });
    res.sendStatus(result.status);
  };
}
