import { isIPv4 } from "node:net";
/**
 * Paystack's published webhook source addresses (same for test and live), per its webhook docs as of 2026-12-17.
 * Providers can change these. Re-check their docs before relying on an allow-list. Flutterwave and Bachs
 * do not publish addresses, so rely on their signatures.
 */
export const PAYSTACK_WEBHOOK_IPS = ["52.31.139.75", "52.49.173.169", "52.214.14.220"];
export function normalizeIp(ip) {
    const s = ip.trim().toLowerCase();
    return s.startsWith("::ffff:") && isIPv4(s.slice(7)) ? s.slice(7) : s; // IPv4-mapped IPv6
}
const v4ToInt = (ip) => ip.split(".").reduce((a, o) => a * 256 + Number(o), 0);
/** Exact match, or IPv4 CIDR ("10.0.0.0/8"). IPv6 supports exact match only. */
export function ipAllowed(ip, entries) {
    if (!ip)
        return false;
    const n = normalizeIp(ip);
    for (const e of entries) {
        if (e.includes("/")) {
            const [base, bitsStr] = e.split("/");
            const bits = Number(bitsStr);
            if (!isIPv4(base) || !isIPv4(n) || !(bits >= 0 && bits <= 32))
                continue;
            const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
            if (((v4ToInt(n) & mask) >>> 0) === ((v4ToInt(base) & mask) >>> 0))
                return true;
        }
        else if (normalizeIp(e) === n) {
            return true;
        }
    }
    return false;
}
