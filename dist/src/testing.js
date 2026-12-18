import { hmac } from "./util.js";
/** References on events sent by `doctor` start with this, so handlers can ack them without fulfilling anything. */
export const TEST_PREFIX = "tillkit_test_";
/** True for synthetic events sent by the doctor command. Return 200 early for these. */
export function isTestEvent(event) {
    return event.reference.startsWith(TEST_PREFIX);
}
/** Builds the signature headers a provider would send for `body`. */
export function signWebhook(provider, secret, body, nowSec = Math.floor(Date.now() / 1000), opts = {}) {
    switch (provider) {
        case "paystack":
            if (opts.paystackScheme === "signing-secret")
                return { "paystack-signature": `t=${nowSec},v1=whk_tillkit:${hmac("sha512", secret, `${nowSec}.${body}`, "hex")}` };
            return { "x-paystack-signature": hmac("sha512", secret, body, "hex") };
        case "flutterwave":
            return { "verif-hash": secret };
        case "bachs":
            return { "x-bachs-signature-v2": `t=${nowSec},v1=${hmac("sha256", secret, `${nowSec}.${body}`, "hex")}` };
    }
}
/** Realistic-looking events for each provider, all carrying a TEST_PREFIX reference. */
export function sampleEvents(provider, uid) {
    const ref = `${TEST_PREFIX}${uid}`;
    const n = Math.floor(Math.random() * 1e9);
    const j = JSON.stringify;
    switch (provider) {
        case "paystack":
            return [
                { name: "charge.success", body: j({ event: "charge.success", data: { id: n, reference: ref, amount: 150000, currency: "NGN" } }) },
                { name: "charge.failed", body: j({ event: "charge.failed", data: { id: n + 1, reference: ref, amount: 150000, currency: "NGN" } }) },
                { name: "refund.processed", body: j({ event: "refund.processed", data: { id: n + 2, reference: ref, amount: 150000, currency: "NGN" } }) },
                { name: "unknown event type", body: j({ event: "transfer.success", data: { id: n + 3, reference: ref } }) },
            ];
        case "flutterwave":
            return [
                { name: "charge.completed (successful)", body: j({ event: "charge.completed", data: { id: n, tx_ref: ref, status: "successful", amount: 1500, currency: "NGN" } }) },
                { name: "charge.completed (failed)", body: j({ event: "charge.completed", data: { id: n + 1, tx_ref: ref, status: "failed", amount: 1500, currency: "NGN" } }) },
                { name: "unknown event type", body: j({ event: "transfer.completed", data: { id: n + 2, tx_ref: ref } }) },
            ];
        case "bachs": {
            const ev = (type, i) => j({ id: `evt_tillkit_${uid}_${i}`, type, created_at: new Date().toISOString(),
                data: { charge_id: `ch_tillkit_${uid}`, reference: ref, amount: "1500.00", currency: "NGN", status: "SUCCEEDED" } });
            return [
                { name: "collection.succeeded", body: ev("collection.succeeded", 1) },
                { name: "collection.failed", body: ev("collection.failed", 2) },
                { name: "collection.underpaid", body: ev("collection.underpaid", 3) },
                { name: "checkout.completed", body: ev("checkout.completed", 4) },
                { name: "unknown event type", body: ev("something.new", 5) },
            ];
        }
    }
}
