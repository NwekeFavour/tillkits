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
export declare class RedisIdempotencyStore implements IdempotencyStore {
    private readonly client;
    private readonly prefix;
    private readonly ttl;
    private readonly lease;
    private readonly flavor;
    constructor(client: RedisLike, opts?: RedisStoreOptions);
    claim(key: string): Promise<boolean>;
    complete(key: string): Promise<void>;
    release(key: string): Promise<void>;
}
