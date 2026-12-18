import { test } from "node:test";
import assert from "node:assert/strict";
import { currencyExponent, toMinor, fromMinor, formatAmount, Paystack, Flutterwave, Bachs, UnverifiedCurrencyError, createLogger, toKobo, } from "../src/index.js";
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
test("currency exponents follow ISO 4217", () => {
    for (const c of ["NGN", "GHS", "KES", "ZAR", "USD", "TZS", "EGP"])
        assert.equal(currencyExponent(c), 2, c);
    for (const c of ["XOF", "XAF", "UGX", "RWF", "GNF"])
        assert.equal(currencyExponent(c), 0, c);
    assert.equal(currencyExponent("tnd"), 3);
});
test("toMinor / fromMinor / formatAmount handle precision and reject excess decimals", () => {
    assert.equal(toMinor(19.99, "NGN"), 1999);
    assert.equal(toMinor(1500, "XOF"), 1500);
    assert.equal(toMinor(1.234, "TND"), 1234);
    assert.equal(fromMinor(250050, "NGN"), 2500.5);
    assert.equal(formatAmount(2500, "NGN"), "2500.00");
    assert.equal(formatAmount(1500, "UGX"), "1500");
    assert.throws(() => toMinor(10.555, "NGN"), /at most 2 decimal/);
    assert.throws(() => toMinor(100.5, "XOF"), /at most 0 decimal/);
    assert.throws(() => toMinor(-1, "NGN"));
    assert.throws(() => toKobo(10.555));
});
test("paystack refuses unverified currencies unless opted in, and then logs a warning", async () => {
    let sent;
    const lines = [];
    const logger = createLogger({ level: "debug", format: "json", sink: (l) => lines.push(l) });
    const fetch = (async (_u, init) => { sent = JSON.parse(init.body); return json({ status: true, data: { authorization_url: "https://c", reference: sent.reference } }); });
    const strict = new Paystack({ secretKey: "sk_test_x", fetch });
    await assert.rejects(strict.initialize({ amount: 1500, currency: "XOF", email: "a@b.ng", reference: "r" }), UnverifiedCurrencyError);
    const open = new Paystack({ secretKey: "sk_test_x", fetch, logger, unverifiedCurrencies: "allow" });
    await open.initialize({ amount: 1500, currency: "xof", email: "a@b.ng", reference: "r" });
    assert.equal(sent.amount, 1500); // zero-decimal: not multiplied by 100
    assert.equal(sent.currency, "XOF");
    assert.ok(lines.some((l) => JSON.parse(l).event === "currency.unverified"));
    const ok = new Paystack({ secretKey: "sk_test_x", fetch });
    await ok.initialize({ amount: 20.5, currency: "ghs", email: "a@b.ng", reference: "r2" });
    assert.equal(sent.amount, 2050);
});
test("bachs sends an amount string at the currency's precision; flutterwave rejects excess decimals", async () => {
    let bsent;
    const bachs = new Bachs({ secretKey: "sk_sandbox_x", webhookSecret: "w",
        fetch: (async (_u, init) => { bsent = JSON.parse(init.body); return json({ checkout_id: "chk_1", checkout_url: "https://c" }); }) });
    await bachs.initialize({ amount: 1500, currency: "XOF", email: "a@b.ng", callbackUrl: "https://app/done" });
    assert.equal(bsent.pricing.amount, "1500");
    await bachs.initialize({ amount: 1500, email: "a@b.ng", callbackUrl: "https://app/done" });
    assert.equal(bsent.pricing.amount, "1500.00");
    const flw = new Flutterwave({ secretKey: "k", secretHash: "h", fetch: (async () => json({ status: "success", data: { link: "https://l" } })) });
    await assert.rejects(flw.initialize({ amount: 100.5, currency: "UGX", email: "a@b.ng", callbackUrl: "https://x" }), /at most 0 decimal/);
    await flw.initialize({ amount: 100, currency: "UGX", email: "a@b.ng", callbackUrl: "https://x" });
});
