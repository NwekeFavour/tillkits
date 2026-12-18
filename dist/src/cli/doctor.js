#!/usr/bin/env node
import { runDoctor } from "../doctor.js";
const args = process.argv.slice(2);
const flag = (name) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
};
if (args[0] !== "doctor" || args.includes("--help")) {
    console.log(`Usage: tillkits doctor [--url <webhook url>] [--env <path to .env>]

Sends signed TEST events for every provider whose secret is set, and checks your
webhook endpoint handles them. Reads these variables (from the environment or .env):
  WEBHOOK_URL (or BASE_URL, then /webhooks is appended)
  PAYSTACK_WEBHOOK_SECRET (whsec_..., preferred) or PAYSTACK_SECRET_KEY (legacy header)
  FLW_SECRET_HASH   BACHS_WEBHOOK_SECRET

Only run it against a development or sandbox server.`);
    process.exit(args.includes("--help") ? 0 : 1);
}
try {
    process.loadEnvFile(flag("env") ?? ".env");
}
catch {
    /* no .env file: use the real environment */
}
const env = process.env;
const url = flag("url") ?? env.WEBHOOK_URL ?? (env.BASE_URL ? `${env.BASE_URL.replace(/\/$/, "")}/webhooks` : undefined);
if (!url) {
    console.error("No webhook URL. Pass --url, or set WEBHOOK_URL or BASE_URL.");
    process.exit(1);
}
const paystackScheme = env.PAYSTACK_WEBHOOK_SECRET ? "signing-secret" : "legacy";
const secrets = {
    paystack: env.PAYSTACK_WEBHOOK_SECRET ?? env.PAYSTACK_SECRET_KEY,
    flutterwave: env.FLW_SECRET_HASH,
    bachs: env.BACHS_WEBHOOK_SECRET,
};
const skipped = Object.entries(secrets).filter(([, v]) => !v).map(([k]) => k);
console.log(`Checking ${url}\n`);
const results = await runDoctor({ url, secrets, paystackScheme });
const icon = { pass: "✔", warn: "⚠", fail: "✖" };
let current = "";
for (const r of results) {
    if (r.provider !== current) {
        current = r.provider;
        console.log(`\n${current === "all" ? "general" : current}`);
    }
    console.log(`  ${icon[r.status]} ${r.check}${r.status === "pass" ? "" : `\n      ${r.detail}`}`);
}
const fails = results.filter((r) => r.status === "fail").length;
const warns = results.filter((r) => r.status === "warn").length;
console.log(`\n${results.length - fails - warns} passed, ${warns} warnings, ${fails} failed`);
if (skipped.length)
    console.log(`Skipped (no secret set): ${skipped.join(", ")}`);
process.exit(fails ? 1 : 0);
