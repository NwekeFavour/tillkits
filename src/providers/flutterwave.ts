import { assertPrecision } from "../currency.js";
import { InvalidSignatureError } from "../errors.js";
import { providerRequest } from "../http.js";
import { noopLogger, type Logger } from "../logger.js";
import type {
  FetchLike, Headers, InitializeParams, InitializeResult, PaymentEvent,
  PaymentProvider, PaymentStatus, VerifyResult,
} from "../types.js";
import { detectKeyMode, header, hmac, newReference, safeEqual, type KeyMode } from "../util.js";

export interface FlutterwaveConfig {
  secretKey: string;
  /** The "secret hash" you set in the Flutterwave dashboard under Webhooks. */
  secretHash: string;
  baseUrl?: string;
  fetch?: FetchLike;
  logger?: Logger;
}

/** Flutterwave v3 API. Note: amounts are in naira (major units), not kobo. */
export class Flutterwave implements PaymentProvider {
  readonly name = "flutterwave";
  readonly mode: KeyMode;
  private readonly base: string;
  private readonly f: FetchLike;
  private readonly log: Logger;

  constructor(private readonly cfg: FlutterwaveConfig) {
    if (!cfg.secretKey) throw new Error("Flutterwave: secretKey is required");
    if (!cfg.secretHash) throw new Error("Flutterwave: secretHash is required for webhooks");
    this.base = cfg.baseUrl ?? "https://api.flutterwave.com/v3";
    this.f = cfg.fetch ?? fetch;
    this.log = (cfg.logger ?? noopLogger).child({ provider: this.name });
    this.mode = detectKeyMode(this.name, cfg.secretKey);
    this.log.info("provider.configured", { mode: this.mode, baseUrl: this.base });
  }

  private call<T>(op: string, path: string, body?: unknown): Promise<T> {
    return providerRequest<T>({
      provider: this.name, op, baseUrl: this.base, path,
      method: body === undefined ? "GET" : "POST", body,
      headers: { Authorization: `Bearer ${this.cfg.secretKey}`, "Content-Type": "application/json" },
      fetch: this.f, logger: this.log,
      businessError: (b) => (b?.status === "error" ? (b.message ?? "request failed") : undefined),
    });
  }

  async initialize(p: InitializeParams): Promise<InitializeResult> {
    if (!p.callbackUrl) throw new Error("Flutterwave: callbackUrl (redirect_url) is required");
    const reference = p.reference ?? newReference();
    const currency = (p.currency ?? "NGN").toUpperCase();
    assertPrecision(p.amount, currency); // e.g. no decimals for XOF/UGX/RWF
    const body = await this.call<any>("payments.initialize", "/payments", {
      tx_ref: reference,
      amount: p.amount, // major units
      currency,
      redirect_url: p.callbackUrl,
      customer: { email: p.email, name: p.customerName, phonenumber: p.phone },
      meta: p.metadata,
    });
    return { provider: this.name, reference, checkoutUrl: body.data.link };
  }

  async verify(reference: string): Promise<VerifyResult> {
    const body = await this.call<any>("transactions.verify", `/transactions/verify_by_reference?tx_ref=${encodeURIComponent(reference)}`);
    const d = body.data;
    const status: PaymentStatus =
      d.status === "successful" ? "success"
      : d.status === "failed" ? "failed"
      : "pending";
    return {
      provider: this.name, reference: d.tx_ref, status,
      amount: d.amount, currency: d.currency, paidAt: d.created_at, raw: body,
    };
  }

  parseWebhook(rawBody: string | Buffer, headers: Headers): PaymentEvent {
    const hmacSig = header(headers, "flutterwave-signature");
    const plainHash = header(headers, "verif-hash");
    // Newer signature: base64 HMAC-SHA256 of the raw body keyed by your secret hash.
    // Legacy: `verif-hash` header equals your secret hash verbatim.
    const ok = hmacSig
      ? safeEqual(hmacSig, hmac("sha256", this.cfg.secretHash, rawBody, "base64"))
      : !!plainHash && safeEqual(plainHash, this.cfg.secretHash);
    if (!ok) throw new InvalidSignatureError(this.name);

    const evt = JSON.parse(rawBody.toString());
    const d = evt.data ?? {};
    const type =
      evt.event === "charge.completed"
        ? d.status === "successful" ? "payment.success" : "payment.failed"
        : "other";
    return {
      provider: this.name, type,
      id: `flutterwave:${evt.event}:${d.id ?? d.tx_ref}`,
      reference: d.tx_ref ?? "",
      amount: typeof d.amount === "number" ? d.amount : 0,
      currency: d.currency ?? "NGN",
      raw: evt,
    };
  }
}
