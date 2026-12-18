import { formatAmount } from "../currency.js";
import { InvalidSignatureError, ProviderError } from "../errors.js";
import { providerRequest } from "../http.js";
import { noopLogger } from "../logger.js";
import { detectKeyMode, header, hmac, newReference, safeEqual } from "../util.js";
/**
 * Bachs (bachs.io). Differences from the other providers:
 * - amounts are decimal strings in major units ("2500.00")
 * - payments are looked up by charge id (`ch_...`), which arrives in webhooks as
 *   `data.charge_id`; use `event.providerPaymentId` when calling verify()
 * - webhooks sign `"{timestamp}.{rawBody}"` with HMAC-SHA256 (hex)
 */
export class Bachs {
    cfg;
    name = "bachs";
    mode;
    base;
    f;
    log;
    tolerance;
    now;
    constructor(cfg) {
        this.cfg = cfg;
        if (!cfg.secretKey)
            throw new Error("Bachs: secretKey is required");
        if (!cfg.webhookSecret)
            throw new Error("Bachs: webhookSecret is required");
        this.base =
            cfg.baseUrl ??
                (cfg.secretKey.startsWith("sk_sandbox_") ? "https://sandbox-api.bachs.io" : "https://api.bachs.io");
        this.f = cfg.fetch ?? fetch;
        this.tolerance = cfg.toleranceSeconds ?? 300;
        this.now = cfg.now ?? (() => Math.floor(Date.now() / 1000));
        this.log = (cfg.logger ?? noopLogger).child({ provider: this.name });
        this.mode = detectKeyMode(this.name, cfg.secretKey);
        this.log.info("provider.configured", { mode: this.mode, baseUrl: this.base });
    }
    call(op, path, body) {
        return providerRequest({
            provider: this.name, op, baseUrl: this.base, path,
            method: body === undefined ? "GET" : "POST", body,
            headers: { Authorization: `Bearer ${this.cfg.secretKey}`, "Content-Type": "application/json", Accept: "application/json" },
            fetch: this.f, logger: this.log,
        });
    }
    async initialize(p) {
        if (!p.callbackUrl)
            throw new Error("Bachs: callbackUrl (success_url) is required");
        const reference = p.reference ?? newReference();
        if (reference.length > 128)
            throw new RangeError("Bachs: reference must be at most 128 characters");
        const body = await this.call("checkout.create", "/v1/checkout-sessions", {
            pricing: { currency: (p.currency ?? "NGN").toUpperCase(), amount: formatAmount(p.amount, p.currency ?? "NGN") }, // decimal string at the currency's precision
            customer: { email: p.email, name: p.customerName, phone_number: p.phone },
            success_url: p.callbackUrl, // Bachs appends ?checkout_id=
            cancel_url: p.cancelUrl ?? p.callbackUrl,
            reference, // must be unique per organization
            metadata: p.metadata,
        });
        return { provider: this.name, reference, checkoutUrl: body.checkout_url };
    }
    /** `paymentId` is the charge id (`ch_...`), i.e. `PaymentEvent.providerPaymentId`. */
    async verify(paymentId) {
        if (!/^ch_/.test(paymentId)) {
            throw new ProviderError(this.name, "verify() needs the charge id (ch_...). Use event.providerPaymentId from the webhook; references and checkout ids are not supported.");
        }
        const d = await this.call("payment.retrieve", `/v1/payments/${encodeURIComponent(paymentId)}`);
        const s = String(d.status).toLowerCase();
        const status = s === "succeeded" || s === "accepted" || s === "overpaid" ? "success"
            : s === "failed" || s === "expired" || s === "cancelled" ? "failed"
                : s === "underpaid" ? "underpaid"
                    : s === "refunded" || s === "partially_refunded" || s === "auto_refunded" ? "refunded"
                        : "pending";
        return {
            provider: this.name,
            reference: d.reference ?? d.checkout_id ?? paymentId,
            status,
            amount: parseFloat(d.amount_paid ?? d.amount),
            currency: d.currency,
            paidAt: d.completed_at ?? undefined,
            raw: d,
        };
    }
    parseWebhook(rawBody, headers) {
        const v2 = header(headers, "x-bachs-signature-v2");
        let ts;
        let ok = false;
        if (v2) {
            // "t=<unix>,v1=<hex>[,v1=<hex>]": more than one v1 can appear during secret rotation.
            const parts = v2.split(",").map((x) => x.trim());
            ts = parts.find((x) => x.startsWith("t="))?.slice(2);
            const sigs = parts.filter((x) => x.startsWith("v1=")).map((x) => x.slice(3));
            if (ts) {
                const expected = hmac("sha256", this.cfg.webhookSecret, `${ts}.${rawBody.toString()}`, "hex");
                ok = sigs.some((s) => safeEqual(s, expected));
            }
        }
        else {
            ts = header(headers, "x-bachs-timestamp");
            const sig = header(headers, "x-bachs-signature");
            if (ts && sig) {
                ok = safeEqual(sig, hmac("sha256", this.cfg.webhookSecret, `${ts}.${rawBody.toString()}`, "hex"));
            }
        }
        // Reject replays: timestamp must be within tolerance of now.
        const tsNum = Number(ts);
        if (!ok || !Number.isFinite(tsNum) || Math.abs(this.now() - tsNum) > this.tolerance) {
            throw new InvalidSignatureError(this.name);
        }
        const evt = JSON.parse(rawBody.toString());
        const d = evt.data ?? {};
        // checkout.completed is deliberately "other": collection.* is the money event, and
        // treating both as success would double-fulfil.
        const type = evt.type === "collection.succeeded" ? "payment.success"
            : evt.type === "collection.failed" ? "payment.failed"
                : evt.type === "collection.underpaid" ? "payment.underpaid"
                    : "other";
        return {
            provider: this.name, type,
            id: `bachs:${evt.id}`, // delivery is at-least-once; evt.id is the dedupe key
            reference: d.reference ?? d.checkout_id ?? "",
            providerPaymentId: d.charge_id ?? undefined,
            amount: d.amount !== undefined ? parseFloat(d.amount) : 0,
            currency: d.currency ?? "NGN",
            raw: evt,
        };
    }
}
