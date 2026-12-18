# Going to production

A checklist for moving from a sandbox test to real money. Run `tillkits doctor` against your staging server at the end.

## 1. Webhook signatures

| Provider | What to configure | Notes |
|---|---|---|
| Paystack | `webhookSecret: "whsec_..."` from Developers > API configuration | Verifies the current timestamped `Paystack-Signature` header. Without it the adapter falls back to the older `X-Paystack-Signature` header, which Paystack has deprecated. Test and live have **different** signing secrets. Once a signing secret is set, only the new header is accepted. |
| Flutterwave | `secretHash`, the value you set under Settings > Webhooks | Both `verif-hash` and `flutterwave-signature` are accepted. |
| Bachs | `webhookSecret` from Developer Portal > Webhooks | Timestamped; deliveries more than 5 minutes old are rejected. |

Every webhook route needs the **raw** body: `express.raw({ type: "*/*" })` before any JSON parser. If you forget, the logs say so (`webhook.body_not_raw`).

## 2. Remember processed events somewhere that survives restarts

The in-memory store forgets everything on restart, so a retried webhook could fulfil an order twice. Use one of:

```js
// Redis (node-redis v4/v5; for ioredis pass { flavor: "ioredis" })
import { createClient } from "redis";
const client = createClient({ url: process.env.REDIS_URL }); await client.connect();
const store = new RedisIdempotencyStore(client);

// Postgres (pg Pool)
import pg from "pg";
const store = new PostgresIdempotencyStore(new pg.Pool({ connectionString: process.env.DATABASE_URL }));
await store.init();               // creates the table once
// run store.purgeExpired() daily to clear old rows
```

A claim is a 5-minute **lease**. If your process crashes mid-handler, the lease expires and the provider's retry can take over instead of being ignored forever. Finished events are remembered for 7 days (`ttlSeconds` to change).

## 3. Reconcile, so a missed webhook does not mean a lost sale

Webhooks can fail to arrive (your server was down longer than the provider keeps retrying, a misconfigured URL). Run a reconciler that asks the provider about orders still pending:

```js
const reconciler = startReconciler({
  pay, store, logger, onPayment: fulfil,        // the SAME fulfil function your webhook uses
  getPending: async () => db.orders.pending().map(o => ({
    reference: o.reference, provider: o.provider, createdAt: o.createdAt, amount: o.amount, currency: o.currency,
  })),
  onFailed: async (order) => db.orders.markFailed(order.reference),
});
// on shutdown: reconciler.stop()
```

- It skips orders younger than 5 minutes so the webhook gets the first chance.
- Webhooks and reconciliation share one claim per payment, so a payment is fulfilled exactly once whichever finds it first.
- A payment found by reconciliation is logged at **warn** level (`reconcile.recovered_payment`): treat it as a sign your webhook setup needs attention.
- A paid order whose amount or currency does not match is **not** fulfilled (`reconcile.amount_mismatch`, error level).
- Bachs orders need the charge id (`ch_...`). Store `event.providerPaymentId` when it arrives, or they can only be completed by webhook.

## 4. Currencies

Amounts are always in **major units** in your code (naira, not kobo). The library converts using ISO 4217 precision and refuses amounts with too many decimals (10.555 NGN, 100.5 XOF).

- **Paystack:** NGN, GHS, ZAR, KES and USD are handled. Any other currency throws `UnverifiedCurrencyError` until you test it in Paystack's sandbox and pass `unverifiedCurrencies: "allow"`.
- **Flutterwave and Bachs:** send amounts in major units at the currency's precision (Bachs as a decimal string). Confirm each currency is enabled on your account.
- Zero-decimal currencies (XOF, XAF, UGX, RWF, ...) and three-decimal ones (TND, ...) follow ISO 4217.

## 5. Optional: restrict webhook source addresses

Signatures are the real protection. An allow-list is an extra layer:

```js
expressWebhook({ pay, store, logger, onPayment, allowedIps: { paystack: PAYSTACK_WEBHOOK_IPS } })
```

- `PAYSTACK_WEBHOOK_IPS` holds the addresses in Paystack's webhook docs as of 2026-12-17. Providers can change them, so re-check before relying on it.
- Bachs does not publish source addresses, and I did not find a published list for Flutterwave. Use signatures for those.
- The address is Express's `req.ip`. Behind a proxy, load balancer or tunnel, set `app.set("trust proxy", <hops>)`; otherwise every request looks like it comes from the proxy and everything is rejected. A bare `X-Forwarded-For` header is never trusted on its own.

## 6. Keys and environments

- Use test/sandbox keys while developing and live keys in production. The library logs an **error** for test keys when `NODE_ENV=production` and a warning for live keys otherwise.
- Never log or commit keys. Logs redact them, but your `.env` is yours to protect.

## 7. Reading the logs

Every line has an event name. Search for these:

| Event | Meaning |
|---|---|
| `webhook.received` / `webhook.processed` | A delivery arrived / was handled. Same `deliveryId` ties each delivery's lines together. |
| `webhook.signature_invalid` | Wrong secret, a forged request, or the body was altered. |
| `webhook.source_ip_rejected` | Allow-list is on and the caller was not on it. |
| `webhook.duplicate` | Provider retried; handled once. Normal. |
| `webhook.failed` | Your handler threw or the payment was not final. We returned 500 so the provider retries. |
| `provider.error` | A provider API call failed (`retryable`, `requestId` included). |
| `reconcile.recovered_payment` | A webhook was missed. Investigate. |
| `reconcile.amount_mismatch`, `payment.amount_mismatch` | Paid, but not the expected amount. Needs a human. |
| `config.*` | Setup problems, each with a `hint`. |
    