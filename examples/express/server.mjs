// Sandbox test app: start a payment with any configured provider, and receive
// every provider's webhook on ONE url (/webhooks).
//
// Run from this folder:  npm install && cp .env.example .env && npm start
// (build the library first from the project root: npm run build)

import express from "express";
import {
  createPayments, Paystack, Flutterwave, Bachs,
  expressWebhook, MemoryIdempotencyStore, loggerFromEnv, newReference, maskEmail,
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
  providers.paystack = new Paystack({ secretKey: env.PAYSTACK_SECRET_KEY, logger: log });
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
const store = new MemoryIdempotencyStore(); // use Redis/Postgres in production
const orders = new Map(); // reference -> { amount, currency, provider, status }

const app = express();

// ---- 2. The webhook route: one line does verify, de-duplicate, confirm with provider, log ----
// It needs the RAW body, so it is registered before any body parser.
app.post(
  "/webhooks",
  express.raw({ type: "*/*" }),
  expressWebhook({
    pay, store, logger: log,
    onPayment: async (event, { verified }) => {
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
    },
  }),
);

// ---- 3. Everything else can use normal body parsing ----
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
  orders.set(reference, { amount, currency, provider: name, status: "pending" });
  try {
    const { checkoutUrl } = await pay.use(name).initialize({
      reference, amount, currency, email, callbackUrl: `${BASE_URL}/done`,
    });
    log.info("payment.initialized", { provider: name, reference, amount, currency, email: maskEmail(email) });
    res.redirect(checkoutUrl);
  } catch (err) {
    orders.delete(reference);
    log.error("payment.initialize_failed", {
      provider: name, reference, amount, currency,
      error: err.message, status: err.status, retryable: err.retryable, providerRequestId: err.requestId,
    });
    res.status(502).send("We could not start the payment. Please try again.");
  }
});

app.get("/done", (_req, res) => {
  // The redirect is NOT proof of payment. Fulfilment happens in /webhooks.
  res.send(`<h1>Thanks!</h1><p>We'll confirm your payment shortly.</p>
    <p><a href="/orders">See order status</a></p>`);
});

app.get("/orders", (_req, res) => res.json(Object.fromEntries(orders)));

app.listen(PORT, () => {
  log.info("server.listening", { port: Number(PORT), baseUrl: BASE_URL, providers: pay.names(), webhookUrl: `${BASE_URL}/webhooks` });
  if (/localhost|127\.0\.0\.1/.test(BASE_URL))
    log.warn("config.base_url_not_public", { hint: "Providers cannot reach localhost. Use a tunnel (ngrok, cloudflared) and set BASE_URL to its https URL." });
});
