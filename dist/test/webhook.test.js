import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHmac } from "node:crypto";
import { Paystack, Flutterwave, Bachs, createPayments, createLogger, handleWebhook, expressWebhook, MemoryIdempotencyStore, runDoctor, } from "../src/index.js";
const SECRET = "sk_test_wh_secret";
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
function setup(verifyStatus = () => "success") {
    const lines = [];
    const logger = createLogger({ level: "debug", format: "json", sink: (l) => lines.push(l) });
    const pay = createPayments({
        paystack: new Paystack({
            secretKey: SECRET, logger,
            fetch: (async () => json({ status: true, data: { status: verifyStatus(), reference: "ord_1", amount: 150000, currency: "NGN" } })),
        }),
    }, { logger });
    const store = new MemoryIdempotencyStore();
    const paid = [];
    const base = { pay, store, logger, onPayment: async (e, ctx) => { paid.push({ e, ctx }); } };
    const events = () => lines.map((l) => JSON.parse(l));
    return { lines, events, base, paid, store, pay, logger };
}
const body = (event = "charge.success", ref = "ord_1", id = 5) => JSON.stringify({ event, data: { id, reference: ref, amount: 150000, currency: "NGN", customer: { email: "ada@example.com" } } });
const sig = (b) => ({ "x-paystack-signature": createHmac("sha512", SECRET).update(b).digest("hex") });
test("handleWebhook: processes once, acknowledges duplicates, logs each step", async () => {
    const t = setup();
    const b = body();
    const r1 = await handleWebhook({ ...t.base, rawBody: Buffer.from(b), headers: sig(b), sourceIp: "52.1.2.3" });
    const r2 = await handleWebhook({ ...t.base, rawBody: Buffer.from(b), headers: sig(b) });
    assert.deepEqual([r1.status, r1.outcome, r2.status, r2.outcome], [200, "processed", 200, "duplicate"]);
    assert.equal(t.paid.length, 1);
    assert.equal(t.paid[0].ctx.verified.amount, 1500);
    const names = t.events().map((e) => e.event);
    for (const n of ["webhook.received", "webhook.verified", "payment.verified", "webhook.processed", "webhook.duplicate"])
        assert.ok(names.includes(n), `missing log ${n}`);
    const processed = t.events().find((e) => e.event === "webhook.processed");
    assert.equal(processed.provider, "paystack");
    assert.equal(processed.reference, "ord_1");
    assert.ok(processed.deliveryId && typeof processed.ms === "number");
    // raw body, signature and customer email must not be logged
    const all = t.lines.join("\n");
    assert.ok(!all.includes(SECRET) && !all.includes("ada@example.com") && !all.includes(sig(b)["x-paystack-signature"]));
});
test("handleWebhook: bad signature 401, malformed 400, unknown/unconfigured provider 400", async () => {
    const t = setup();
    const b = body();
    const bad = await handleWebhook({ ...t.base, rawBody: Buffer.from(b), headers: { "x-paystack-signature": "nope" } });
    assert.deepEqual([bad.status, bad.outcome], [401, "bad_signature"]);
    assert.ok(t.events().some((e) => e.event === "webhook.signature_invalid" && /secret/i.test(e.hint)));
    const junk = "{ nope";
    const mal = await handleWebhook({ ...t.base, rawBody: Buffer.from(junk), headers: sig(junk) });
    assert.deepEqual([mal.status, mal.outcome], [400, "malformed"]);
    const unk = await handleWebhook({ ...t.base, rawBody: Buffer.from("{}"), headers: { "content-type": "application/json" } });
    assert.deepEqual([unk.status, unk.outcome], [400, "unknown_provider"]);
    const unc = await handleWebhook({ ...t.base, rawBody: Buffer.from("{}"), headers: { "verif-hash": "x" } });
    assert.deepEqual([unc.status, unc.outcome], [400, "unconfigured_provider"]);
    assert.equal(t.paid.length, 0);
});
test("handleWebhook: doctor test events are acknowledged and never fulfilled", async () => {
    const t = setup();
    const b = body("charge.success", "tillkit_test_abc");
    const r = await handleWebhook({ ...t.base, rawBody: Buffer.from(b), headers: sig(b) });
    assert.deepEqual([r.status, r.outcome], [200, "test"]);
    assert.equal(t.paid.length, 0);
});
test("handleWebhook: not-yet-paid and handler errors return 500 and the retry succeeds", async () => {
    let status = "pending";
    const t = setup(() => status);
    const b = body();
    const first = await handleWebhook({ ...t.base, rawBody: Buffer.from(b), headers: sig(b) });
    assert.deepEqual([first.status, first.outcome], [500, "failed"]);
    assert.ok(t.events().some((e) => e.event === "webhook.failed" && e.level === "error"));
    status = "success";
    const retry = await handleWebhook({ ...t.base, rawBody: Buffer.from(b), headers: sig(b) });
    assert.deepEqual([retry.status, retry.outcome], [200, "processed"]);
    assert.equal(t.paid.length, 1);
    const t2 = setup();
    let attempts = 0;
    const b2 = body("charge.success", "ord_2", 6);
    const flaky = { ...t2.base, onPayment: async () => { if (++attempts === 1)
            throw new Error("db down"); } };
    assert.equal((await handleWebhook({ ...flaky, rawBody: Buffer.from(b2), headers: sig(b2) })).status, 500);
    assert.equal((await handleWebhook({ ...flaky, rawBody: Buffer.from(b2), headers: sig(b2) })).status, 200);
});
test("handleWebhook: non-payment events are acknowledged; onEvent receives them once", async () => {
    const t = setup();
    const b = body("refund.processed", "ord_1", 9);
    const ignored = await handleWebhook({ ...t.base, rawBody: Buffer.from(b), headers: sig(b) });
    assert.deepEqual([ignored.status, ignored.outcome], [200, "ignored"]);
    const got = [];
    const onEvent = async (e) => { got.push(e.type); };
    await handleWebhook({ ...t.base, onEvent, rawBody: Buffer.from(b), headers: sig(b) });
    await handleWebhook({ ...t.base, onEvent, rawBody: Buffer.from(b), headers: sig(b) });
    assert.deepEqual(got, ["refund.processed"]);
});
test("handleWebhook: a parsed (non-raw) body is a clear developer error", async () => {
    const t = setup();
    const r = await handleWebhook({ ...t.base, rawBody: { event: "charge.success" }, headers: {} });
    assert.deepEqual([r.status, r.outcome], [500, "not_raw_body"]);
    assert.ok(t.events().some((e) => e.event === "webhook.body_not_raw" && /express\.raw/.test(e.hint)));
});
test("createPayments warns about test keys in production and live keys in development", () => {
    const lines = [];
    const logger = createLogger({ level: "debug", format: "json", sink: (l) => lines.push(l) });
    createPayments({ paystack: new Paystack({ secretKey: "sk_test_a" }) }, { logger, env: "production" });
    createPayments({ paystack: new Paystack({ secretKey: "sk_live_a" }) }, { logger, env: "development" });
    const ev = lines.map((l) => JSON.parse(l));
    assert.ok(ev.some((e) => e.event === "config.test_key_in_production" && e.level === "error"));
    assert.ok(ev.some((e) => e.event === "config.live_key_outside_production" && e.level === "warn"));
});
test("end to end: expressWebhook passes every `doctor` check for all three providers", async () => {
    const logger = createLogger({ level: "silent" });
    const pay = createPayments({
        paystack: new Paystack({ secretKey: "sk_test_e2e" }),
        flutterwave: new Flutterwave({ secretKey: "k", secretHash: "hash_e2e" }),
        bachs: new Bachs({ secretKey: "sk_sandbox_e2e", webhookSecret: "wh_e2e" }),
    });
    const handler = expressWebhook({ pay, store: new MemoryIdempotencyStore(), logger, onPayment: async () => { } });
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
            req.body = Buffer.concat(chunks);
            res.sendStatus = (s) => { res.statusCode = s; res.end(); };
            handler(req, res);
        });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address();
    try {
        const results = await runDoctor({
            url: `http://127.0.0.1:${port}/webhooks`,
            secrets: { paystack: "sk_test_e2e", flutterwave: "hash_e2e", bachs: "wh_e2e" },
        });
        const bad = results.filter((r) => r.status !== "pass");
        assert.deepEqual(bad, [], JSON.stringify(bad, null, 2));
    }
    finally {
        await new Promise((r) => server.close(r));
    }
});
