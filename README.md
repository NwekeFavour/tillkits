> [!NOTE]
> **Tillkits is in a testing phase.** The package is published under the `beta` tag, so for now install it with:
>
> ```bash
> npm install tillkits@beta
> ```
>
> Things may change before a stable release. See [Status](#status) for what has been tested, and please open an issue if something does not match.

# tillkits

**One payments interface for Paystack, Flutterwave and Bachs, with webhooks that are hard to get wrong.**

Start with one provider and add more as you grow, without rewriting your checkout. Tillkits gives your Node.js app one payments layer for Africa, so you can launch quickly, expand to new countries and currencies later, and avoid the usual ways of double-charging a customer or losing a sale. It is built for developers anywhere, including teams outside Africa selling to African customers.

- **One interface, many providers.** `initialize()` and `verify()` behave the same across providers. Switching is one word.
- **A webhook route in one line.** Signature checking, de-duplication, confirmation with the provider and the right HTTP status, handled for you.
- **Logs you can debug from.** Structured, with a delivery id on every webhook, and secrets, emails and phone numbers redacted by default.
- **A `doctor` command.** It sends signed test events to your server and tells you what is misconfigured, before a real customer finds out.
- **Safe by default.** Raw-body signature checks, replay protection, crash-safe de-duplication, and a reconciler for webhooks that never arrive.

```ts
app.post(
  "/webhooks",
  express.raw({ type: "*/*" }),                // the raw body, before any JSON parser
  expressWebhook({
    pay: payments, store, logger: log,
    onPayment: async (event, { verified }) => {
      await fulfillOrder(event.reference);     // runs once, after the provider has confirmed the payment
    },
  }),
);
```

## Status

| Provider | Status |
|---|---|
| Paystack | Tested end to end in the sandbox using the older `X-Paystack-Signature` header. The newer `Paystack-Signature` (signing secret) scheme is implemented from Paystack's docs and tested with generated signatures, but not yet confirmed against live deliveries.
| Flutterwave | Implemented from the v3 docs and tested against mocked responses. Not yet confirmed in the sandbox. |
| Bachs | Implemented from Bachs' docs and tested against mocked responses. Not yet confirmed in the sandbox. Payment lookup needs the charge id (see [Bachs](#bachs)). |

Please run `doctor` and one sandbox payment per provider before going live, and open an issue if something does not match.

## Install

Requires Node.js 20 or newer.

```bash
npm install tillkits@beta
```
Tillkits is in beta, so the `@beta` tag is needed for now. This will change once a stable version is published.

```ts
import { createPayments, Paystack } from "tillkits";
```

Repository examples import the local build output. Applications that install the package should import from `"tillkits"`.

## Quick start

```ts
import { createPayments, Paystack, Flutterwave, Bachs, createLogger } from "tillkits";

const logger = createLogger({ level: "info", format: "json", base: { service: "checkout" } });

const payments = createPayments(
  {
    paystack: new Paystack({
      secretKey: process.env.PAYSTACK_SECRET_KEY!,
      webhookSecret: process.env.PAYSTACK_WEBHOOK_SECRET, // whsec_..., recommended
      logger,
    }),
    flutterwave: new Flutterwave({
      secretKey: process.env.FLW_SECRET_KEY!,
      secretHash: process.env.FLW_SECRET_HASH!,
      logger,
    }),
    bachs: new Bachs({
      secretKey: process.env.BACHS_API_KEY!,
      webhookSecret: process.env.BACHS_WEBHOOK_SECRET!,
      logger,
    }),
  },
  { logger, env: process.env.NODE_ENV },
);

const result = await payments.use("paystack").initialize({
  amount: 2500,                       // major units: naira, not kobo
  currency: "NGN",
  email: "ada@example.ng",
  reference: "order_123",             // create your order BEFORE redirecting the customer
  callbackUrl: "https://app.example/done",
});

// redirect the customer to result.checkoutUrl
```

Register only the providers you have credentials for. Any object that implements `PaymentProvider` can be registered.

## Provider setup

### Paystack

```ts
new Paystack({
  secretKey: process.env.PAYSTACK_SECRET_KEY!,        // sk_test_... or sk_live_...
  webhookSecret: process.env.PAYSTACK_WEBHOOK_SECRET, // whsec_...
  // unverifiedCurrencies: "allow",
  // toleranceSeconds: 300,
  // baseUrl, logger, fetch
});
```

**Webhook signatures.** Paystack signs webhooks with a timestamped `Paystack-Signature` header, using a separate signing secret (`whsec_...`) from Developers > API configuration. Test and live have different signing secrets.

- With `webhookSecret` set, only that header is accepted, and timestamps more than `toleranceSeconds` (default 300) from now are rejected.
- Without it, the adapter falls back to the older `X-Paystack-Signature` header (an HMAC of the body with your secret key). Paystack has deprecated that header, so set `webhookSecret` for new integrations.

### Flutterwave

```ts
new Flutterwave({
  secretKey: process.env.FLW_SECRET_KEY!,
  secretHash: process.env.FLW_SECRET_HASH!,   // the secret hash you set in the dashboard
  // baseUrl, logger, fetch
});
```

Webhook verification accepts `flutterwave-signature` (base64 HMAC-SHA256 of the raw body, keyed by `secretHash`) or the legacy `verif-hash` header, whose value must equal `secretHash`. `callbackUrl` is required to initialize a payment.

### Bachs

```ts
new Bachs({
  secretKey: process.env.BACHS_API_KEY!,            // sk_sandbox_... or sk_live_...
  webhookSecret: process.env.BACHS_WEBHOOK_SECRET!, // from Developer Portal > Webhooks
  // toleranceSeconds: 300,
  // baseUrl, logger, fetch
});
```

The API base URL is chosen from the key prefix; use `baseUrl` to override it. `callbackUrl` is required, and `cancelUrl` defaults to it. Webhooks use timestamped HMAC-SHA256 signatures and are rejected if the timestamp is outside the tolerance (5 minutes by default).

**Bachs `verify()` takes the charge id (`ch_...`)**, which arrives on webhook events as `event.providerPaymentId`. References and checkout ids are not supported. Store the charge id when the webhook arrives if you want reconciliation to cover Bachs orders.

### The provider registry

```ts
payments.names();          // ["paystack", "flutterwave", "bachs"]
payments.modes();          // { paystack: "test" | "live" | "unknown", ... } (guessed from the key prefix)
payments.use("paystack");
```

With a logger, the registry logs an error for test or sandbox keys when `NODE_ENV=production`, and a warning for live keys outside production.

## Amounts and currencies

Amounts in your code are always **major units** (naira, cedis, shillings), never kobo or cents. Adapters convert where a provider needs it, using ISO 4217 precision:

- Most currencies, including NGN, GHS, KES, ZAR and USD, have 2 decimals.
- XOF, XAF, UGX, RWF and GNF have none; TND has three.
- An amount with too many decimals (10.555 NGN, 100.5 XOF) throws a `RangeError` instead of being silently rounded.

| Provider | Amount handling |
|---|---|
| Paystack | Sent in the smallest unit. NGN, GHS, ZAR, KES and USD are verified. Any other currency throws `UnverifiedCurrencyError` until you test it in Paystack's sandbox and pass `unverifiedCurrencies: "allow"`. |
| Flutterwave | Sent in major units. Precision is checked first. |
| Bachs | Sent as a decimal string at the currency's precision (`"2500.00"`, `"1500"` for XOF). |

Confirm that each currency is enabled on your provider account.

```ts
import { toMinor, fromMinor, formatAmount, currencyExponent, toKobo, fromKobo } from "tillkits";

toMinor(19.99, "NGN");        // 1999
toMinor(1500, "XOF");         // 1500
fromMinor(1999, "NGN");       // 19.99
formatAmount(2500, "NGN");    // "2500.00"
toKobo(19.99);                // 1999 (NGN shortcut)
```

## Initialize and verify

`initialize(params)`:

| Field | Required | Description |
|---|---:|---|
| `amount` | yes | Positive amount in major units |
| `email` | yes | Customer email |
| `reference` | no | Your unique order reference; generated if omitted (Bachs: max 128 characters) |
| `currency` | no | Defaults to `NGN` |
| `callbackUrl` | provider-dependent | Redirect URL; required by Flutterwave and Bachs |
| `cancelUrl` | no | Bachs cancel URL; defaults to `callbackUrl` |
| `customerName`, `phone`, `metadata` | no | Passed to the provider |

It returns `{ provider, reference, checkoutUrl }`.

```ts
const v = await provider.verify("order_123");
// v.status: "success" | "failed" | "pending" | "abandoned" | "underpaid" | "refunded"
// v.amount (major units), v.currency, v.paidAt?
```

Failed provider calls throw `ProviderError`, which has `status`, `retryable` (true for network errors, 5xx and 429) and `requestId` (the provider's own id, useful for support). Safe requests (`verify`) are retried automatically; `initialize` is never retried automatically, so a retry cannot create a second payment.

## Webhooks

Signature checks need the **raw request body**. Parsing JSON and re-stringifying it changes the bytes and the signature fails.

### Express: one URL for every provider

```ts
import express from "express";
import { createPayments, expressWebhook, MemoryIdempotencyStore, loggerFromEnv } from "tillkits";

const app = express();
const log = loggerFromEnv(process.env, { service: "payments" });
const store = new MemoryIdempotencyStore();        // development only: see Idempotency
const payments = createPayments({ /* your providers */ }, { logger: log });

app.post(
  "/webhooks",
  express.raw({ type: "*/*" }),
  expressWebhook({
    pay: payments,
    store,
    logger: log,
    onPayment: async (event, { verified }) => {
      // Once per payment, after the provider has confirmed it.
      // Compare verified.amount and verified.currency with your stored order.
      await fulfillOrder(event.reference);
    },
    onEvent: async (event) => {
      // Optional: failed, underpaid and refund events.
    },
  }),
);

app.use(express.json()); // parsers come after the raw webhook route
```

The pipeline detects the provider from its signature header, verifies the signature, drops `doctor` test events, de-duplicates deliveries, confirms success with the provider, calls your handler, and replies with the right status. Point every provider's dashboard at the same URL.

For other frameworks use `handleWebhook({ rawBody, headers, pay, store, logger?, sourceIp?, allowedIps?, onPayment, onEvent?, verifyWithProvider? })`. It never throws and returns `{ status, outcome, provider?, eventId? }`.

### What your handler should do

- **Throw** for transient failures (database down). The claim is released and the provider retries.
- **Return normally** for permanent problems you have handled and logged: an unknown order, an amount mismatch. Retrying would not help.
- Compare `verified.amount` and `verified.currency` with your stored order. Never fulfil from the redirect alone.

### Status codes and outcomes

| Outcome | Status | Meaning |
|---|---:|---|
| `processed`, `duplicate`, `ignored`, `test` | 200 | Handled, already handled, not a payment event, or a `doctor` test event |
| `bad_signature` | 401 | Wrong secret, forged request, or the body was altered |
| `forbidden_ip` | 403 | An allow-list is configured and the caller is not on it |
| `unknown_provider`, `unconfigured_provider`, `malformed` | 400 | No known signature header, provider not registered, or unparseable body |
| `not_raw_body`, `failed` | 500 | A JSON parser ran before the route, or your handler threw (the provider will retry) |

### Optional: restrict source addresses

Signatures are the real protection. An allow-list is an extra layer:

```ts
import { PAYSTACK_WEBHOOK_IPS } from "tillkits";

expressWebhook({ pay: payments, store, onPayment, allowedIps: { paystack: PAYSTACK_WEBHOOK_IPS } });
```

`PAYSTACK_WEBHOOK_IPS` holds the addresses in Paystack's webhook docs as of 2026-12-17; providers can change them. Bachs does not publish source addresses, and no list is built in for Flutterwave. The address is Express's `req.ip`. Behind a proxy, load balancer or tunnel, set `app.set("trust proxy", <hops>)`, otherwise every request appears to come from the proxy. A bare `X-Forwarded-For` header is never trusted on its own.

## Idempotency

Providers retry webhooks, so the same payment can arrive several times. `IdempotencyStore.claim(key)` must be atomic.

| Store | Use for |
|---|---|
| `MemoryIdempotencyStore` | Tests and a single process. Forgets everything on restart. |
| `RedisIdempotencyStore` | Production. Works with node-redis and ioredis (`{ flavor: "ioredis" }`). |
| `PostgresIdempotencyStore` | Production. Works with a `pg` Pool. Call `init()` once; run `purgeExpired()` now and then. |

```ts
import { createClient } from "redis";
import { RedisIdempotencyStore } from "tillkits";

const client = createClient({ url: process.env.REDIS_URL });
await client.connect();
const store = new RedisIdempotencyStore(client);
```

```ts
import pg from "pg";
import { PostgresIdempotencyStore } from "tillkits";

const store = new PostgresIdempotencyStore(new pg.Pool({ connectionString: process.env.DATABASE_URL }));
await store.init();
```

A claim is a short **lease** (5 minutes by default, `leaseSeconds`). If your process crashes mid-handler, the lease expires and the provider's retry can take over instead of being ignored. Finished events are remembered for 7 days (`ttlSeconds`).

`processOnce(event, store, handler)` is the building block: it runs the handler at most once per event id and releases the claim if the handler throws.

## Reconciliation

Webhooks can fail to arrive: your server was down longer than the provider keeps retrying, or the URL was wrong. `startReconciler` asks providers about orders that are still pending, so a missed webhook does not mean a lost sale.

```ts
import { startReconciler } from "tillkits";

const reconciler = startReconciler({
  pay: payments,
  store,                                  // the SAME store the webhook handler uses
  logger: log,
  onPayment: fulfil,                      // the SAME function your webhook handler calls
  getPending: async () =>
    (await db.orders.pending()).map((o) => ({
      reference: o.reference, provider: o.provider, createdAt: o.createdAt,
      amount: o.amount, currency: o.currency,
      // providerPaymentId: o.chargeId,   // needed for Bachs
    })),
  onFailed: async (order) => db.orders.markFailed(order.reference),
  intervalMs: 60_000,
  minAgeMs: 5 * 60_000,                   // give the webhook five minutes first
});

// on shutdown
reconciler.stop();
```

- Webhooks and reconciliation share one claim per payment, so a payment is fulfilled once, whichever finds it first.
- A payment recovered here is logged as a warning (`reconcile.recovered_payment`). Treat it as a sign your webhook setup needs attention.
- A paid order whose amount or currency does not match is not fulfilled (`reconcile.amount_mismatch`).
- `reconcile({ ..., orders })` runs a single pass and returns a summary. `limit` (default 200) and `concurrency` (default 3) keep provider calls gentle.

## Logging

```ts
import { createLogger, loggerFromEnv } from "tillkits";

const log = createLogger({ level: "info", format: "json", base: { service: "checkout" } });
const envLog = loggerFromEnv(process.env, { service: "checkout" }); // LOG_LEVEL, LOG_FORMAT
```

`LOG_LEVEL` is `debug`, `info`, `warn`, `error` or `silent`. `LOG_FORMAT` is `json` (for log platforms) or `pretty` (for a terminal). To use your own logging library, pass a `sink`, or any object with `debug`, `info`, `warn`, `error` and `child`.

Every line has an event name and fields. A webhook's lines share a `deliveryId`:

```
INFO  webhook.received provider=paystack deliveryId=04674dda bytes=119 sourceIp=52.31.139.75
INFO  payment.verified provider=paystack deliveryId=04674dda reference=ord_1 providerStatus=success amount=1500 currency=NGN
INFO  webhook.processed provider=paystack deliveryId=04674dda reference=ord_1 ms=212
```

| Event | Meaning |
|---|---|
| `webhook.received`, `webhook.processed` | A delivery arrived and was handled |
| `webhook.duplicate` | The provider retried; handled once (normal) |
| `webhook.signature_invalid` | Wrong secret, forged request, or altered body |
| `webhook.source_ip_rejected` | Allow-list is on and the caller was not on it |
| `webhook.failed` | Your handler threw or the payment was not final; we returned 500 so the provider retries |
| `webhook.body_not_raw` | A body parser ran before the webhook route |
| `provider.response`, `provider.error` | A provider API call, with duration, status and the provider's `requestId` |
| `reconcile.recovered_payment` | A webhook was missed |
| `reconcile.amount_mismatch`, `payment.amount_mismatch` | Paid, but not the expected amount. Needs a person. |
| `config.*` | Setup problems, each with a `hint` |

**Redaction.** Logs never contain API keys, signatures, bearer tokens, raw request bodies, or card and ID numbers. Email and phone fields are masked, and keys and emails inside message text are replaced. `redact`, `maskEmail` and `maskPhone` are exported if you need them.

## Webhook doctor

`doctor` sends signed synthetic events to your webhook endpoint and reports what is wrong, with a fix for each problem. Run it against a development or sandbox server only.

```
paystack
  ✔ accepts charge.success
  ✔ accepts charge.failed
  ✔ duplicate delivery
  ✔ rejects forged signature
  ✔ malformed body
  ✔ replay protection
...
general
  ✔ still responding after all tests
  ✔ response time

25 passed, 0 warnings, 0 failed
```

It checks that every event type is accepted, duplicates are harmless, forged signatures are rejected, malformed bodies do not crash the server, stale timestamps are rejected (Bachs, and Paystack's signing-secret scheme), the server is still responding afterwards, and response time.

```ts
import { runDoctor } from "tillkits";

const results = await runDoctor({
  url: "https://your-tunnel.example/webhooks",
  paystackScheme: "signing-secret",       // or "legacy" to sign with your secret key
  secrets: {
    paystack: process.env.PAYSTACK_WEBHOOK_SECRET,
    flutterwave: process.env.FLW_SECRET_HASH,
    bachs: process.env.BACHS_WEBHOOK_SECRET,
  },
});
```

Or from the command line, after building:

```bash
node dist/src/cli/doctor.js doctor --url https://your-tunnel.example/webhooks
```

It reads `WEBHOOK_URL` (or `BASE_URL` plus `/webhooks`), `PAYSTACK_WEBHOOK_SECRET` (or `PAYSTACK_SECRET_KEY` for the legacy header), `FLW_SECRET_HASH` and `BACHS_WEBHOOK_SECRET` from the environment or `--env <path>`. Providers without a secret are skipped. The CLI is not yet declared as a package `bin`.

Test events use references that start with `tillkit_test_`. `isTestEvent(event)` identifies them, and `expressWebhook` already acknowledges them without calling your handler.

## Express example

The [Express example](examples/express/server.mjs) runs sandbox checkouts for whichever providers you configure and receives all webhooks on one `/webhooks` URL. It also shows Redis or Postgres de-duplication (from `REDIS_URL` or `DATABASE_URL`), the reconciler, the optional IP allow-list, and structured logging. It imports `../../dist/src/index.js`, so build the library first.

```bash
npm run build                      # from the repository root
cd examples/express
npm install
cp .env.example .env               # fill in at least one provider; set BASE_URL to a public HTTPS tunnel URL
npm start
```

Routes: `GET /healthz`, `GET /`, `POST /pay`, `GET /done`, `GET /orders`, `POST /webhooks`. Orders are kept in memory, so this is an example, not production code.

## Custom providers

```ts
import type { PaymentProvider } from "tillkits";

const custom = {
  name: "custom",
  mode: "test",
  async initialize(params) { /* start checkout; return { provider, reference, checkoutUrl } */ },
  async verify(reference) { /* return a normalized VerifyResult */ },
  parseWebhook(rawBody, headers) { /* verify the signature; return a normalized PaymentEvent */ },
} satisfies PaymentProvider;
```

See [src/types.ts](src/types.ts) for the normalized types and [src/providers](src/providers) for adapters to copy from.

## Before you go live

The full guide is in [docs/PRODUCTION.md](docs/PRODUCTION.md). The short version:

- Use sandbox keys while developing and live keys in production. Keep secrets out of source control.
- Set Paystack's `webhookSecret`. Use the right signing secret for test or live.
- Use HTTPS and a public webhook URL, and mount `express.raw` before any body parser.
- Store processed events in Redis or Postgres, not memory.
- Run the reconciler, and watch for `reconcile.recovered_payment`.
- Re-verify every success and compare amount and currency with your order.
- Create the order before sending the customer to pay.
- Run `doctor` against staging, then one sandbox payment per provider.

## Contributing

Contributions are welcome: bug reports, provider fixes, tests, docs and ideas. You do not need a finished implementation to start. Open an issue describing what you want to do.

```bash
npm ci
npm run build
npm test
```

Keep provider behaviour covered by focused tests, and run the full suite before opening a pull request. Good places to start:

- a new or improved provider adapter, especially confirming Flutterwave and Bachs against their sandboxes;
- webhook signature and replay hardening;
- more idempotency-store implementations;
- clearer error messages, examples and guides.

Never include API keys, webhook secrets or customer data in issues, pull requests, logs or test fixtures.