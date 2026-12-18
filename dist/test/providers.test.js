import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { Paystack, Flutterwave, InvalidSignatureError, MemoryIdempotencyStore, processOnce, toKobo, createPayments, } from "../src/index.js";
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
test("toKobo avoids float drift", () => {
    assert.equal(toKobo(19.99), 1999);
    assert.equal(toKobo(1500), 150000);
    assert.throws(() => toKobo(0));
});
test("paystack initialize sends kobo and returns checkout url", async () => {
    let sent;
    const ps = new Paystack({
        secretKey: "sk_test",
        fetch: (async (_u, init) => {
            sent = JSON.parse(init.body);
            return json({ status: true, data: { authorization_url: "https://checkout.paystack.com/x", reference: sent.reference } });
        }),
    });
    const r = await ps.initialize({ amount: 2500.5, email: "a@b.ng", reference: "ref1" });
    assert.equal(sent.amount, 250050);
    assert.equal(r.checkoutUrl, "https://checkout.paystack.com/x");
    assert.equal(r.reference, "ref1");
});
test("paystack verify converts kobo back to naira", async () => {
    const ps = new Paystack({
        secretKey: "sk_test",
        fetch: (async () => json({ status: true, data: { status: "success", reference: "ref1", amount: 250050, currency: "NGN", paid_at: "2026-12-17" } })),
    });
    const v = await ps.verify("ref1");
    assert.equal(v.status, "success");
    assert.equal(v.amount, 2500.5);
});
test("paystack webhook: valid and invalid signatures", () => {
    const ps = new Paystack({ secretKey: "sk_test" });
    const raw = JSON.stringify({ event: "charge.success", data: { id: 99, reference: "ref1", amount: 150000, currency: "NGN" } });
    const sig = createHmac("sha512", "sk_test").update(raw).digest("hex");
    const evt = ps.parseWebhook(raw, { "X-Paystack-Signature": sig });
    assert.equal(evt.type, "payment.success");
    assert.equal(evt.amount, 1500);
    assert.equal(evt.id, "paystack:charge.success:99");
    assert.throws(() => ps.parseWebhook(raw, { "x-paystack-signature": "bad" }), InvalidSignatureError);
    assert.throws(() => ps.parseWebhook(raw, {}), InvalidSignatureError);
    // tampered body
    assert.throws(() => ps.parseWebhook(raw.replace("150000", "1"), { "x-paystack-signature": sig }), InvalidSignatureError);
});
test("flutterwave initialize uses major units", async () => {
    let sent;
    const fw = new Flutterwave({
        secretKey: "FLWSECK_TEST", secretHash: "hash",
        fetch: (async (_u, init) => {
            sent = JSON.parse(init.body);
            return json({ status: "success", data: { link: "https://checkout.flutterwave.com/y" } });
        }),
    });
    const r = await fw.initialize({ amount: 2500.5, email: "a@b.ng", reference: "ref2", callbackUrl: "https://app.ng/done" });
    assert.equal(sent.amount, 2500.5);
    assert.equal(sent.tx_ref, "ref2");
    assert.equal(r.checkoutUrl, "https://checkout.flutterwave.com/y");
});
test("flutterwave webhook: verif-hash and hmac signature", () => {
    const fw = new Flutterwave({ secretKey: "k", secretHash: "my-hash" });
    const raw = JSON.stringify({ event: "charge.completed", data: { id: 7, tx_ref: "ref2", status: "successful", amount: 1500, currency: "NGN" } });
    const a = fw.parseWebhook(raw, { "verif-hash": "my-hash" });
    assert.equal(a.type, "payment.success");
    assert.equal(a.amount, 1500);
    const b = fw.parseWebhook(raw, { "flutterwave-signature": createHmac("sha256", "my-hash").update(raw).digest("base64") });
    assert.equal(b.reference, "ref2");
    assert.throws(() => fw.parseWebhook(raw, { "verif-hash": "nope" }), InvalidSignatureError);
    assert.throws(() => fw.parseWebhook(raw, {}), InvalidSignatureError);
});
test("processOnce de-duplicates and releases on failure", async () => {
    const store = new MemoryIdempotencyStore();
    const evt = { id: "paystack:charge.success:1" };
    let n = 0;
    assert.equal(await processOnce(evt, store, async () => { n++; }), "processed");
    assert.equal(await processOnce(evt, store, async () => { n++; }), "duplicate");
    assert.equal(n, 1);
    const evt2 = { id: "x:2" };
    await assert.rejects(processOnce(evt2, store, async () => { throw new Error("db down"); }));
    assert.equal(await processOnce(evt2, store, async () => { }), "processed"); // retry works
});
test("registry switches providers and rejects unknown", () => {
    const pay = createPayments({
        paystack: new Paystack({ secretKey: "a" }),
        flutterwave: new Flutterwave({ secretKey: "b", secretHash: "c" }),
    });
    assert.equal(pay.use("paystack").name, "paystack");
    assert.throws(() => pay.use("nope"));
});
import { Bachs } from "../src/index.js";
const NOW = 1_800_000_000;
const bachs = (extra = {}) => new Bachs({ secretKey: "sk_sandbox_abc", webhookSecret: "whsec", now: () => NOW, ...extra });
const bsign = (ts, raw, secret = "whsec") => createHmac("sha256", secret).update(`${ts}.${raw}`).digest("hex");
test("bachs initialize sends decimal-string amount to sandbox", async () => {
    let url = "", sent;
    const b = bachs({
        fetch: (async (u, init) => {
            url = u;
            sent = JSON.parse(init.body);
            return json({ checkout_id: "chk_1", checkout_url: "https://pay.bachs.io/chk_1", status: "open" });
        }),
    });
    const r = await b.initialize({ amount: 2500, email: "a@b.ng", reference: "ord_1", callbackUrl: "https://app.ng/done" });
    assert.equal(url, "https://sandbox-api.bachs.io/v1/checkout-sessions");
    assert.equal(sent.pricing.amount, "2500.00");
    assert.equal(sent.cancel_url, "https://app.ng/done");
    assert.equal(r.checkoutUrl, "https://pay.bachs.io/chk_1");
});
test("bachs webhook: v2 signature, rotation, legacy, replay, tamper", () => {
    const b = bachs();
    const raw = JSON.stringify({
        id: "evt_1", type: "collection.succeeded",
        data: { charge_id: "ch_9", reference: "ord_1", amount: "75000.00", currency: "NGN", status: "SUCCEEDED" },
    });
    const sig = bsign(NOW, raw);
    const e = b.parseWebhook(raw, { "X-Bachs-Signature-V2": `t=${NOW},v1=${sig}` });
    assert.equal(e.type, "payment.success");
    assert.equal(e.amount, 75000);
    assert.equal(e.providerPaymentId, "ch_9");
    assert.equal(e.id, "bachs:evt_1");
    // rotation: two v1 values, only one valid
    assert.equal(b.parseWebhook(raw, { "x-bachs-signature-v2": `t=${NOW},v1=deadbeef,v1=${sig}` }).reference, "ord_1");
    // legacy headers
    assert.equal(b.parseWebhook(raw, { "x-bachs-signature": sig, "x-bachs-timestamp": String(NOW) }).type, "payment.success");
    // stale timestamp (replay)
    const old = NOW - 1000;
    assert.throws(() => b.parseWebhook(raw, { "x-bachs-signature-v2": `t=${old},v1=${bsign(old, raw)}` }), InvalidSignatureError);
    // tampered body / wrong secret / missing
    assert.throws(() => b.parseWebhook(raw.replace("75000", "1"), { "x-bachs-signature-v2": `t=${NOW},v1=${sig}` }), InvalidSignatureError);
    assert.throws(() => b.parseWebhook(raw, { "x-bachs-signature-v2": `t=${NOW},v1=${bsign(NOW, raw, "other")}` }), InvalidSignatureError);
    assert.throws(() => b.parseWebhook(raw, {}), InvalidSignatureError);
});
test("bachs event mapping: checkout.completed is 'other', failed/underpaid mapped", () => {
    const b = bachs();
    const mk = (type) => {
        const raw = JSON.stringify({ id: "evt_" + type, type, data: { reference: "r", amount: "10.00", currency: "NGN" } });
        return b.parseWebhook(raw, { "x-bachs-signature-v2": `t=${NOW},v1=${bsign(NOW, raw)}` }).type;
    };
    assert.equal(mk("checkout.completed"), "other");
    assert.equal(mk("collection.failed"), "payment.failed");
    assert.equal(mk("collection.underpaid"), "payment.underpaid");
});
test("bachs verify maps status, uses amount_paid, rejects non-charge ids", async () => {
    const b = bachs({
        fetch: (async () => json({ status: "overpaid", reference: "ord_1", amount: "100.00", amount_paid: "120.00", currency: "NGN", completed_at: "2026-12-17T10:00:00Z" })),
    });
    const v = await b.verify("ch_1a2b");
    assert.equal(v.status, "success");
    assert.equal(v.amount, 120);
    await assert.rejects(b.verify("ord_1"));
});
import { detectProvider } from "../src/index.js";
test("detectProvider picks the adapter from signature headers", () => {
    assert.equal(detectProvider({ "X-Paystack-Signature": "x" }), "paystack");
    assert.equal(detectProvider({ "verif-hash": "x" }), "flutterwave");
    assert.equal(detectProvider({ "flutterwave-signature": "x" }), "flutterwave");
    assert.equal(detectProvider({ "x-bachs-signature-v2": "t=1,v1=a" }), "bachs");
    assert.equal(detectProvider({ "x-bachs-signature": "a" }), "bachs");
    assert.equal(detectProvider({ "content-type": "application/json" }), undefined);
});
