// Sandbox test app: start a payment with any configured provider, and receive
// every provider's webhook on ONE url (/webhooks).
//
// Run from this folder:  npm install && cp .env.example .env && npm start
// (build the library first from the project root: npm run build)

import express from "express";
import {
  createPayments, Paystack, Flutterwave, Bachs,
  expressWebhook, startReconciler, MemoryIdempotencyStore, RedisIdempotencyStore, PostgresIdempotencyStore,
  PAYSTACK_WEBHOOK_IPS, loggerFromEnv, newReference, maskEmail,
} from "../../dist/src/index.js"; // after publishing, change this to: from "tillkits"

const env = process.env;
const PORT = env.PORT ?? 3000;
const BASE_URL = (env.BASE_URL ?? `http://localhost:${PORT}`).replace(/\/$/, "");
const CURRENCIES = ["NGN", "GHS", "KES", "ZAR", "USD"]; // each must be enabled on your provider account

// LOG_LEVEL=debug|info|warn|error  LOG_FORMAT=json|pretty. Secrets, emails and phones are redacted automatically.
const log = loggerFromEnv(env, { service: "checkout-example" });

// ---- 1. Configuration, with clear errors for anything missing ----
const providers = {};
const need = (provider, names) => {
  const present = names.filter((n) => env[n]);
  if (present.length === 0) return false; // not configured: skip silently
  if (present.length < names.length) {
    log.error("config.incomplete", { provider, missing: names.filter((n) => !env[n]), hint: `Set all of: ${names.join(", ")}` });
    return false;
  }
  return true;
};
if (need("paystack", ["PAYSTACK_SECRET_KEY"]))
  providers.paystack = new Paystack({
    secretKey: env.PAYSTACK_SECRET_KEY,
    webhookSecret: env.PAYSTACK_WEBHOOK_SECRET, // whsec_... (recommended). Without it the older signature header is used.
    logger: log,
  });
if (need("flutterwave", ["FLW_SECRET_KEY", "FLW_SECRET_HASH"]))
  providers.flutterwave = new Flutterwave({ secretKey: env.FLW_SECRET_KEY, secretHash: env.FLW_SECRET_HASH, logger: log });
if (need("bachs", ["BACHS_API_KEY", "BACHS_WEBHOOK_SECRET"]))
  providers.bachs = new Bachs({ secretKey: env.BACHS_API_KEY, webhookSecret: env.BACHS_WEBHOOK_SECRET, logger: log });

if (Object.keys(providers).length === 0) {
  log.error("config.no_providers", {
    hint: "Copy .env.example to .env and fill in at least one provider.",
    expected: ["PAYSTACK_SECRET_KEY", "FLW_SECRET_KEY + FLW_SECRET_HASH", "BACHS_API_KEY + BACHS_WEBHOOK_SECRET"],
  });
  process.exit(1);
}

const pay = createPayments(providers, { logger: log }); // also warns about test/live key mix-ups

// ---- 2. De-duplication store: memory for a quick test, Redis or Postgres for anything real ----
async function makeStore() {
  if (env.REDIS_URL) {
    const { createClient } = await import("redis"); // npm i redis
    const client = createClient({ url: env.REDIS_URL });
    client.on("error", (err) => log.error("store.redis_error", { error: err }));
    await client.connect();
    log.info("store.ready", { kind: "redis" });
    return new RedisIdempotencyStore(client);
  }
  if (env.DATABASE_URL) {
    const { default: pg } = await import("pg"); // npm i pg
    const store = new PostgresIdempotencyStore(new pg.Pool({ connectionString: env.DATABASE_URL }));
    await store.init();
    log.info("store.ready", { kind: "postgres" });
    return store;
  }
  log.warn("config.memory_store", { hint: "Processed events are remembered in memory only and forgotten on restart. Set REDIS_URL or DATABASE_URL for anything beyond testing." });
  return new MemoryIdempotencyStore();
}
const store = await makeStore();

const orders = new Map(); // reference -> { amount, currency, provider, status, createdAt }

// One fulfilment function shared by webhooks and reconciliation. A payment is fulfilled once, whichever finds it first.
async function fulfil(event, { verified }) {
  const order = orders.get(event.reference);
  if (!order) {
    // Permanent problem: retrying will not help. Log loudly and acknowledge.
    log.error("order.not_found", { reference: event.reference, provider: event.provider, amount: verified.amount, currency: verified.currency });
    return;
  }
  if (verified.amount < order.amount || verified.currency !== order.currency) {
    // Permanent problem needing a human: do not fulfil, do not retry.
    order.status = "needs_review";
    log.error("payment.amount_mismatch", {
      reference: event.reference, provider: event.provider,
      expected: `${order.amount} ${order.currency}`, received: `${verified.amount} ${verified.currency}`,
    });
    return;
  }
  order.status = "paid"; // throw here instead (e.g. database down) to make the provider retry
  log.info("order.paid", { reference: event.reference, provider: event.provider, amount: verified.amount, currency: verified.currency });
}

