import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { ipAllowed, PAYSTACK_WEBHOOK_IPS, handleWebhook, expressWebhook, Paystack, createPayments, createLogger, MemoryIdempotencyStore, } from "../src/index.js";
test("ipAllowed: exact, CIDR, IPv4-mapped IPv6, and rejects the rest", () => {
    assert.ok(ipAllowed("52.31.139.75", PAYSTACK_WEBHOOK_IPS));
    assert.ok(ipAllowed("::ffff:52.49.173.169", PAYSTACK_WEBHOOK_IPS));
    assert.ok(!ipAllowed("52.31.139.76", PAYSTACK_WEBHOOK_IPS));
    assert.ok(!ipAllowed(undefined, PAYSTACK_WEBHOOK_IPS));
    assert.ok(ipAllowed("10.1.2.3", ["10.0.0.0/8"]));
    assert.ok(!ipAllowed("11.1.2.3", ["10.0.0.0/8"]));
    assert.ok(ipAllowed("192.168.1.77", ["192.168.1.64/26"]));
    assert.ok(!ipAllowed("192.168.1.130", ["192.168.1.64/26"]));
    assert.ok(ipAllowed("1.2.3.4", ["0.0.0.0/0"]));
    assert.ok(ipAllowed("2001:db8::1", ["2001:DB8::1"]));
    assert.ok(!ipAllowed("1.2.3.4", ["not-an-ip/99"]));
});
const SECRET = "sk_test_ip";
const body = JSON.stringify({ event: "charge.success", data: { id: 1, reference: "tillkit_test_x", amount: 100, currency: "NGN" } });
const sig = { "x-paystack-signature": createHmac("sha512", SECRET).update(body).digest("hex") };
function setup() {
    const lines = [];
    const logger = createLogger({ level: "debug", format: "json", sink: (l) => lines.push(l) });
    const pay = createPayments({ paystack: new Paystack({ secretKey: SECRET }) });
    return { lines, base: { pay, store: new MemoryIdempotencyStore(), logger, onPayment: async () => { }, allowedIps: { paystack: PAYSTACK_WEBHOOK_IPS } } };
}
test("handleWebhook: allow-list returns 403 before signature work, and passes from an allowed address", async () => {
    const t = setup();
    const bad = await handleWebhook({ ...t.base, rawBody: Buffer.from(body), headers: sig, sourceIp: "203.0.113.9" });
    assert.deepEqual([bad.status, bad.outcome], [403, "forbidden_ip"]);
    const none = await handleWebhook({ ...t.base, rawBody: Buffer.from(body), headers: sig });
    assert.equal(none.status, 403);
    assert.ok(t.lines.some((l) => JSON.parse(l).event === "webhook.source_ip_rejected"));
    const ok = await handleWebhook({ ...t.base, rawBody: Buffer.from(body), headers: sig, sourceIp: "52.31.139.75" });
    assert.deepEqual([ok.status, ok.outcome], [200, "test"]);
    // providers without an entry are unaffected
    const noList = await handleWebhook({ ...t.base, allowedIps: {}, rawBody: Buffer.from(body), headers: sig, sourceIp: "203.0.113.9" });
    assert.equal(noList.status, 200);
});
test("expressWebhook takes the address from req.ip, never from a raw X-Forwarded-For header", async () => {
    const t = setup();
    const h = expressWebhook(t.base);
    const run = async (req) => { let status = 0; await h(req, { sendStatus: (s) => { status = s; } }); return status; };
    // spoofed header, real peer not allowed: rejected
    assert.equal(await run({ body: Buffer.from(body), headers: { ...sig, "x-forwarded-for": "52.31.139.75" }, ip: "203.0.113.9", socket: { remoteAddress: "203.0.113.9" } }), 403);
    // Express resolved req.ip to an allowed address (as it does when 'trust proxy' is set correctly)
    assert.equal(await run({ body: Buffer.from(body), headers: sig, ip: "52.49.173.169" }), 200);
    // no req.ip: falls back to the socket address
    assert.equal(await run({ body: Buffer.from(body), headers: sig, socket: { remoteAddress: "::ffff:52.214.14.220" } }), 200);
});
