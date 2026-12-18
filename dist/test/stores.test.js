import { test } from "node:test";
import assert from "node:assert/strict";
import { RedisIdempotencyStore, PostgresIdempotencyStore, processOnce } from "../src/index.js";
/** Minimal Redis double with SET NX/EX semantics and a controllable clock. Understands both client styles. */
class FakeRedis {
    data = new Map();
    t = 0;
    live(k) { const e = this.data.get(k); if (e && e.exp <= this.t)
        this.data.delete(k); return this.data.get(k); }
    async set(k, v, ...args) {
        let nx = false, ex;
        if (typeof args[0] === "object") {
            nx = !!args[0].NX;
            ex = args[0].EX;
        }
        else
            for (let i = 0; i < args.length; i++) {
                if (args[i] === "NX")
                    nx = true;
                if (args[i] === "EX")
                    ex = args[++i];
            }
        if (nx && this.live(k))
            return null;
        this.data.set(k, { v, exp: ex ? this.t + ex * 1000 : Infinity });
        return "OK";
    }
    async del(k) { return this.data.delete(k) ? 1 : 0; }
    advance(sec) { this.t += sec * 1000; }
    value(k) { return this.live(k)?.v; }
}
for (const flavor of ["node-redis", "ioredis"]) {
    test(`redis store (${flavor}): atomic claim, lease, completion, release`, async () => {
        const r = new FakeRedis();
        const s = new RedisIdempotencyStore(r, { flavor, leaseSeconds: 300, ttlSeconds: 7 * 86400 });
        assert.equal(await s.claim("e1"), true);
        assert.equal(await s.claim("e1"), false);
        assert.equal(r.value("tillkits:idem:e1"), "processing");
        // crash before complete(): the lease expires and the retry is allowed to take over
        r.advance(301);
        assert.equal(await s.claim("e1"), true);
        // finished events stay remembered well beyond the lease
        await s.complete("e1");
        assert.equal(r.value("tillkits:idem:e1"), "done");
        r.advance(86400);
        assert.equal(await s.claim("e1"), false);
        r.advance(7 * 86400);
        assert.equal(await s.claim("e1"), true); // forgotten after retention
        await s.release("e1");
        assert.equal(await s.claim("e1"), true);
    });
}
test("processOnce with a persistent store: completes on success, releases on failure, ignores complete() errors", async () => {
    const r = new FakeRedis();
    const s = new RedisIdempotencyStore(r);
    assert.equal(await processOnce({ id: "a" }, s, async () => { }), "processed");
    assert.equal(r.value("tillkits:idem:a"), "done");
    assert.equal(await processOnce({ id: "a" }, s, async () => { throw new Error("no"); }), "duplicate");
    await assert.rejects(processOnce({ id: "b" }, s, async () => { throw new Error("db down"); }));
    assert.equal(r.value("tillkits:idem:b"), undefined);
    assert.equal(await processOnce({ id: "b" }, s, async () => { }), "processed");
    const flaky = { claim: async () => true, release: async () => { }, complete: async () => { throw new Error("redis hiccup"); } };
    assert.equal(await processOnce({ id: "c" }, flaky, async () => { }), "processed");
});
test("postgres store: statements, parameters and table-name validation", async () => {
    const calls = [];
    let rowCount = 1;
    const db = { query: async (text, params) => { calls.push({ text, params }); return { rowCount }; } };
    const s = new PostgresIdempotencyStore(db, { table: "my_idem", leaseSeconds: 60, ttlSeconds: 1000 });
    await s.init();
    assert.match(calls[0].text, /CREATE TABLE IF NOT EXISTS my_idem/);
    assert.match(calls[1].text, /CREATE INDEX IF NOT EXISTS my_idem_expires_idx/);
    assert.equal(await s.claim("k1"), true);
    assert.match(calls[2].text, /INSERT INTO my_idem[\s\S]*ON CONFLICT \(key\) DO UPDATE[\s\S]*expires_at < now\(\)/);
    assert.deepEqual(calls[2].params, ["k1", 60]);
    rowCount = 0;
    assert.equal(await s.claim("k1"), false);
    await s.complete("k1");
    assert.match(calls[4].text, /UPDATE my_idem SET status = 'done'/);
    assert.deepEqual(calls[4].params, ["k1", 1000]);
    await s.release("k1");
    assert.match(calls[5].text, /DELETE FROM my_idem WHERE key = \$1/);
    rowCount = 3;
    assert.equal(await s.purgeExpired(), 3);
    assert.throws(() => new PostgresIdempotencyStore(db, { table: "x; DROP TABLE users" }), /Invalid table name/);
});
// ---- Real servers: run only when you point the tests at them ----
// TEST_REDIS_URL=redis://localhost:6379  TEST_DATABASE_URL=postgres://user:pass@localhost/db  (needs `npm i -D redis pg`)
test("redis store against a real server", { skip: !process.env.TEST_REDIS_URL }, async () => {
    const mod = await import("redis");
    const client = mod.createClient({ url: process.env.TEST_REDIS_URL });
    await client.connect();
    try {
        const s = new RedisIdempotencyStore(client, { prefix: `tillkits:test:${Date.now()}:`, leaseSeconds: 1 });
        const claims = await Promise.all(Array.from({ length: 20 }, () => s.claim("same")));
        assert.equal(claims.filter(Boolean).length, 1, "exactly one concurrent claim may win");
        await new Promise((r) => setTimeout(r, 1200));
        assert.equal(await s.claim("same"), true, "an expired lease can be re-claimed");
        await s.complete("same");
        await new Promise((r) => setTimeout(r, 1200));
        assert.equal(await s.claim("same"), false, "completed events stay remembered");
        await s.release("same");
        assert.equal(await s.claim("same"), true);
    }
    finally {
        await client.quit();
    }
});
test("postgres store against a real server", { skip: !process.env.TEST_DATABASE_URL }, async () => {
    const mod = await import("pg");
    const pool = new mod.Pool({ connectionString: process.env.TEST_DATABASE_URL });
    const table = `tillkit_test_${Date.now()}`;
    try {
        const s = new PostgresIdempotencyStore(pool, { table, leaseSeconds: 1 });
        await s.init();
        const claims = await Promise.all(Array.from({ length: 20 }, () => s.claim("same")));
        assert.equal(claims.filter(Boolean).length, 1, "exactly one concurrent claim may win");
        await new Promise((r) => setTimeout(r, 1200));
        assert.equal(await s.claim("same"), true, "an expired lease can be re-claimed");
        await s.complete("same");
        await new Promise((r) => setTimeout(r, 1200));
        assert.equal(await s.claim("same"), false, "completed events stay remembered");
        await s.release("same");
        assert.equal(await s.claim("same"), true);
        assert.equal(await s.purgeExpired(), 0);
    }
    finally {
        await pool.query(`DROP TABLE IF EXISTS ${table}`);
        await pool.end();
    }
});
