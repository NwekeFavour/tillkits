export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  /** A logger that adds `fields` to every record, e.g. a delivery id. */
  child(fields: LogFields): Logger;
}

export interface LoggerOptions {
  level?: LogLevel | "silent";
  /** "json" (one object per line, for log platforms) or "pretty" (for a terminal). Default: pretty in a TTY, otherwise json. */
  format?: "json" | "pretty";
  /** Where lines go. Default: console. Plug in pino, winston, Datadog etc. here. */
  sink?: (line: string, level: LogLevel) => void;
  base?: LogFields;
}

const ORDER = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 } as const;

// ---- redaction: logs must never contain secrets, card/ID data or raw personal data ----

const SECRET_KEY = /(secret|authorization|password|passwd|token|api[-_]?key|signature|verif[-_]?hash|card[-_]?number|account[-_]?number)/i;
const EXACT_SENSITIVE = /^(pin|otp|bvn|nin|cvv|cvc|pan)$/i;
const SECRET_VALUE = [
  /\b(?:sk|pk|rk)_(?:live|test|sandbox)_[A-Za-z0-9]+/g,
  /FLWSECK(?:_TEST)?[-_][A-Za-z0-9_-]+/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]+/gi,
];
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

export function maskEmail(email: string): string {
  const [user, domain] = email.split("@");
  return domain ? `${user.slice(0, 1)}***@${domain}` : "***";
}

export function maskPhone(phone: string): string {
  const p = phone.replace(/\s/g, "");
  return p.length <= 6 ? "***" : p.slice(0, 4) + "*".repeat(p.length - 6) + p.slice(-2);
}

/** Returns a copy of `value` that is safe to log. */
export function redact(value: unknown, key = "", depth = 0): unknown {
  if (key && (SECRET_KEY.test(key) || EXACT_SENSITIVE.test(key))) return "[REDACTED]";
  if (typeof value === "string") {
    if (/email/i.test(key)) return maskEmail(value);
    if (/phone|msisdn/i.test(key)) return maskPhone(value);
    let s = value;
    for (const re of SECRET_VALUE) s = s.replace(re, "[REDACTED]");
    s = s.replace(EMAIL_RE, (m) => maskEmail(m));
    return s.length > 500 ? `${s.slice(0, 500)}…[truncated]` : s;
  }
  if (value instanceof Error) return { name: value.name, message: redact(value.message, "message", depth + 1) };
  if (Array.isArray(value)) return depth >= 5 ? "[…]" : value.slice(0, 50).map((v) => redact(v, key, depth + 1));
  if (value && typeof value === "object") {
    if (depth >= 5) return "[…]";
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = redact(v, k, depth + 1);
    return out;
  }
  return value;
}

function pretty(ts: string, level: LogLevel, event: string, rec: LogFields): string {
  const kv = Object.entries(rec)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${typeof v === "string" ? (/[\s"=]/.test(v) ? JSON.stringify(v) : v) : JSON.stringify(v)}`)
    .join(" ");
  return `${ts} ${level.toUpperCase().padEnd(5)} ${event}${kv ? " " + kv : ""}`;
}

export function createLogger(opts: LoggerOptions = {}): Logger {
  const min = ORDER[opts.level ?? "info"];
  const format = opts.format ?? (process.stdout.isTTY ? "pretty" : "json");
  const sink =
    opts.sink ??
    ((line: string, level: LogLevel) => (level === "error" ? console.error : level === "warn" ? console.warn : console.log)(line));

  const make = (base: LogFields): Logger => {
    const emit = (level: LogLevel) => (event: string, fields: LogFields = {}) => {
      if (ORDER[level] < min) return;
      const rec = redact({ ...base, ...fields }) as LogFields;
      const ts = new Date().toISOString();
      if (format === "pretty") return sink(pretty(ts, level, event, rec), level);
      const line: LogFields = { ts, level, event };
      for (const k of Object.keys(rec)) if (!(k in line)) line[k] = rec[k];
      sink(JSON.stringify(line), level);
    };
    return { debug: emit("debug"), info: emit("info"), warn: emit("warn"), error: emit("error"), child: (f) => make({ ...base, ...f }) };
  };
  return make({ ...(opts.base ?? {}) });
}

export const noopLogger: Logger = createLogger({ level: "silent" });

/** Reads LOG_LEVEL (debug|info|warn|error|silent) and LOG_FORMAT (json|pretty). */
export function loggerFromEnv(env: Record<string, string | undefined> = process.env, base: LogFields = {}): Logger {
  const level = (env.LOG_LEVEL ?? "info").toLowerCase();
  const valid = ["debug", "info", "warn", "error", "silent"];
  return createLogger({
    level: valid.includes(level) ? (level as LogLevel) : "info",
    format: env.LOG_FORMAT === "json" || env.LOG_FORMAT === "pretty" ? env.LOG_FORMAT : undefined,
    base,
  });
}