const app = express();
// Behind a proxy or tunnel (ngrok, a load balancer)? Set TRUST_PROXY=1 so req.ip is the real caller, not the proxy.
if (env.TRUST_PROXY) app.set("trust proxy", Number(env.TRUST_PROXY) || env.TRUST_PROXY);

// ---- 3. The webhook route: one line does verify, de-duplicate, confirm with provider, log ----
// It needs the RAW body, so it is registered before any body parser.
app.post(
  "/webhooks",
  express.raw({ type: "*/*" }),
  expressWebhook({
    pay, store, logger: log,
    // Optional extra layer: only accept Paystack webhooks from Paystack's published addresses.
    allowedIps: env.PAYSTACK_IP_ALLOWLIST === "true" ? { paystack: PAYSTACK_WEBHOOK_IPS } : undefined,
    onPayment: fulfil,
  }),
);

// ---- 4. Reconciliation: catch payments whose webhook never arrived ----
const reconciler = startReconciler({
  pay, store, logger: log, onPayment: fulfil,
  intervalMs: Number(env.RECONCILE_INTERVAL_SECONDS ?? 60) * 1000,
  minAgeMs: Number(env.RECONCILE_MIN_AGE_SECONDS ?? 300) * 1000, // give the webhook 5 minutes first
  getPending: async () =>
    [...orders.entries()]
      .filter(([, o]) => o.status === "pending")
      .map(([reference, o]) => ({ reference, provider: o.provider, createdAt: o.createdAt, amount: o.amount, currency: o.currency })),
  onFailed: async (order) => {
    const o = orders.get(order.reference);
    if (o) o.status = "failed";
    log.info("order.failed", { reference: order.reference, provider: order.provider });
  },
});

// ---- 5. Everything else can use normal body parsing ----
app.use(express.urlencoded({ extended: false }));

app.get("/healthz", (_req, res) => res.json({ ok: true, providers: pay.names(), modes: pay.modes() }));

app.get("/", (_req, res) => {
  const buttons = pay.names().map((n) => `<button name="provider" value="${n}">Pay with ${n}</button>`).join(" ");
  const options = CURRENCIES.map((c) => `<option>${c}</option>`).join("");
  res.send(`<h1>Sandbox checkout</h1>
    <form method="post" action="/pay">
      <p><label>Email <input name="email" type="email" value="test@example.com" required></label></p>
      <p><label>Amount <input name="amount" type="number" min="1" step="0.01" value="1500" required></label>
         <select name="currency">${options}</select></p>
      <p>${buttons}</p>
    </form>
    <p>Webhook URL for every provider: <code>${BASE_URL}/webhooks</code></p>`);
});

app.post("/pay", async (req, res) => {
  const { provider: name, email } = req.body;
  const amount = Number(req.body.amount);
  const currency = String(req.body.currency ?? "NGN").toUpperCase();

  if (!pay.names().includes(name) || !(amount > 0) || !CURRENCIES.includes(currency) || !/^\S+@\S+\.\S+$/.test(email ?? "")) {
    log.warn("payment.invalid_request", { provider: name, amount: req.body.amount, currency, email });
    return res.status(400).send("Invalid provider, amount, currency or email.");
  }

  // Create the order BEFORE sending the customer to pay, so a fast webhook always finds it.
  const reference = newReference("ord");
  orders.set(reference, { amount, currency, provider: name, status: "pending", createdAt: Date.now() });
  try {
    const { checkoutUrl } = await pay.use(name).initialize({
      reference, amount, currency, email, callbackUrl: `${BASE_URL}/done`,
    });
    log.info("payment.initialized", { provider: name, reference, amount, currency, email: maskEmail(email) });
    res.redirect(checkoutUrl);
  } catch (err) {
    orders.delete(reference);
    // Bad amount precision (e.g. 10.555 NGN) is the caller's mistake; everything else is on our side.
    const clientError = err instanceof RangeError;
    log[clientError ? "warn" : "error"]("payment.initialize_failed", {
      provider: name, reference, amount, currency,
      error: err.message, status: err.status, retryable: err.retryable, providerRequestId: err.requestId,
    });
    res.status(clientError ? 400 : 502).send(clientError ? err.message : "We could not start the payment. Please try again.");
  }
});

app.get("/done", (_req, res) => {
  // The redirect is NOT proof of payment. Fulfilment happens in /webhooks (or reconciliation as a backstop).
  res.send(`<h1>Thanks!</h1><p>We'll confirm your payment shortly.</p>
    <p><a href="/orders">See order status</a></p>`);
});

app.get("/orders", (_req, res) => res.json(Object.fromEntries(orders)));

const server = app.listen(PORT, () => {
  log.info("server.listening", { port: Number(PORT), baseUrl: BASE_URL, providers: pay.names(), webhookUrl: `${BASE_URL}/webhooks` });
  if (/localhost|127\.0\.0\.1/.test(BASE_URL))
    log.warn("config.base_url_not_public", { hint: "Providers cannot reach localhost. Use a tunnel (ngrok, cloudflared) and set BASE_URL to its https URL." });
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    log.info("server.shutting_down", { signal: sig });
    reconciler.stop();
    server.close(() => process.exit(0));
  });
}
