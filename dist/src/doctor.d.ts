import type { FetchLike } from "./types.js";
import { type SignableProvider } from "./testing.js";
export interface DoctorOptions {
    /** Your webhook URL, e.g. https://abc.ngrok.app/webhooks */
    url: string;
    /** Signing secrets. Providers without one are skipped. Paystack: secret key. Flutterwave: secret hash. Bachs: webhook secret. */
    secrets: Partial<Record<SignableProvider, string>>;
    /** Paystack only: which scheme `secrets.paystack` belongs to. Default "legacy" (your secret key). Use "signing-secret" with the whsec_ value. */
    paystackScheme?: "legacy" | "signing-secret";
    fetch?: FetchLike;
    timeoutMs?: number;
    now?: () => number;
}
export type CheckStatus = "pass" | "warn" | "fail";
export interface CheckResult {
    provider: SignableProvider | "all";
    check: string;
    status: CheckStatus;
    detail: string;
    ms: number;
}
export declare function runDoctor(opts: DoctorOptions): Promise<CheckResult[]>;
