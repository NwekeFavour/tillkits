import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHmac } from "node:crypto";
import { Paystack, Flutterwave, Bachs, createPayments, createLogger, detectProvider, expressWebhook, MemoryIdempotencyStore, InvalidSignatureError, runDoctor, signWebhook, } from "../src/index.js";
const WHSEC = "whsec_test_signing_secret";
const NOW = 1_800_000_000;
const body = JSON.stringify({ event: "charge.success", data: { id: 7, reference: "ord_1", amount: 250050, currency: "NGN" } });
const v1 = (t, b = body, secret = WHSEC, keyId = "whk_abc") => `t=${t},v1=${keyId}:${createHmac("sha512", secret).update(`${t}.${b}`).digest("hex")}`;
const mk = (extra = {}) => new Paystack({ secretKey: "sk_test_x", webhookSecret: WHSEC, now: () => NOW, ...extra });
test("paystack signing-secret scheme: valid, rotation, tamper, stale, wrong secret", () => {
    const ps = mk();
    const e = ps.parseWebhook(body, { "Paystack-Signature": v1(NOW) });
    assert.equal(e.type, "payment.success");
    assert.equal(e.amount, 2500.5);
    assert.equal(e.id, "paystack:charge.success:7");
    // two v1 values during rotation: one wrong, one right
    assert.equal(ps.parseWebhook(body, { "paystack-signature": `t=${NOW},v1=whk_old:${"0".repeat(128)},${v1(NOW).split(",")[1]}` }).reference, "ord_1");
    // Buffer body works the same as string
    assert.equal(ps.parseWebhook(Buffer.from(body), { "paystack-signature": v1(NOW) }).reference, "ord_1");
    assert.throws(() => ps.parseWebhook(body.replace("250050", "1"), { "paystack-signature": v1(NOW) }), InvalidSignatureError);
    assert.throws(() => ps.parseWebhook(body, { "paystack-signature": v1(NOW - 1000) }), InvalidSignatureError); // replay
    assert.throws(() => ps.parseWebhook(body, { "paystack-signature": v1(NOW, body, "whsec_other") }), InvalidSignatureError);
    assert.throws(() => ps.parseWebhook(body, {}), InvalidSignatureError);
});
test("paystack: with a signing secret configured the legacy header alone is rejected; without one it still works", () => {
    const legacy = { "x-paystack-signature": createHmac("sha512", "sk_test_x").update(body).digest("hex") };
    assert.throws(() => mk().parseWebhook(body, legacy), InvalidSignatureError);
    const noSecret = new Paystack({ secretKey: "sk_test_x" });
    assert.equal(noSecret.parseWebhook(body, legacy).reference, "ord_1");
});
test("paystack explains setup mistakes in the logs", () => {
    const lines = [];
    const logger = createLogger({ level: "debug", format: "json", sink: (l) => lines.push(l) });
    const noSecret = new Paystack({ secretKey: "sk_test_x", logger });
    assert.throws(() => noSecret.parseWebhook(body, { "paystack-signature": v1(NOW) }), InvalidSignatureError);
    assert.throws(() => mk({ logger }).parseWebhook(body, { "paystack-signature": v1(NOW, body, "whsec_wrong") }), InvalidSignatureError);
    assert.throws(() => mk({ logger }).parseWebhook(body, {}), InvalidSignatureError);
    const ev = lines.map((l) => JSON.parse(l).event);
    for (const n of ["webhook.signing_secret_not_configured", "webhook.signing_secret_mismatch", "webhook.signature_header_missing"])
        assert.ok(ev.includes(n), n);
    assert.ok(!lines.join("\n").includes(WHSEC));
});
test("detectProvider recognises the new Paystack header", () => {
    assert.equal(detectProvider({ "Paystack-Signature": "t=1,v1=a:b" }), "paystack");
});
test("signWebhook signing-secret output verifies; doctor passes end to end with the signing-secret scheme", async () => {
    const b2 = JSON.stringify({ event: "charge.success", data: { id: 1, reference: "ord_9", amount: 100, currency: "NGN" } });
    const hdr = signWebhook("paystack", WHSEC, b2, NOW, { paystackScheme: "signing-secret" });
    assert.equal(mk().parseWebhook(b2, hdr).reference, "ord_9");
    const pay = createPayments({
        paystack: new Paystack({ secretKey: "sk_test_x", webhookSecret: WHSEC }),
        flutterwave: new Flutterwave({ secretKey: "k", secretHash: "h" }),
        bachs: new Bachs({ secretKey: "sk_sandbox_x", webhookSecret: "w" }),
    });
    const handler = expressWebhook({ pay, store: new MemoryIdempotencyStore(), logger: createLogger({ level: "silent" }), onPayment: async () => { } });
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => { req.body = Buffer.concat(chunks); res.sendStatus = (s) => { res.statusCode = s; res.end(); }; handler(req, res); });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address();
    try {
        const results = await runDoctor({
            url: `http://127.0.0.1:${port}/webhooks`,
            secrets: { paystack: WHSEC },
            paystackScheme: "signing-secret",
        });
        const bad = results.filter((r) => r.status !== "pass");
        assert.deepEqual(bad, [], JSON.stringify(bad, null, 2));
        assert.ok(results.some((r) => r.provider === "paystack" && r.check === "replay protection"));
    }
    finally {
        await new Promise((r) => server.close(r));
    }
});
