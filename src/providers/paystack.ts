import { fromMinor, toMinor } from "../currency.js";
import { InvalidSignatureError, UnverifiedCurrencyError } from "../errors.js";
import { providerRequest } from "../http.js";
import { noopLogger, type Logger } from "../logger.js";
import type {
  FetchLike, Headers, InitializeParams, InitializeResult, PaymentEvent,
  PaymentProvider, PaymentStatus, VerifyResult,
} from "../types.js";
import { detectKeyMode, header, hmac, newReference, safeEqual, type KeyMode } from "../util.js";

export interface PaystackConfig {
  secretKey: string;
  /**
   * Webhook signing secret (`whsec_...`) from Developers > API configuration. When set, webhooks are verified
   * with the current `Paystack-Signature` header (timestamped). When omitted, the older `X-Paystack-Signature`
   * header (HMAC of the body with your secret key) is used. Paystack has deprecated that one.
   */
  webhookSecret?: string;
  /** What to do with currencies this library has not verified. Default "error". */
  unverifiedCurrencies?: "error" | "allow";
  /** Max clock skew for `Paystack-Signature` timestamps, in seconds. Default 300. */
  toleranceSeconds?: number;
  baseUrl?: string;
  fetch?: FetchLike;
  logger?: Logger;
  /** Injectable clock (unix seconds), for tests. */
  now?: () => number;
}

// Two-decimal currencies where "amount in the smallest unit = amount x 100" is certain.
const VERIFIED_CURRENCIES = new Set(["NGN", "GHS", "ZAR", "KES", "USD"]);

export class Paystack implements PaymentProvider {
  readonly name = "paystack";
  readonly mode: KeyMode;
  private readonly base: string;
  private readonly f: FetchLike;
  private readonly log: Logger;
  private readonly tolerance: number;
  private readonly now: () => number;

  constructor(private readonly cfg: PaystackConfig) {
    if (!cfg.secretKey) throw new Error("Paystack: secretKey is required");
    this.base = cfg.baseUrl ?? "https://api.paystack.co";
    this.f = cfg.fetch ?? fetch;
    this.tolerance = cfg.toleranceSeconds ?? 300;
    this.now = cfg.now ?? (() => Math.floor(Date.now() / 1000));
    this.log = (cfg.logger ?? noopLogger).child({ provider: this.name });
    this.mode = detectKeyMode(this.name, cfg.secretKey);
    this.log.info("provider.configured", {
      mode: this.mode, baseUrl: this.base,
      webhookScheme: cfg.webhookSecret ? "signing-secret" : "legacy-secret-key",
    });
  }

  private call<T>(op: string, path: string, body?: unknown): Promise<T> {
    return providerRequest<T>({
      provider: this.name, op, baseUrl: this.base, path,
      method: body === undefined ? "GET" : "POST", body,
      headers: { Authorization: `Bearer ${this.cfg.secretKey}`, "Content-Type": "application/json" },
      fetch: this.f, logger: this.log,
      businessError: (b) => (b?.status === false ? (b.message ?? "request failed") : undefined),
    });
  }

  async initialize(p: InitializeParams): Promise<InitializeResult> {
    const currency = (p.currency ?? "NGN").toUpperCase();
    if (!VERIFIED_CURRENCIES.has(currency)) {
      if (this.cfg.unverifiedCurrencies !== "allow") throw new UnverifiedCurrencyError(this.name, currency);
      this.log.warn("currency.unverified", {
        currency, hint: "Using standard ISO 4217 precision. Confirm in Paystack's sandbox that the amount is charged correctly.",
      });
    }
    const reference = p.reference ?? newReference();
    const body = await this.call<any>("transaction.initialize", "/transaction/initialize", {
      email: p.email,
      amount: toMinor(p.amount, currency), // Paystack wants the smallest unit (kobo for NGN)
      currency,
      reference,
      callback_url: p.callbackUrl,
      metadata: { ...p.metadata, customer_name: p.customerName, phone: p.phone },
    });
    return { provider: this.name, reference: body.data.reference ?? reference, checkoutUrl: body.data.authorization_url };
  }

  async verify(reference: string): Promise<VerifyResult> {
    const body = await this.call<any>("transaction.verify", `/transaction/verify/${encodeURIComponent(reference)}`);
    const d = body.data;
    const status: PaymentStatus =
      d.status === "success" ? "success"
      : d.status === "abandoned" ? "abandoned"
      : d.status === "failed" ? "failed"
      : "pending";
    return {
      provider: this.name, reference: d.reference, status,
      amount: fromMinor(d.amount, d.currency ?? "NGN"), currency: d.currency, paidAt: d.paid_at ?? undefined, raw: body,
    };
  }

  /** `Paystack-Signature: t=<unix>,v1=<key id>:<hex>`; HMAC-SHA512 of `t + "." + rawBody` keyed with the whole signing secret. */
  private verifySigningSecret(sigHeader: string, rawBody: string | Buffer): boolean {
    const parts = sigHeader.split(",").map((x) => x.trim());
    const t = parts.find((x) => x.startsWith("t="))?.slice(2);
    const tNum = Number(t);
    if (!t || !Number.isFinite(tNum) || Math.abs(this.now() - tNum) > this.tolerance) return false;
    const signed = Buffer.concat([Buffer.from(`${t}.`), Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody)]);
    const expected = hmac("sha512", this.cfg.webhookSecret!, signed, "hex");
    // Each v1 is "<key id>:<signature>"; two can be present while a secret is being rotated.
    return parts
      .filter((x) => x.startsWith("v1="))
      .map((x) => x.slice(3))
      .map((v) => (v.includes(":") ? v.slice(v.indexOf(":") + 1) : v))
      .some((sig) => safeEqual(sig, expected));
  }

  parseWebhook(rawBody: string | Buffer, headers: Headers): PaymentEvent {
    const v1 = header(headers, "paystack-signature");
    const legacy = header(headers, "x-paystack-signature");
    let ok = false;

    if (this.cfg.webhookSecret) {
      // Strict: once a signing secret is configured, only the timestamped header is accepted.
      ok = !!v1 && this.verifySigningSecret(v1, rawBody);
      if (!ok && !v1) {
        this.log.warn("webhook.signature_header_missing", {
          hint: "A webhook signing secret is configured but this request has no Paystack-Signature header.",
        });
      } else if (!ok) {
        this.log.warn("webhook.signing_secret_mismatch", {
          hint: "Paystack signs test and live webhooks with different signing secrets. Check you copied the right one (whole value, including whsec_).",
        });
      }
    } else {
      ok = !!legacy && safeEqual(legacy, hmac("sha512", this.cfg.secretKey, rawBody, "hex"));
      if (!ok && v1 && !legacy) {
        this.log.warn("webhook.signing_secret_not_configured", {
          hint: "Paystack sent Paystack-Signature. Set webhookSecret (the whsec_ value from Developers > API configuration).",
        });
      }
    }
    if (!ok) throw new InvalidSignatureError(this.name);

    const evt = JSON.parse(rawBody.toString());
    const d = evt.data ?? {};
    const currency = d.currency ?? "NGN";
    const type =
      evt.event === "charge.success" ? "payment.success"
      : evt.event === "charge.failed" ? "payment.failed"
      : evt.event === "refund.processed" ? "refund.processed"
      : "other";
    return {
      provider: this.name, type,
      id: `paystack:${evt.event}:${d.id ?? d.reference}`,
      reference: d.reference ?? d.transaction_reference ?? "",
      amount: typeof d.amount === "number" ? fromMinor(d.amount, currency) : 0,
      currency,
      raw: evt,
    };
  }
}
