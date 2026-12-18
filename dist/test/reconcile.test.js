import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { Paystack, Bachs, createPayments, createLogger, reconcile, startReconciler, handleWebhook, MemoryIdempotencyStore, } from "../src/index.js";
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const NOW = Date.parse("2026-12-17T12:00:00Z");
const ago = (min) => NOW - min * 60_000;
/** reference -> what Paystack would report */
function setup(table) {
    const lines = [];
    const logger = createLogger({ level: "debug", format: "json", sink: (l) => lines.push(l) });
    const pay = createPayments({
        paystack: new Paystack({
            secretKey: "sk_test_rec", logger,
            fetch: (async (url) => {
                const ref = decodeURIComponent(String(url).split("/verify/")[1]);
                const t = table[ref];
                if (t === "error")
                    return json({ message: "boom" }, 500);
                if (!t)
                    return json({ status: false, message: "Transaction reference not found" }, 404);
                return json({ status: true, data: { status: t.status, reference: ref, amount: (t.amount ?? 1500) * 100, currency: "NGN" } });
            }),
        }),
        bachs: new Bachs({ secretKey: "sk_sandbox_x", webhookSecret: "w", logger }),
    });
    const store = new MemoryIdempotencyStore();
    const paid = [];
    const failed = [];
    const events = () => lines.map((l) => JSON.parse(l));
    const base = {
        pay, store, logger, now: () => NOW,
        onPayment: async (e) => { paid.push(e.reference); },
        onFailed: async (o) => { failed.push(o.reference); },
    };
    return { base, paid, failed, store, pay, logger, events };
}
const order = (reference, minutesOld, extra = {}) => ({ reference, provider: "paystack", createdAt: ago(minutesOld), amount: 1500, currency: "NGN", ...extra });
test("reconcile: fulfils paid orders once, leaves unpaid ones, and a second run is a no-op", async () => {
    const t = setup({ a: { status: "success" }, b: { status: "abandoned" }, c: { status: "pending" } });
    const orders = [order("a", 30), order("b", 30), order("c", 30), order("new", 1)];
    const s1 = await reconcile({ ...t.base, orders });
    assert.deepEqual(t.paid, ["a"]);
    assert.deepEqual(t.failed, ["b"]);
    assert.equal(s1.counts.fulfilled, 1);
    assert.equal(s1.counts.failed, 1);
    assert.equal(s1.counts.still_pending, 1);
    assert.equal(s1.counts.too_new, 1);
    assert.equal(s1.checked, 3);
    assert.ok(t.events().some((e) => e.event === "reconcile.recovered_payment" && e.level === "warn" && e.reference === "a"));
    const s2 = await reconcile({ ...t.base, orders: [order("a", 31)] });
    assert.equal(s2.counts.already_fulfilled, 1);
    assert.deepEqual(t.paid, ["a"]);
});
test("reconcile and webhooks never both fulfil the same payment, in either order", async () => {
    const sig = (b) => ({ "x-paystack-signature": createHmac("sha512", "sk_test_rec").update(b).digest("hex") });
    const wh = (ref, id) => JSON.stringify({ event: "charge.success", data: { id, reference: ref, amount: 150000, currency: "NGN" } });
    // webhook first, then reconcile
    const t1 = setup({ x: { status: "success" } });
    const b1 = wh("x", 1);
    await handleWebhook({ pay: t1.pay, store: t1.store, logger: t1.logger, onPayment: t1.base.onPayment, rawBody: Buffer.from(b1), headers: sig(b1) });
    const r1 = await reconcile({ ...t1.base, orders: [order("x", 30)] });
    assert.equal(r1.counts.already_fulfilled, 1);
    assert.deepEqual(t1.paid, ["x"]);
    // reconcile first, then a (late) webhook
    const t2 = setup({ y: { status: "success" } });
    await reconcile({ ...t2.base, orders: [order("y", 30)] });
    const b2 = wh("y", 2);
    const res = await handleWebhook({ pay: t2.pay, store: t2.store, logger: t2.logger, onPayment: t2.base.onPayment, rawBody: Buffer.from(b2), headers: sig(b2) });
    assert.deepEqual([res.status, res.outcome], [200, "duplicate"]);
    assert.deepEqual(t2.paid, ["y"]);
});
test("reconcile: amount mismatch is not fulfilled; errors are isolated; skips are explained", async () => {
    const t = setup({ short: { status: "success", amount: 1000 }, ok: { status: "success" }, bad: "error" });
    const s = await reconcile({
        ...t.base,
        orders: [
            order("short", 30), order("bad", 30), order("ok", 30),
            { reference: "nobachs", provider: "bachs", createdAt: ago(30) },
            { reference: "nope", provider: "flutterwave", createdAt: ago(30) },
        ],
    });
    assert.deepEqual(t.paid, ["ok"]);
    assert.equal(s.counts.amount_mismatch, 1);
    assert.equal(s.counts.error, 1);
    assert.equal(s.counts.skipped, 2);
    const ev = t.events();
    assert.ok(ev.some((e) => e.event === "reconcile.amount_mismatch" && e.level === "error"));
    assert.ok(ev.some((e) => e.event === "reconcile.skipped" && /charge id/.test(e.reason)));
});
test("reconcile: an onPayment failure is reported and retried on the next run", async () => {
    const t = setup({ z: { status: "success" } });
    let fail = true;
    const onPayment = async (e) => { if (fail)
        throw new Error("db down"); t.paid.push(e.reference); };
    const s1 = await reconcile({ ...t.base, onPayment, orders: [order("z", 30)] });
    assert.equal(s1.counts.error, 1);
    fail = false;
    const s2 = await reconcile({ ...t.base, onPayment, orders: [order("z", 30)] });
    assert.equal(s2.counts.fulfilled, 1);
    assert.deepEqual(t.paid, ["z"]);
});
test("reconcile: stale pending orders are flagged; limit and concurrency are respected", async () => {
    const t = setup({ old: { status: "pending" }, p1: { status: "pending" }, p2: { status: "pending" }, p3: { status: "pending" } });
    await reconcile({ ...t.base, orders: [order("old", 60 * 30)] });
    assert.ok(t.events().some((e) => e.event === "reconcile.stale_pending"));
    const s = await reconcile({ ...t.base, limit: 2, orders: [order("p1", 30), order("p2", 30), order("p3", 30)] });
    assert.equal(s.checked, 2);
    assert.ok(t.events().some((e) => e.event === "reconcile.started" && e.deferred === 1));
});
test("startReconciler: runs on demand and never overlaps", async () => {
    const t = setup({ a: { status: "success" } });
    let release;
    const gate = new Promise((r) => (release = r));
    const rec = startReconciler({ ...t.base, intervalMs: 3_600_000, getPending: async () => { await gate; return [order("a", 30)]; } });
    try {
        const first = rec.runNow();
        assert.equal(await rec.runNow(), undefined); // overlap: skipped
        release();
        const summary = await first;
        assert.equal(summary.counts.fulfilled, 1);
        assert.ok(t.events().some((e) => e.event === "reconcile.skipped_overlap"));
    }
    finally {
        rec.stop();
    }
});
