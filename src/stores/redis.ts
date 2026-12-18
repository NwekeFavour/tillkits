import type { IdempotencyStore } from "../idempotency.js";

/** The two calls we need. Works with node-redis (v4/v5) and ioredis clients. */
export interface RedisLike {
  set(key: string, value: string, ...args: any[]): Promise<unknown>;
  del(key: string): Promise<unknown>;
}

export interface RedisStoreOptions {
  prefix?: string;
  /** How long a finished event is remembered. Default 7 days (Paystack retries for up to 72 hours). */
  ttlSeconds?: number;
  /** How long a claim holds before another delivery may take over after a crash. Default 300 seconds. */
  leaseSeconds?: number;
  /** "node-redis" (default) or "ioredis": the two clients take SET options differently. */
  flavor?: "node-redis" | "ioredis";
}

/** Atomic claim with SET NX EX; crash-safe because the claim is a lease until `complete` is called. */
export class RedisIdempotencyStore implements IdempotencyStore {
  private readonly prefix: string;
  private readonly ttl: number;
  private readonly lease: number;
  private readonly flavor: "node-redis" | "ioredis";

  constructor(private readonly client: RedisLike, opts: RedisStoreOptions = {}) {
    this.prefix = opts.prefix ?? "tillkits:idem:";
    this.ttl = opts.ttlSeconds ?? 7 * 24 * 3600;
    this.lease = opts.leaseSeconds ?? 300;
    this.flavor = opts.flavor ?? "node-redis";
  }

  async claim(key: string): Promise<boolean> {
    const k = this.prefix + key;
    const r =
      this.flavor === "ioredis"
        ? await this.client.set(k, "processing", "EX", this.lease, "NX")
        : await this.client.set(k, "processing", { NX: true, EX: this.lease });
    return r === "OK";
  }

  async complete(key: string): Promise<void> {
    const k = this.prefix + key;
    if (this.flavor === "ioredis") await this.client.set(k, "done", "EX", this.ttl);
    else await this.client.set(k, "done", { EX: this.ttl });
  }

  async release(key: string): Promise<void> {
    await this.client.del(this.prefix + key);
  }
}
