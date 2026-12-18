import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Paystack, Flutterwave, Bachs, createPayments, detectProvider, isTestEvent, InvalidSignatureError, runDoctor, } from "../src/index.js";
const secrets = { paystack: "sk_test_doc", flutterwave: "flw_hash_doc", bachs: "whsec_doc" };
const pay = createPayments({
    paystack: new Paystack({ secretKey: secrets.paystack }),
    flutterwave: new Flutterwave({ secretKey: "k", secretHash: secrets.flutterwave }),
    bachs: new Bachs({ secretKey: "sk_sandbox_x", webhookSecret: secrets.bachs }),
});
async function serve(mode) {
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
            if (mode === "noverify") {
                res.statusCode = 200;
                return res.end("ok");
            }
            const raw = Buffer.concat(chunks);
            try {
                const name = detectProvider(req.headers);
                if (!name) {
                    res.statusCode = 400;
                    return res.end();
                }
                const event = pay.use(name).parseWebhook(raw, req.headers);
                if (mode === "good" && isTestEvent(event)) {
                    res.statusCode = 200;
                    return res.end();
                }
                throw new Error("db call failed"); // crashy: no test-event early return
            }
            catch (e) {
                res.statusCode = e instanceof InvalidSignatureError ? 401 : e instanceof SyntaxError ? 400 : 500;
                res.end();
            }
        });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address();
    return { url: `http://127.0.0.1:${port}/webhooks`, close: () => new Promise((r) => server.close(r)) };
}
test("doctor: a correct server passes every check for every provider", async () => {
    const s = await serve("good");
    try {
        const results = await runDoctor({ url: s.url, secrets });
        const bad = results.filter((r) => r.status !== "pass");
        assert.deepEqual(bad, [], JSON.stringify(bad, null, 2));
        assert.ok(results.some((r) => r.provider === "bachs" && r.check === "replay protection"));
        assert.ok(results.length > 20);
    }
    finally {
        await s.close();
    }
});
test("doctor: flags a server that does not verify signatures", async () => {
    const s = await serve("noverify");
    try {
        const results = await runDoctor({ url: s.url, secrets: { paystack: secrets.paystack } });
        const forged = results.find((r) => r.check === "rejects forged signature");
        assert.equal(forged.status, "fail");
        assert.match(forged.detail, /ACCEPTED/);
    }
    finally {
        await s.close();
    }
});
test("doctor: flags a handler that crashes on test events and tells the dev how to fix it", async () => {
    const s = await serve("crashy");
    try {
        const results = await runDoctor({ url: s.url, secrets: { flutterwave: secrets.flutterwave } });
        const crash = results.find((r) => r.check.startsWith("accepts"));
        assert.equal(crash.status, "fail");
        assert.match(crash.detail, /isTestEvent/);
        assert.equal(results.find((r) => r.check === "still responding after all tests").status, "fail");
    }
    finally {
        await s.close();
    }
});
test("doctor: wrong secret is reported as a signature problem, unreachable URL as unreachable", async () => {
    const s = await serve("good");
    try {
        const wrong = await runDoctor({ url: s.url, secrets: { paystack: "not_the_real_secret" } });
        assert.match(wrong.find((r) => r.check.startsWith("accepts")).detail, /valid signature was rejected/);
    }
    finally {
        await s.close();
    }
    const dead = await runDoctor({ url: "http://127.0.0.1:1/webhooks", secrets: { bachs: secrets.bachs }, timeoutMs: 1000 });
    assert.match(dead.find((r) => r.status === "fail").detail, /could not reach/);
});
test("doctor: no secrets is a clear failure", async () => {
    const r = await runDoctor({ url: "http://x/y", secrets: {} });
    assert.equal(r[0].status, "fail");
});
