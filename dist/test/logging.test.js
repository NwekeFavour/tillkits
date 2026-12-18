import { test } from "node:test";
import assert from "node:assert/strict";
import { createLogger, maskEmail, maskPhone, ProviderError, Paystack } from "../src/index.js";
import { providerRequest } from "../src/http.js";
const capture = (level = "debug", format = "json") => {
    const lines = [];
    return { lines, log: createLogger({ level, format, sink: (l) => lines.push(l) }) };
};
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
test("logger redacts secrets, tokens, emails and phone numbers", () => {
    const { lines, log } = capture();
    log.info("x", {
        email: "ada@example.com", customerPhone: "08031234567",
        authorization: "Bearer sk_live_abc123", nested: { secretKey: "sk_test_zzz", bvn: "22212345678" },
        msg: "key sk_live_ABCdef123 failed for bob@mail.com", flw: "FLWSECK_TEST-abc-X",
    });
    const rec = JSON.parse(lines[0]);
    assert.equal(rec.email, "a***@example.com");
    assert.equal(rec.customerPhone, "0803*****67");
    assert.equal(rec.authorization, "[REDACTED]");
    assert.equal(rec.nested.secretKey, "[REDACTED]");
    assert.equal(rec.nested.bvn, "[REDACTED]");
    assert.ok(!rec.msg.includes("sk_live_") && rec.msg.includes("b***@mail.com"));
    assert.equal(rec.flw, "[REDACTED]");
    assert.equal(rec.event, "x");
    assert.ok(rec.ts && rec.level === "info");
    assert.equal(maskEmail("a@b.co"), "a***@b.co");
    assert.equal(maskPhone("123"), "***");
});
test("logger respects level, child fields and pretty format", () => {
    const w = capture("warn");
    w.log.info("hidden");
    w.log.warn("shown");
    assert.equal(w.lines.length, 1);
    const p = capture("info", "pretty");
    p.log.child({ provider: "paystack" }).info("webhook.processed", { ms: 12, note: "two words" });
    assert.match(p.lines[0], /INFO\s+webhook\.processed provider=paystack ms=12 note="two words"/);
    const s = capture("silent");
    s.log.error("nothing");
    assert.equal(s.lines.length, 0);
});
test("providerRequest retries GET on 503 then succeeds, and logs the attempts", async () => {
    const { lines, log } = capture();
    let calls = 0;
    const out = await providerRequest({
        provider: "paystack", op: "transaction.verify", baseUrl: "https://x", path: "/v",
        headers: { Authorization: "Bearer sk_live_secret" }, logger: log, retryDelayMs: 0,
        fetch: (async () => (++calls === 1 ? json({ message: "down" }, 503) : json({ ok: true }, 200, { "x-request-id": "req_9" }))),
    });
    assert.equal(out.ok, true);
    assert.equal(calls, 2);
    const events = lines.map((l) => JSON.parse(l));
    const err = events.find((e) => e.event === "provider.error");
    assert.equal(err.willRetry, true);
    assert.equal(err.status, 503);
    const ok = events.find((e) => e.event === "provider.response");
    assert.equal(ok.requestId, "req_9");
    assert.ok(typeof ok.ms === "number" && ok.callId && ok.op === "transaction.verify");
    assert.ok(!lines.join("\n").includes("sk_live_secret"), "API key must never be logged");
});
test("providerRequest never retries POST and marks errors retryable/with request id", async () => {
    const { log } = capture();
    let calls = 0;
    await assert.rejects(providerRequest({
        provider: "paystack", op: "transaction.initialize", baseUrl: "https://x", path: "/i", method: "POST", body: { a: 1 },
        headers: {}, logger: log, retryDelayMs: 0,
        fetch: (async () => { calls++; return json({ message: "boom" }, 502, { "x-request-id": "r1" }); }),
    }), (e) => e instanceof ProviderError && e.retryable === true && e.status === 502 && e.requestId === "r1");
    assert.equal(calls, 1);
});
test("providerRequest: 4xx is not retryable; network errors are, then give up", async () => {
    const { log } = capture();
    await assert.rejects(providerRequest({ provider: "p", op: "o", baseUrl: "https://x", path: "/", headers: {}, logger: log, retryDelayMs: 0,
        fetch: (async () => json({ message: "bad key" }, 401)) }), (e) => e.retryable === false && e.status === 401);
    let n = 0;
    await assert.rejects(providerRequest({ provider: "p", op: "o", baseUrl: "https://x", path: "/", headers: {}, logger: log, retryDelayMs: 0,
        fetch: (async () => { n++; throw new Error("ECONNRESET"); }) }), (e) => e.retryable === true && /ECONNRESET/.test(e.message));
    assert.equal(n, 3); // 1 try + 2 retries
});
test("adapters log configuration mode and API calls without leaking the key", async () => {
    const { lines, log } = capture();
    const ps = new Paystack({ secretKey: "sk_test_supersecret", logger: log,
        fetch: (async () => json({ status: true, data: { status: "success", reference: "r", amount: 100, currency: "NGN" } })) });
    await ps.verify("r");
    const events = lines.map((l) => JSON.parse(l));
    assert.equal(events[0].event, "provider.configured");
    assert.equal(events[0].mode, "test");
    assert.ok(events.some((e) => e.event === "provider.response" && e.provider === "paystack"));
    assert.ok(!lines.join("\n").includes("supersecret"));
});
