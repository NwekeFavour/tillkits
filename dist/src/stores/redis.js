/** Atomic claim with SET NX EX; crash-safe because the claim is a lease until `complete` is called. */
export class RedisIdempotencyStore {
    client;
    prefix;
    ttl;
    lease;
    flavor;
    constructor(client, opts = {}) {
        this.client = client;
        this.prefix = opts.prefix ?? "tillkits:idem:";
        this.ttl = opts.ttlSeconds ?? 7 * 24 * 3600;
        this.lease = opts.leaseSeconds ?? 300;
        this.flavor = opts.flavor ?? "node-redis";
    }
    async claim(key) {
        const k = this.prefix + key;
        const r = this.flavor === "ioredis"
            ? await this.client.set(k, "processing", "EX", this.lease, "NX")
            : await this.client.set(k, "processing", { NX: true, EX: this.lease });
        return r === "OK";
    }
    async complete(key) {
        const k = this.prefix + key;
        if (this.flavor === "ioredis")
            await this.client.set(k, "done", "EX", this.ttl);
        else
            await this.client.set(k, "done", { EX: this.ttl });
    }
    async release(key) {
        await this.client.del(this.prefix + key);
    }
}
