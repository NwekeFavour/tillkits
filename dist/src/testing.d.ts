import type { PaymentEvent } from "./types.js";
/** References on events sent by `doctor` start with this, so handlers can ack them without fulfilling anything. */
export declare const TEST_PREFIX = "tillkit_test_";
/** True for synthetic events sent by the doctor command. Return 200 early for these. */
export declare function isTestEvent(event: Pick<PaymentEvent, "reference">): boolean;
export type SignableProvider = "paystack" | "flutterwave" | "bachs";
export interface SignOptions {
    /** Paystack: "legacy" signs with the secret key (X-Paystack-Signature); "signing-secret" signs with the whsec_ value (Paystack-Signature). */
    paystackScheme?: "legacy" | "signing-secret";
}
/** Builds the signature headers a provider would send for `body`. */
export declare function signWebhook(provider: SignableProvider, secret: string, body: string, nowSec?: number, opts?: SignOptions): Record<string, string>;
export interface SampleEvent {
    name: string;
    body: string;
}
/** Realistic-looking events for each provider, all carrying a TEST_PREFIX reference. */
export declare function sampleEvents(provider: SignableProvider, uid: string): SampleEvent[];
